#![forbid(unsafe_code)]

use std::io::{self, Read};
use std::process::ExitCode;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use wraith_cli::{
    handle_request_with_cancel, named_command, response_exit_code, write_line, Response,
    MAX_REQUEST_BYTES,
};

mod mcp;
mod stream_output;

fn main() -> ExitCode {
    let arguments: Vec<_> = std::env::args().skip(1).collect();
    // The MCP SDK owns stdin/stdout for the lifetime of its stdio transport.
    // Taking stdout.lock() before starting the server would deadlock its writer.
    if let [command, rest @ ..] = arguments.as_slice() {
        if command == "mcp" {
            return match mcp::run(rest) {
                Ok(()) => ExitCode::SUCCESS,
                Err(error) => {
                    eprintln!("WRAITH MCP: {error}");
                    ExitCode::FAILURE
                }
            };
        }
    }
    let stdout = io::stdout();
    let mut writer = stdout.lock();
    let response = match arguments.as_slice() {
        [] => named_command("schema"),
        [command] if matches!(command.as_str(), "help" | "--help" | "-h" | "schema") => {
            named_command("schema")
        }
        [command] if command == "capabilities" => named_command("capabilities"),
        [command] if matches!(command.as_str(), "request" | "stream") => {
            return receive(command, &mut writer);
        }
        _ => Response::failure(None, "usage", USAGE),
    };
    finish(&mut writer, response)
}

const USAGE: &str = concat!(
    "Use 'wraith schema', 'wraith capabilities', 'wraith request', 'wraith stream' ",
    "or 'wraith mcp'. Request and stream consume one JSON document on stdin until EOF."
);

fn receive(command: &str, writer: &mut impl io::Write) -> ExitCode {
    let mut bytes = Vec::new();
    if let Err(error) = io::stdin()
        .lock()
        .take(MAX_REQUEST_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
    {
        let response =
            Response::failure(None, "io_error", format!("Could not read stdin: {error}"));
        return finish(writer, response);
    }

    // No device can open before EOF. Retain Ctrl+C's normal behavior
    // until input is complete, then let diagnostics finish their last record.
    let cancel = Arc::new(AtomicBool::new(false));
    let signal = Arc::clone(&cancel);
    if let Err(error) = ctrlc::set_handler(move || signal.store(true, Ordering::Relaxed)) {
        return finish(
            writer,
            Response::failure(None, "signal_handler_error", error.to_string()),
        );
    }
    if command == "stream" {
        return match stream_output::run(bytes, cancel, writer) {
            Ok(code) => ExitCode::from(code),
            Err(error) => {
                eprintln!("WRAITH stream output failed: {error}");
                ExitCode::FAILURE
            }
        };
    }
    finish(writer, handle_request_with_cancel(&bytes, &cancel))
}

fn finish(writer: &mut impl io::Write, response: Response) -> ExitCode {
    let code = response_exit_code(&response);
    if write_line(writer, &response).is_err() {
        eprintln!("WRAITH could not write its JSON response to stdout");
        return ExitCode::FAILURE;
    }
    ExitCode::from(code)
}
