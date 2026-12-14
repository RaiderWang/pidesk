use std::io::{BufRead, BufReader, ErrorKind};
use std::process::{ChildStderr, ChildStdout};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Instant;
use tauri::{AppHandle, Emitter, Manager};

use super::startup::{ExitInput, RespawnSpec};
use super::AgentBridge;

/// Hard cap on a single RPC line. Defends the reader thread from runaway
/// agent output that could otherwise allocate unbounded memory.
const MAX_LINE_BYTES: usize = 16 * 1024 * 1024;

/// Forward the child's stdout as `agent://line/{sid}` events; when it ends,
/// hand the exit over to `AgentBridge::on_exit` (see `startup.rs`), which
/// decides whether it is announced (`agent://exit/{sid}`), silently dropped
/// (superseded process) or retried (died right after start).
pub(super) fn spawn_stdout_reader(
    stderr_lines: Arc<Mutex<Vec<String>>>,
    sid: String,
    gen: u64,
    spec: RespawnSpec,
    app: AppHandle,
    stdout: ChildStdout,
) {
    thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        let line_event = format!("agent://line/{sid}");
        let mut buf: Vec<u8> = Vec::with_capacity(8192);
        let mut io_error: Option<String> = None;
        let mut lines_seen = false;
        let started = Instant::now();

        loop {
            buf.clear();
            match read_until_capped(&mut reader, b'\n', &mut buf, MAX_LINE_BYTES) {
                Ok((0, _)) => break, // EOF — pipe closed, child exited
                Ok((_, true)) => {
                    // Line was longer than MAX_LINE_BYTES. We drained the
                    // pipe through the next '\n' but `buf` holds only a
                    // truncated prefix — emitting it would feed the
                    // frontend invalid JSON, which JSON.parse drops
                    // silently and surfaces as "the agent skipped a turn".
                    // Drop the line, log clearly, and keep reading.
                    eprintln!(
                        "[omp/{sid}] dropped a stdout line that exceeded {MAX_LINE_BYTES} bytes; \
                         frontend will not see this RPC message"
                    );
                    lines_seen = true;
                }
                Ok((_, false)) => {
                    // Strip trailing CR/LF.
                    while matches!(buf.last(), Some(b'\n' | b'\r')) {
                        buf.pop();
                    }
                    if buf.is_empty() {
                        continue;
                    }
                    lines_seen = true;
                    let text = String::from_utf8_lossy(&buf).into_owned();
                    let _ = app.emit(&line_event, text);
                }
                Err(e) => {
                    io_error = Some(format!("stdout read error: {e}"));
                    break;
                }
            }
        }

        // Brief delay to give stderr reader thread time to drain trailing
        // output. Taken before any lock: the exit decision must not sleep
        // inside the `sessions` critical section.
        thread::sleep(std::time::Duration::from_millis(50));

        let input = ExitInput {
            io_error,
            lines_seen,
            lifetime: started.elapsed(),
            stderr_lines: &stderr_lines,
            spec: &spec,
        };
        app.state::<AgentBridge>().on_exit(&app, &sid, gen, &input);
    });
}

pub(super) fn spawn_stderr_reader(
    sid: String,
    stderr: ChildStderr,
    stderr_lines: Arc<Mutex<Vec<String>>>,
) {
    thread::spawn(move || {
        let reader = BufReader::new(stderr);
        for line in reader.lines().map_while(Result::ok) {
            eprintln!("[omp/{sid}] {line}");
            if let Ok(mut lines) = stderr_lines.lock() {
                if lines.len() >= 30 {
                    lines.remove(0);
                }
                lines.push(line);
            }
        }
    });
}

/// `BufRead::read_until` with a hard byte cap. Once the cap is reached
/// further bytes are consumed off the pipe but discarded — readers never
/// allocate unbounded memory on runaway output.
///
/// Returns `(consumed, truncated)`:
/// - `consumed` = total bytes read off the pipe (including the delimiter).
///   Zero means EOF.
/// - `truncated` = `true` if the line was longer than `max` and the data
///   in `out` is a *prefix* of the actual line. Callers should refuse to
///   forward truncated payloads as if they were complete.
fn read_until_capped<R: BufRead>(
    r: &mut R,
    delim: u8,
    out: &mut Vec<u8>,
    max: usize,
) -> std::io::Result<(usize, bool)> {
    let mut total = 0;
    let mut truncated = false;
    loop {
        let avail = match r.fill_buf() {
            Ok(b) => b,
            Err(ref e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        };
        if avail.is_empty() {
            return Ok((total, truncated));
        }
        let room = max.saturating_sub(out.len());
        let used = if let Some(i) = avail.iter().position(|&b| b == delim) {
            // Found the delimiter — frame the line and return.
            let take = (i + 1).min(room);
            if take < i + 1 {
                truncated = true;
            }
            out.extend_from_slice(&avail[..take]);
            let used = i + 1;
            r.consume(used);
            total += used;
            return Ok((total, truncated));
        } else {
            // No delimiter in the available chunk — keep reading.
            let take = avail.len().min(room);
            if take < avail.len() {
                truncated = true;
            }
            if take > 0 {
                out.extend_from_slice(&avail[..take]);
            }
            avail.len()
        };
        r.consume(used);
        total += used;
    }
}
