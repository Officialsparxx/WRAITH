//! Private in-memory evidence of recent desktop ELM operations.
//! This decorator cannot initiate an exchange. It copies only bytes the
//! underlying transport actually accepted or returned. Never add this data
//! to an issue report, CLI error, or assistant context.
use serde::Serialize;
use std::{
    collections::VecDeque,
    io,
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use wraith_obd::{
    elm::{ConnectionConfig, ProtocolPreference},
    transport::Transport,
};

const MAX_RX: usize = 2 * 1024 * 1024;
const MAX_COMMANDS: usize = 8_000;
// One current request and up to seven earlier ones. Limit total retained
// diagnostic bytes independently from per-operation command metadata.
const MAX_EARLIER: usize = 7;
const PREVIOUS_RX: usize = 6 * 1024 * 1024;
const PREVIEW_COMMANDS: usize = 8;
const PREVIEW_RX: usize = 16 * 1024;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Exchange {
    elapsed_ms: u64,
    command: String,
    received_bytes: usize,
    // None deliberately omits AT replies (banners and adapter-specific text).
    response: Option<Vec<u8>>,
    last_byte_ms: Option<u64>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Transcript {
    #[serde(skip)]
    id: u64,
    schema_version: u8,
    started_at_unix_ms: u64,
    preference: ProtocolPreference,
    baud_rate: u32,
    exchanges: Vec<Exchange>,
    partial_tx_bytes: usize,
    truncated: bool,
    #[serde(skip)]
    retained: usize,
}

#[derive(Default)]
struct Ledger {
    next_id: u64,
    current: Option<Transcript>,
    previous: VecDeque<Transcript>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Brief {
    id: u64,
    started_at_unix_ms: u64,
    commands: usize,
    diagnostic_commands: usize,
    response_bytes: usize,
    truncated: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    id: u64,
    commands: usize,
    trace: Transcript,
}

impl Ledger {
    fn rotate(&mut self) {
        if let Some(trace) = self.current.take() {
            self.previous.push_front(trace);
        }
        while self.previous.len() > MAX_EARLIER
            || self.previous.iter().map(|t| t.retained).sum::<usize>() > PREVIOUS_RX
        {
            self.previous.pop_back();
        }
    }

    fn traces(&self) -> impl Iterator<Item = &Transcript> {
        self.current.iter().chain(&self.previous)
    }

    fn preview(&self) -> Option<Preview> {
        let log = self.current.as_ref()?;
        let mut start = log.exchanges.len();
        let mut remaining = PREVIEW_RX;
        for row in log.exchanges.iter().rev().take(PREVIEW_COMMANDS) {
            let count = row.response.as_ref().map_or(0, Vec::len);
            if count > remaining {
                break;
            }
            start -= 1;
            remaining -= count;
        }
        // A full snapshot can be megabytes. Copy only the bounded tail,
        // preserving partially received lines without inventing a prompt.
        let trace = Transcript {
            id: log.id,
            schema_version: log.schema_version,
            started_at_unix_ms: log.started_at_unix_ms,
            preference: log.preference,
            baud_rate: log.baud_rate,
            exchanges: log.exchanges[start..].to_vec(),
            partial_tx_bytes: log.partial_tx_bytes,
            truncated: log.truncated,
            retained: PREVIEW_RX - remaining,
        };
        Some(Preview {
            id: log.id,
            commands: log.exchanges.len(),
            trace,
        })
    }
}

#[derive(Default, Clone)]
pub struct Store(Arc<Mutex<Ledger>>);

impl Store {
    pub fn snapshot(&self, id: Option<u64>) -> Option<Transcript> {
        let ledger = self.0.lock().ok()?;
        match id {
            None => ledger.current.clone(),
            Some(id) => ledger.traces().find(|t| t.id == id).cloned(),
        }
    }

    pub fn preview(&self) -> Option<Preview> {
        self.0.try_lock().ok()?.preview()
    }

    pub fn list(&self) -> Option<Vec<Brief>> {
        let ledger = self.0.lock().ok()?;
        let entries = ledger
            .traces()
            .map(|log| Brief {
                id: log.id,
                started_at_unix_ms: log.started_at_unix_ms,
                commands: log.exchanges.len(),
                diagnostic_commands: log
                    .exchanges
                    .iter()
                    .filter(|r| r.response.is_some())
                    .count(),
                response_bytes: log.retained,
                truncated: log.truncated,
            })
            .collect();
        Some(entries)
    }

    pub fn clear(&self) -> bool {
        if let Ok(mut ledger) = self.0.lock() {
            ledger.current = None;
            ledger.previous.clear();
            return true;
        }
        false
    }

    pub fn reset(&self) {
        if let Ok(mut slot) = self.0.lock() {
            slot.rotate();
        }
    }

    pub fn observe(
        &self,
        inner: Box<dyn Transport>,
        config: &ConnectionConfig,
    ) -> Box<dyn Transport> {
        let Ok(mut slot) = self.0.lock() else {
            return inner;
        };
        slot.rotate();
        slot.next_id = slot.next_id.saturating_add(1);
        slot.current = Some(Transcript {
            id: slot.next_id,
            schema_version: 1,
            started_at_unix_ms: millis(
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default(),
            ),
            preference: config.protocol,
            baud_rate: config.baud_rate,
            exchanges: vec![],
            partial_tx_bytes: 0,
            truncated: false,
            retained: 0,
        });
        Box::new(Observed {
            inner,
            store: self.clone(),
            tx: Vec::with_capacity(16),
        })
    }
}

struct Observed {
    inner: Box<dyn Transport>,
    store: Store,
    tx: Vec<u8>,
}

fn millis(duration: Duration) -> u64 {
    duration.as_millis().min(u128::from(u64::MAX)) as u64
}

impl Transcript {
    fn wrote(&mut self, tx: &mut Vec<u8>, bytes: &[u8], elapsed_ms: u64) {
        if self.truncated {
            return;
        }
        for &b in bytes {
            if self.exchanges.len() >= MAX_COMMANDS || tx.len() >= 16 {
                self.truncated = true;
                return;
            }
            if b != b'\r' {
                tx.push(b);
                self.partial_tx_bytes = tx.len();
                continue;
            }
            let command = String::from_utf8_lossy(tx).into_owned();
            let response = (!command.starts_with("AT")).then(Vec::new);
            tx.clear();
            self.partial_tx_bytes = 0;
            self.exchanges.push(Exchange {
                elapsed_ms,
                command,
                received_bytes: 0,
                response,
                last_byte_ms: None,
            });
        }
    }

    fn read(&mut self, bytes: &[u8], elapsed_ms: u64) {
        if self.truncated || bytes.is_empty() {
            return;
        }
        if let Some(row) = self.exchanges.last_mut() {
            row.received_bytes += bytes.len();
            row.last_byte_ms = Some(elapsed_ms);
            if let Some(data) = row.response.as_mut() {
                let count = bytes.len().min(MAX_RX - self.retained);
                data.extend_from_slice(&bytes[..count]);
                self.retained += count;
                self.truncated = count != bytes.len();
            }
        }
    }
}

impl Transport for Observed {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let n = self.inner.write(bytes)?;
        if let Some(part) = bytes.get(..n) {
            if let Ok(mut slot) = self.store.0.lock() {
                if let Some(log) = slot.current.as_mut() {
                    log.wrote(&mut self.tx, part, millis(self.inner.elapsed()));
                }
            }
        }
        Ok(n)
    }
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        let n = self.inner.read(bytes)?;
        if let Some(part) = bytes.get(..n) {
            if let Ok(mut slot) = self.store.0.lock() {
                if let Some(log) = slot.current.as_mut() {
                    log.read(part, millis(self.inner.elapsed()));
                }
            }
        }
        Ok(n)
    }
    fn pending_output(&mut self) -> io::Result<u32> {
        self.inner.pending_output()
    }
    fn clear_input(&mut self) -> io::Result<()> {
        self.inner.clear_input()
    }
    fn elapsed(&self) -> Duration {
        self.inner.elapsed()
    }
    fn sleep(&mut self, duration: Duration) {
        self.inner.sleep(duration)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn new_log() -> Transcript {
        Transcript {
            id: 1,
            schema_version: 1,
            started_at_unix_ms: 0,
            preference: ProtocolPreference::J1850Vpw,
            baud_rate: 38400,
            exchanges: vec![],
            partial_tx_bytes: 0,
            truncated: false,
            retained: 0,
        }
    }
    #[test]
    fn recent_operations_are_bounded_by_count_and_data_and_can_be_forgotten() {
        let store = Store::default();
        for i in 1..=13 {
            store.reset();
            let mut item = new_log();
            item.id = i;
            item.wrote(&mut vec![], b"ATZ\r0100\r", 12);
            item.read(b"RX", 13);
            store.0.lock().unwrap().current = Some(item);
        }
        let list = store.list().unwrap();
        assert_eq!(list.len(), 8);
        assert_eq!((list[0].id, list[7].id), (13, 6));
        assert_eq!(
            (
                list[1].commands,
                list[1].diagnostic_commands,
                list[1].response_bytes
            ),
            (2, 1, 2)
        );
        assert!(store.snapshot(Some(5)).is_none());
        assert_eq!(store.snapshot(Some(8)).unwrap().id, 8);
        store.reset();
        assert!(store.snapshot(None).is_none());
        assert!(store.preview().is_none());
        assert_eq!(store.snapshot(Some(13)).unwrap().id, 13);
        for i in 14..=18 {
            let mut item = new_log();
            item.id = i;
            item.retained = MAX_RX;
            store.0.lock().unwrap().current = Some(item);
            store.reset();
        }
        assert_eq!(store.list().unwrap().len(), PREVIOUS_RX / MAX_RX);
        assert!(store.clear());
        assert!(store.list().unwrap().is_empty());
        assert!(store.snapshot(Some(18)).is_none());
    }

    #[test]
    fn preview_is_bounded_never_waits_and_preserves_a_partial_last_command() {
        let store = Store::default();
        let mut item = new_log();
        let mut tx = vec![];
        for i in 0..30 {
            item.wrote(&mut tx, b"0100\r", i);
            item.read(b"abc", i);
        }
        item.wrote(&mut tx, b"010", 31);
        let mut guard = store.0.lock().unwrap();
        guard.current = Some(item);
        assert!(store.preview().is_none());
        drop(guard);
        let p = store.preview().unwrap();
        assert_eq!((p.commands, p.trace.exchanges.len()), (30, 8));
        assert_eq!(p.trace.partial_tx_bytes, 3);
        assert_eq!(p.trace.exchanges[0].elapsed_ms, 22);
        assert_eq!(p.trace.retained, 24);
        let mut ledger = store.0.lock().unwrap();
        let item = ledger.current.as_mut().unwrap();
        for _ in 0..3 {
            item.wrote(&mut vec![], b"0100\r", 32);
            item.read(&[42; 8192], 33);
        }
        assert_eq!(ledger.preview().unwrap().trace.exchanges.len(), 2);
        assert_eq!(ledger.current.as_ref().unwrap().exchanges.len(), 33);
    }
    #[test]
    fn keeps_received_bytes_even_without_prompt_and_never_stores_identities() {
        let mut t = new_log();
        let mut tx = vec![];
        t.wrote(&mut tx, b"ATZ\rATI\r", 1);
        t.read(b"SECRET DEVICE\r>", 3);
        assert!(t.exchanges[1].response.is_none());
        t.wrote(&mut tx, b"01", 4);
        assert_eq!(t.partial_tx_bytes, 2);
        assert_eq!(t.exchanges.len(), 2);
        t.wrote(&mut tx, b"00\r", 5);
        t.read(b"48 6B\0", 6);
        t.read(&[0xff, 0x10], 8);
        assert_eq!(t.exchanges[2].command, "0100");
        assert_eq!(
            t.exchanges[2].response.as_deref(),
            Some(&b"48 6B\0\xff\x10"[..])
        );
        assert_eq!(t.exchanges[2].received_bytes, 8);
        assert_eq!(t.exchanges[2].last_byte_ms, Some(8));
        assert_eq!(t.partial_tx_bytes, 0);
        assert!(!t.truncated);
    }
    #[test]
    fn marks_either_storage_limit_and_stops_copying() {
        let mut t = new_log();
        let mut tx = vec![];
        t.wrote(&mut tx, b"0100\r", 0);
        t.read(&vec![1; MAX_RX], 1);
        assert!(!t.truncated);
        t.read(&[2], 2);
        t.wrote(&mut tx, b"010C\r", 3);
        assert!(t.truncated);
        assert_eq!(t.retained, MAX_RX);
        assert_eq!(t.exchanges.len(), 1);
        let mut t = new_log();
        for i in 0..=MAX_COMMANDS {
            t.wrote(&mut tx, b"010C\r", i as u64);
        }
        assert!(t.truncated);
        assert_eq!(t.exchanges.len(), MAX_COMMANDS);
    }
}
