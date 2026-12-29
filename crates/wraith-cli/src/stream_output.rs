//! Isolate serial ownership from a potentially blocked stdout consumer.
//!
//! The diagnostic worker can enqueue at most 32 complete records and waits at
//! most one second for queue space. It then stops and releases its session.
//! A platform stdout write may still block the main thread if a consumer stops
//! reading without closing its pipe; it cannot keep the device worker alive.

use std::io::{self, Write};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    mpsc::{self, SyncSender, TrySendError},
    Arc,
};
use std::time::{Duration, Instant};

const QUEUE_RECORDS: usize = 32;
const ENQUEUE_TIMEOUT: Duration = Duration::from_secs(1);
const RETRY_INTERVAL: Duration = Duration::from_millis(10);

struct QueueWriter {
    sender: SyncSender<Vec<u8>>,
    cancel: Arc<AtomicBool>,
    timeout: Duration,
}

impl Write for QueueWriter {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if bytes.is_empty() {
            return Ok(0);
        }
        let started = Instant::now();
        let mut record = bytes.to_vec();
        loop {
            match self.sender.try_send(record) {
                Ok(()) => return Ok(bytes.len()),
                Err(TrySendError::Disconnected(_)) => {
                    return Err(io::Error::new(
                        io::ErrorKind::BrokenPipe,
                        "Stream output receiver closed",
                    ));
                }
                Err(TrySendError::Full(returned)) => {
                    record = returned;
                    // Try sending first even after cancellation so a final
                    // cancelled session_end can be delivered when space exists.
                    if self.cancel.load(Ordering::Acquire) {
                        // write_all retries Interrupted automatically; this
                        // must be a terminal error to preserve cancellation.
                        return Err(io::Error::new(
                            io::ErrorKind::ConnectionAborted,
                            "Stream cancelled while output queue was full",
                        ));
                    }
                    let elapsed = started.elapsed();
                    if elapsed >= self.timeout {
                        return Err(io::Error::new(
                            io::ErrorKind::TimedOut,
                            "Stream output queue remained full; diagnostic worker stopped",
                        ));
                    }
                    std::thread::sleep((self.timeout - elapsed).min(RETRY_INTERVAL));
                }
            }
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        // Each write is already a complete line, produced by lib::write_line.
        // The consumer flushes the actual stdout stream after every record.
        Ok(())
    }
}

pub(super) fn run(
    bytes: Vec<u8>,
    cancel: Arc<AtomicBool>,
    writer: &mut impl Write,
) -> io::Result<u8> {
    let worker_cancel = Arc::clone(&cancel);
    run_worker(writer, cancel, move |queue| {
        wraith_cli::stream_request(&bytes, &worker_cancel, queue)
    })
}

fn run_worker(
    writer: &mut impl Write,
    cancel: Arc<AtomicBool>,
    worker: impl FnOnce(&mut QueueWriter) -> io::Result<u8> + Send + 'static,
) -> io::Result<u8> {
    let (sender, receiver) = mpsc::sync_channel(QUEUE_RECORDS);
    let mut queue = QueueWriter {
        sender,
        cancel: Arc::clone(&cancel),
        timeout: ENQUEUE_TIMEOUT,
    };
    let handle = std::thread::Builder::new()
        .name("wraith-diagnostics".into())
        .spawn(move || worker(&mut queue))?;
    let mut output_error = None;
    while let Ok(record) = receiver.recv() {
        if let Err(error) = writer.write_all(&record).and_then(|_| writer.flush()) {
            output_error = Some(error);
            cancel.store(true, Ordering::Release);
            break;
        }
    }
    // Disconnect first so a worker waiting for output space cannot keep the
    // join alive. A current diagnostic transaction still has its own deadline.
    drop(receiver);
    let result = handle
        .join()
        .map_err(|_| io::Error::other("Diagnostic output worker panicked"));
    if let Some(error) = output_error {
        return Err(error);
    }
    result?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn queue(
        capacity: usize,
        timeout: Duration,
    ) -> (QueueWriter, mpsc::Receiver<Vec<u8>>, Arc<AtomicBool>) {
        let (sender, receiver) = mpsc::sync_channel(capacity);
        let cancel = Arc::new(AtomicBool::new(false));
        (
            QueueWriter {
                sender,
                cancel: Arc::clone(&cancel),
                timeout,
            },
            receiver,
            cancel,
        )
    }

    #[test]
    fn full_queue_has_a_deadline_and_retains_exactly_its_capacity() {
        let (mut writer, receiver, _) = queue(QUEUE_RECORDS, Duration::from_millis(15));
        for index in 0..QUEUE_RECORDS {
            writer
                .write_all(format!("{{\"seq\":{index}}}\n").as_bytes())
                .unwrap();
        }
        let error = writer.write(b"extra\n").unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::TimedOut);
        for index in 0..QUEUE_RECORDS {
            assert_eq!(
                receiver.try_recv().unwrap(),
                format!("{{\"seq\":{index}}}\n").as_bytes()
            );
        }
        assert!(matches!(
            receiver.try_recv(),
            Err(mpsc::TryRecvError::Empty)
        ));
    }

    #[test]
    fn disconnected_output_stops_without_waiting_for_queue_space() {
        let (mut writer, receiver, _) = queue(1, Duration::from_secs(1));
        drop(receiver);
        assert_eq!(
            writer.write(b"record\n").unwrap_err().kind(),
            io::ErrorKind::BrokenPipe
        );
    }

    #[test]
    fn cancelled_full_queue_stops_but_a_final_record_can_use_available_space() {
        let (mut writer, receiver, cancel) = queue(1, Duration::from_secs(1));
        writer.write_all(b"first\n").unwrap();
        cancel.store(true, Ordering::Release);
        assert_eq!(
            writer.write_all(b"blocked\n").unwrap_err().kind(),
            io::ErrorKind::ConnectionAborted
        );
        assert_eq!(receiver.recv().unwrap(), b"first\n");
        writer.write_all(b"cancelled-end\n").unwrap();
        assert_eq!(receiver.recv().unwrap(), b"cancelled-end\n");
    }

    #[test]
    fn consumer_preserves_records_and_worker_exit_code() {
        let mut output = Vec::new();
        let status = run_worker(&mut output, Arc::new(AtomicBool::new(false)), |queue| {
            wraith_cli::write_line(queue, &serde_json::json!({"event":"start"}))?;
            wraith_cli::write_line(queue, &serde_json::json!({"event":"cancelled"}))?;
            Ok(130)
        })
        .unwrap();
        assert_eq!(status, 130);
        let lines: Vec<_> = std::str::from_utf8(&output).unwrap().lines().collect();
        assert_eq!(
            lines,
            ["{\"event\":\"start\"}", "{\"event\":\"cancelled\"}"]
        );
    }

    #[test]
    fn consumer_failure_cancels_and_joins_worker_without_more_sink_writes() {
        struct FailedSink {
            attempts: usize,
        }
        impl Write for FailedSink {
            fn write(&mut self, _: &[u8]) -> io::Result<usize> {
                self.attempts += 1;
                Err(io::Error::new(
                    io::ErrorKind::BrokenPipe,
                    "consumer disappeared",
                ))
            }
            fn flush(&mut self) -> io::Result<()> {
                panic!("write failed before flush");
            }
        }
        let cancel = Arc::new(AtomicBool::new(false));
        let finished = Arc::new(AtomicBool::new(false));
        let worker_finished = Arc::clone(&finished);
        let mut sink = FailedSink { attempts: 0 };
        let result = run_worker(&mut sink, Arc::clone(&cancel), move |queue| {
            let result = (|| {
                for _ in 0..1000 {
                    queue.write_all(b"record\n")?;
                }
                Ok(0)
            })();
            worker_finished.store(true, Ordering::Release);
            result
        });
        assert_eq!(result.unwrap_err().to_string(), "consumer disappeared");
        assert_eq!(sink.attempts, 1);
        assert!(cancel.load(Ordering::Acquire));
        assert!(finished.load(Ordering::Acquire));
    }
}
