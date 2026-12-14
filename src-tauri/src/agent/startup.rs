//! Start-up supervision for omp child processes.
//!
//! A process that was *replaced* (restart after a models edit, Retry, tab
//! close) must exit silently: reporting it would surface a bogus "agent not
//! running" for the incarnation that replaced it. A process that dies right
//! after a successful spawn without ever writing a line (runtime not ready,
//! antivirus scan, a session file still locked by its predecessor) is
//! respawned with a backoff instead of being reported on the first death.
//!
//! Lock order, shared with `mod.rs`: `sessions` → `starting` → `last_errors`
//! (`stderr_lines` is a leaf). The exit decision is taken inside one
//! `sessions` critical section so a concurrent `stop_session` / `start_session`
//! can neither be overtaken nor polluted by a stale reader.

use std::path::PathBuf;
use std::process::Child;
use std::sync::atomic::Ordering;
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

use super::{AgentBridge, START_CANCELLED};

/// A process that exits within this window without output died "early".
pub const EARLY_EXIT_WINDOW: Duration = Duration::from_secs(10);
/// Respawns attempted for one start before the failure is reported.
pub const MAX_RETRIES: u32 = 3;
/// Cap on the whole retry chain, so a slow-crashing omp cannot delay the
/// real error indefinitely.
pub const CHAIN_BUDGET: Duration = Duration::from_secs(20);
/// First backoff; doubles per retry (300 / 600 / 1200 ms).
const BACKOFF_BASE: Duration = Duration::from_millis(300);
/// Granularity of the cancellable backoff wait.
const POLL_STEP: Duration = Duration::from_millis(100);

/// What a reader thread should do once its process has exited.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExitVerdict {
    /// A superseded / stopped process: report nothing.
    Silent,
    /// Died early without output: respawn after a backoff.
    RetryStartup,
    /// A real exit: cache the reason and announce it.
    Report,
}

/// Pure exit policy. `lifetime` is how long this process ran; `chain_elapsed`
/// the time since the first attempt of the current start; `retries_used` the
/// respawns already made (0 for an explicit start).
pub fn decide_exit(
    is_current: bool,
    lines_seen: bool,
    lifetime: Duration,
    retries_used: u32,
    chain_elapsed: Duration,
) -> ExitVerdict {
    if !is_current {
        return ExitVerdict::Silent;
    }
    let early = !lines_seen && lifetime < EARLY_EXIT_WINDOW;
    if early && retries_used < MAX_RETRIES && chain_elapsed < CHAIN_BUDGET {
        ExitVerdict::RetryStartup
    } else {
        ExitVerdict::Report
    }
}

/// Wait before respawn number `retry` (1-based): 300 ms, 600 ms, 1200 ms.
pub fn backoff_delay(retry: u32) -> Duration {
    BACKOFF_BASE * 2u32.pow(retry.saturating_sub(1).min(6))
}

/// How to (re)spawn a session, carried by its reader thread.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RespawnSpec {
    pub cwd: PathBuf,
    pub resume: Option<String>,
    /// Respawns made so far; 0 for an explicit start.
    pub retries_used: u32,
    /// Start of the first attempt of this chain.
    pub began: Instant,
    /// Token of the `starting` entry this attempt acts for (see
    /// `AgentBridge::starting`); meaningless (0) for an explicit start.
    pub start_token: u64,
}

impl RespawnSpec {
    pub fn fresh(cwd: PathBuf, resume: Option<&str>) -> Self {
        Self {
            cwd,
            resume: resume.map(str::to_owned),
            retries_used: 0,
            began: Instant::now(),
            start_token: 0,
        }
    }

    /// The next respawn of the same chain, acting for the `starting` entry
    /// identified by `token`.
    fn next_attempt(&self, token: u64) -> Self {
        Self {
            retries_used: self.retries_used + 1,
            start_token: token,
            ..self.clone()
        }
    }
}

/// Facts a reader thread hands over when its process is gone.
pub struct ExitInput<'a> {
    /// stdout read failure, if that is why the reader stopped.
    pub io_error: Option<String>,
    pub lines_seen: bool,
    pub lifetime: Duration,
    pub stderr_lines: &'a Mutex<Vec<String>>,
    pub spec: &'a RespawnSpec,
}

/// Outcome of [`AgentBridge::settle_exit`].
#[derive(Debug, PartialEq, Eq)]
enum ExitAction {
    Silent,
    /// Announce this exit reason (empty = clean exit).
    Report(String),
    /// The session is `starting` again: respawn with this spec.
    Retry(RespawnSpec),
}

/// Reason string for a finished process (empty = clean exit).
fn exit_reason(io_error: Option<&str>, stderr_tail: &str, failed_status: Option<String>) -> String {
    io_error
        .map(str::to_owned)
        .or_else(|| (!stderr_tail.is_empty()).then(|| stderr_tail.to_owned()))
        .or(failed_status)
        .unwrap_or_default()
}

fn stderr_tail(lines: &Mutex<Vec<String>>) -> String {
    lines
        .lock()
        .map_or_else(|_| String::new(), |l| l.join("\n").trim().to_owned())
}

/// Kill + reap off-thread so the caller never blocks on a stuck process.
fn reap(mut child: Child) {
    thread::spawn(move || {
        let _ = child.kill();
        let _ = child.wait();
    });
}

impl AgentBridge {
    /// Entry point for a reader thread whose process ended.
    pub(super) fn on_exit(&self, app: &AppHandle, sid: &str, gen: u64, input: &ExitInput<'_>) {
        match self.settle_exit(sid, gen, input) {
            ExitAction::Silent => {
                eprintln!(
                    "[pidesk] session '{sid}' gen {gen}: superseded process ended; not reported"
                );
            }
            ExitAction::Report(reason) => {
                let _ = app.emit(&format!("agent://exit/{sid}"), reason);
            }
            ExitAction::Retry(next) => {
                let _ = app.emit(&format!("agent://starting/{sid}"), String::new());
                self.retry_startup(app, sid, &next);
            }
        }
    }

    /// Decide and apply the bookkeeping for a finished process, entirely
    /// inside one `sessions` critical section.
    fn settle_exit(&self, sid: &str, gen: u64, input: &ExitInput<'_>) -> ExitAction {
        let Ok(mut sessions) = self.sessions.lock() else {
            return ExitAction::Silent;
        };
        let is_current = sessions.get(sid).is_some_and(|i| i.gen == gen);
        let verdict = decide_exit(
            is_current,
            input.lines_seen,
            input.lifetime,
            input.spec.retries_used,
            input.spec.began.elapsed(),
        );
        if verdict == ExitVerdict::Silent {
            return ExitAction::Silent;
        }
        let tail = stderr_tail(input.stderr_lines);
        let child = sessions
            .remove(sid)
            .and_then(|mut inner| inner.child.take());

        if verdict == ExitVerdict::RetryStartup {
            // Still inside the `sessions` critical section: `is_running` /
            // `send` are blocked until `starting` already holds the id, so
            // the id is never observed as neither running nor starting.
            // A fresh token: any retry still waking up for an older start of
            // this id no longer owns it.
            let token = self.next_gen.fetch_add(1, Ordering::SeqCst);
            if let Ok(mut starting) = self.starting.lock() {
                starting.insert(sid.to_owned(), token);
            }
            drop(sessions);
            eprintln!(
                "[pidesk] session '{sid}' died {:?} after start without output (retry {}); stderr: {tail}",
                input.lifetime,
                input.spec.retries_used + 1
            );
            if let Some(c) = child {
                reap(c);
            }
            return ExitAction::Retry(input.spec.next_attempt(token));
        }

        // Only a child that is verifiably gone counts as reaped; one that
        // merely closed stdout (or whose status cannot be read) is killed
        // off-thread so it cannot linger as an orphan/zombie.
        let mut failed_status = None;
        if let Some(mut c) = child {
            match c.try_wait() {
                Ok(Some(status)) => {
                    failed_status =
                        (!status.success()).then(|| format!("Process exited with status {status}"));
                }
                _ => reap(c),
            }
        }
        let reason = exit_reason(input.io_error.as_deref(), &tail, failed_status);
        // `starting` -> `last_errors`: cache the reason before the id leaves
        // `starting`, so a reader that sees it gone also sees the failure.
        let mut starting = self.starting.lock().ok();
        if !reason.is_empty() {
            self.cache_error(sid, reason.clone());
        }
        if let Some(set) = starting.as_mut() {
            set.remove(sid);
        }
        ExitAction::Report(reason)
    }

    /// Cancellable backoff wait: `false` once the start identified by `token`
    /// was cancelled (`stop_session`, `stop_all`) or taken over by a newer
    /// start (new `start_session`, newer respawn).
    fn wait_backoff(&self, sid: &str, token: u64, delay: Duration) -> bool {
        let deadline = Instant::now() + delay;
        loop {
            if !self.owns_start(sid, token) {
                return false;
            }
            let Some(left) = deadline.checked_duration_since(Instant::now()) else {
                return true;
            };
            if left.is_zero() {
                return true;
            }
            thread::sleep(left.min(POLL_STEP));
        }
    }

    /// Respawn after an early death. Runs on the dying reader's thread.
    fn retry_startup(&self, app: &AppHandle, sid: &str, spec: &RespawnSpec) {
        let token = spec.start_token;
        if !self.wait_backoff(sid, token, backoff_delay(spec.retries_used)) {
            return;
        }
        match self.spawn_and_install(sid, spec.clone(), app, true) {
            Ok(()) => {}
            Err(e) if e == START_CANCELLED => {}
            Err(e) => {
                if self.fail_start(sid, token, e.clone()) {
                    let _ = app.emit(&format!("agent://exit/{sid}"), e);
                }
            }
        }
    }

    /// Conclude the start identified by `token` as failed: cache the error,
    /// then leave `starting`. Returns `false` (and does nothing) when a stop
    /// or a newer start already took the id over.
    pub(super) fn fail_start(&self, sid: &str, token: u64, err: String) -> bool {
        let Ok(mut set) = self.starting.lock() else {
            return false;
        };
        if set.get(sid) != Some(&token) {
            return false;
        }
        eprintln!("[pidesk] session '{sid}' did not start: {err}");
        self.cache_error(sid, err);
        set.remove(sid);
        true
    }
}

#[cfg(test)]
mod tests;
