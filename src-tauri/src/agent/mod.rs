//! Per-session omp process bridge.
//!
//! Each tab owns one omp child process spawned via `start_session`. Its
//! stdout is forwarded as `agent://line/{session_id}` Tauri events; its
//! exit (clean or otherwise) is announced as `agent://exit/{session_id}`.
//!
//! Submodules:
//! - [`inner`]  — `BridgeInner` per-session record (generation token,
//!   per-stdin mutex, child handle).
//! - [`spawn`]  — `spawn_omp` candidate-list resolution + Windows
//!   `CREATE_NO_WINDOW` flag.
//! - [`reader`] — stdout/stderr reader threads + bounded `read_until_capped`.
//! - [`workspace`] — default (app-private) cwd for "no project" sessions.
//! - [`startup`] — exit policy: superseded processes exit silently, a
//!   process that dies right after start without output is respawned with a
//!   backoff (lock order `sessions` → `starting` → `last_errors`).

pub mod grace;
mod inner;
mod reader;
pub mod spawn;
mod startup;
#[cfg(windows)]
mod win_env;
mod win_path;
pub mod workspace;

use std::borrow::Cow;
use std::collections::HashMap;
use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Instant;
use tauri::{AppHandle, Manager};

use inner::BridgeInner;
use reader::{spawn_stderr_reader, spawn_stdout_reader};
pub use spawn::ensure_gui_path;
use spawn::spawn_omp;
use startup::RespawnSpec;

/// Error reported by a grace-period attempt that was cancelled mid-spawn.
const START_CANCELLED: &str = "start cancelled";

/// Manages one omp process per tab session.
///
/// # Events
/// - `agent://line/{session_id}` — payload: a single JSON-encoded RPC
///   line (string). One event per line that omp wrote to stdout.
/// - `agent://exit/{session_id}` — payload: a string. Empty (`""`) on
///   normal process exit; non-empty contains a human-readable error
///   describing why the session ended (spawn failed, line truncated past
///   the safety cap, etc.). Frontends should treat any non-empty payload
///   as an error reason to surface. Only the *current* incarnation of a
///   session reports; a replaced or stopped process ends silently.
/// - `agent://starting/{session_id}` — empty payload: the process died right
///   after start and is being respawned; the final outcome is either a
///   `line` stream or an `exit` with the real reason.
pub struct AgentBridge {
    sessions: Mutex<HashMap<String, BridgeInner>>,
    /// Cached spawn / startup errors keyed by `session_id`. Populated on
    /// `start_session` failure, cleared on success. `send` checks this
    /// when no live session is found so the frontend gets the *real*
    /// reason (e.g. "omp not on PATH") instead of a generic "session not
    /// found". Also exposed via the `session_status` Tauri command for
    /// proactive frontend queries.
    last_errors: Mutex<HashMap<String, String>>,
    /// Sessions whose start is still being retried (post-update grace period
    /// or early-death respawn), each with the token of the start that owns
    /// it. Only the owner may conclude or install; a stale retry that wakes
    /// up after a newer start took the id over sees a different token.
    starting: Mutex<HashMap<String, u64>>,
    /// Source of both process generations and start tokens (unique).
    next_gen: AtomicU64,
}

impl AgentBridge {
    pub fn new() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
            last_errors: Mutex::new(HashMap::new()),
            starting: Mutex::new(HashMap::new()),
            next_gen: AtomicU64::new(1),
        }
    }

    /// Spawn omp for a session. If a session with this id already exists
    /// it is replaced atomically; the previous child is reaped on a
    /// background thread so this never blocks. On spawn failure the
    /// error string is cached so subsequent `send` / `session_status`
    /// calls can surface the real reason.
    pub fn start_session(
        &self,
        session_id: String,
        cwd: Option<&str>,
        resume: Option<&str>,
        app: AppHandle,
    ) -> Result<(), String> {
        // No project specified — pin the child to the dedicated app-private
        // workspace instead of letting it inherit the ambient CWD of the
        // Tauri process (fragile and different per launch site) or the exe
        // directory (can sit inside a repo under `cargo run`, or be
        // read-only under Program Files). The workspace stays empty so no
        // project files influence the agent. It is only created when needed.
        let cwd_path: Cow<'_, Path> = cwd.filter(|d| !d.is_empty()).map_or_else(
            || Cow::Owned(workspace::default_cwd(&app)),
            |dir| Cow::Borrowed(Path::new(dir)),
        );
        // An explicit start supersedes any grace-period retry loop.
        self.set_starting(&session_id, false);
        let spec = RespawnSpec::fresh(cwd_path.into_owned(), resume);
        self.spawn_and_install(&session_id, spec, &app, false)
            .inspect_err(|e| self.cache_error(&session_id, e.clone()))
    }

    /// Start a session on a background thread, retrying spawn failures for
    /// the post-update grace period (see [`grace`]). Returns immediately;
    /// the session counts as *starting* ([`Self::is_starting`]) until it
    /// is running or the grace period ends, and only then is a failure
    /// cached for `session_status`.
    pub fn start_session_with_grace(
        app: &AppHandle,
        session_id: String,
        cwd: Option<String>,
        resume: Option<String>,
    ) {
        let bridge = app.state::<Self>();
        bridge.clear_error(&session_id);
        let token = bridge.begin_starting(&session_id);
        let app = app.clone();
        thread::spawn(move || {
            let bridge = app.state::<Self>();
            let cwd_path = cwd.as_deref().filter(|d| !d.is_empty()).map_or_else(
                || workspace::default_cwd(&app),
                |dir| Path::new(dir).to_path_buf(),
            );
            let began = Instant::now();
            let result = grace::retry_with_grace(
                // Fresh spec per attempt: the early-death retry budget starts
                // at the attempt that actually spawned, not at the grace start.
                || {
                    let mut spec = RespawnSpec::fresh(cwd_path.clone(), resume.as_deref());
                    spec.start_token = token;
                    bridge.spawn_and_install(&session_id, spec, &app, true)
                },
                || began.elapsed(),
                |delay| {
                    thread::sleep(delay);
                    bridge.owns_start(&session_id, token)
                },
            );
            bridge.finish_grace(&session_id, token, result);
        });
    }

    /// Conclude a grace-period start. A success needs nothing: the install
    /// already left `starting` in the same critical section (and the id may
    /// legitimately be `starting` again for a *newer* respawn by now). A
    /// failure is cached before the id leaves `starting`; if a newer start
    /// or a stop took the id over (token mismatch), the outcome is dropped.
    fn finish_grace(&self, session_id: &str, token: u64, result: Result<(), String>) {
        if let Err(e) = result {
            self.fail_start(session_id, token, e);
        }
    }

    /// Whether a freshly spawned child may be registered. Attempts of a
    /// pending start (`require_starting`) must still own it: a `stop_session`,
    /// `stop_all` or any newer start since the last check cancels them.
    fn may_install(&self, session_id: &str, require_starting: bool, token: u64) -> bool {
        !require_starting || self.owns_start(session_id, token)
    }

    /// Spawn omp and register it as `session_id`, replacing any previous
    /// incarnation. Does not touch the cached-error state on failure; callers
    /// decide whether a failure is final. With `require_starting` the
    /// install is re-validated under the sessions lock and a cancelled
    /// attempt kills its child instead of registering it.
    ///
    /// `spec` also travels with the reader thread so an early death can be
    /// respawned (see `startup.rs`). A respawn (`retries_used > 0`) only
    /// installs into a *vacant* slot: if anything registered the id since the
    /// dead process was removed, the respawn is stale and is cancelled. A
    /// `require_starting` install leaves `starting` in the same critical
    /// section, so the id is never observed as neither starting nor running.
    fn spawn_and_install(
        &self,
        session_id: &str,
        spec: RespawnSpec,
        app: &AppHandle,
        require_starting: bool,
    ) -> Result<(), String> {
        let mut child = spawn_omp(&spec.cwd, spec.resume.as_deref())?;
        let stdin = child.stdin.take().expect("stdin piped");
        let stdout = child.stdout.take().expect("stdout piped");
        let stderr = child.stderr.take().expect("stderr piped");
        let stdin_arc = Arc::new(Mutex::new(stdin));
        let gen = self.next_gen.fetch_add(1, Ordering::SeqCst);

        // Atomic install: drop any previous BridgeInner under the lock,
        // install the new one in the same critical section.
        let installed = {
            let mut s = self
                .sessions
                .lock()
                .map_err(|_| "lock poisoned".to_string())?;
            let stale_respawn = spec.retries_used > 0 && s.contains_key(session_id);
            if !stale_respawn && self.may_install(session_id, require_starting, spec.start_token) {
                if require_starting {
                    if let Ok(mut starting) = self.starting.lock() {
                        starting.remove(session_id);
                    }
                }
                Some(s.insert(
                    session_id.to_owned(),
                    BridgeInner {
                        gen,
                        stdin: Some(stdin_arc),
                        child: Some(child),
                    },
                ))
            } else {
                // Cancelled while spawning: reap the stray child off-thread.
                drop(s);
                thread::spawn(move || {
                    let _ = child.kill();
                    let _ = child.wait();
                });
                None
            }
        };
        let Some(prev) = installed else {
            return Err(START_CANCELLED.to_string());
        };
        if let Some(mut prev) = prev {
            prev.stdin = None;
            if let Some(mut c) = prev.child.take() {
                // Reap off-thread so the Tauri command thread is never
                // blocked by a stuck process.
                thread::spawn(move || {
                    let _ = c.kill();
                    let _ = c.wait();
                });
            }
        }

        // Successful spawn — clear any cached error from a previous
        // failed attempt for this id.
        self.clear_error(session_id);

        let stderr_lines = Arc::new(Mutex::new(Vec::new()));
        spawn_stdout_reader(
            stderr_lines.clone(),
            session_id.to_owned(),
            gen,
            spec,
            app.clone(),
            stdout,
        );
        spawn_stderr_reader(session_id.to_owned(), stderr, stderr_lines);
        Ok(())
    }

    /// True while a start for `session_id` (grace period or early-death
    /// respawn) is still being retried.
    pub fn is_starting(&self, session_id: &str) -> bool {
        self.starting
            .lock()
            .is_ok_and(|set| set.contains_key(session_id))
    }

    /// Mark `session_id` as starting under a fresh token, superseding any
    /// earlier start of the same id. Returns the token its owner must present.
    fn begin_starting(&self, session_id: &str) -> u64 {
        let token = self.next_gen.fetch_add(1, Ordering::SeqCst);
        if let Ok(mut set) = self.starting.lock() {
            set.insert(session_id.to_owned(), token);
        }
        token
    }

    /// Whether the start identified by `token` still owns `session_id`.
    fn owns_start(&self, session_id: &str, token: u64) -> bool {
        self.starting
            .lock()
            .is_ok_and(|set| set.get(session_id) == Some(&token))
    }

    /// `true`: [`begin_starting`](Self::begin_starting) (token discarded);
    /// `false`: cancel whatever start is pending. Returns whether the set
    /// changed (i.e. for `false`: it *was* starting).
    fn set_starting(&self, session_id: &str, starting: bool) -> bool {
        if starting {
            let had = self.is_starting(session_id);
            self.begin_starting(session_id);
            return !had;
        }
        self.starting
            .lock()
            .is_ok_and(|mut set| set.remove(session_id).is_some())
    }

    /// Check if a session process is currently registered and active.
    pub fn is_running(&self, session_id: &str) -> bool {
        let Ok(s) = self.sessions.lock() else {
            return false;
        };
        s.contains_key(session_id)
    }

    pub fn stop_session(&self, session_id: &str) {
        self.set_starting(session_id, false);
        let removed = {
            // Best-effort cleanup: silently bail on a poisoned lock
            // rather than panicking. The map is only readable in error
            // paths from this point on anyway.
            let Ok(mut s) = self.sessions.lock() else {
                return;
            };
            s.remove(session_id)
        };
        if let Some(mut inner) = removed {
            inner.stdin = None;
            if let Some(mut c) = inner.child.take() {
                thread::spawn(move || {
                    let _ = c.kill();
                    let _ = c.wait();
                });
            }
        }
        self.clear_error(session_id);
    }

    /// Write a JSON line to the session's stdin. The map lock is held only
    /// long enough to clone the per-session stdin Arc; the actual write
    /// happens without the map lock so a blocked pipe never deadlocks
    /// concurrent management calls. If the session isn't running, the
    /// cached startup error (if any) takes precedence over a generic
    /// "session not found" so the frontend gets the real reason.
    pub fn send(&self, session_id: &str, line: &str) -> Result<(), String> {
        let stdin_arc = {
            let s = self
                .sessions
                .lock()
                .map_err(|_| "lock poisoned".to_string())?;
            if let Some(inner) = s.get(session_id) {
                inner.stdin.clone()
            } else {
                if self.is_starting(session_id) {
                    return Err("agent is starting".to_string());
                }
                if let Some(err) = self.last_error(session_id) {
                    return Err(err);
                }
                return Err(format!("session '{session_id}' not found"));
            }
        };
        let stdin_arc = stdin_arc.ok_or_else(|| "agent not running".to_string())?;

        // Strip any trailing CR/LF the caller appended. The omp RPC parser
        // is line-framed — a stray blank line corrupts the stream and a
        // newline embedded inside `line` would split one logical message
        // across two frames. We only handle the trailing case here; the
        // frontend is responsible for not embedding raw newlines in JSON
        // (which is invalid JSON anyway).
        let trimmed = line.trim_end_matches(['\r', '\n']);

        let mut stdin = stdin_arc
            .lock()
            .map_err(|_| "stdin lock poisoned".to_string())?;
        writeln!(*stdin, "{trimmed}").map_err(|e| e.to_string())?;
        // ChildStdin is unbuffered, but flush() costs nothing and keeps
        // the contract explicit.
        stdin.flush().map_err(|e| e.to_string())
    }

    /// Look up the last cached spawn / startup error for a `session_id`.
    /// Returns `None` if the session is currently running cleanly (or
    /// has never been started for this id).
    pub fn last_error(&self, session_id: &str) -> Option<String> {
        let Ok(errs) = self.last_errors.lock() else {
            return None;
        };
        errs.get(session_id).cloned()
    }

    fn cache_error(&self, session_id: &str, err: String) {
        if let Ok(mut errs) = self.last_errors.lock() {
            errs.insert(session_id.to_string(), err);
        }
    }

    fn clear_error(&self, session_id: &str) {
        if let Ok(mut errs) = self.last_errors.lock() {
            errs.remove(session_id);
        }
    }
}

impl Default for AgentBridge {
    fn default() -> Self {
        Self::new()
    }
}

impl AgentBridge {
    /// Kill and reap every session's child synchronously. Used on drop and
    /// before an in-process restart (which skips managed-state destructors),
    /// so no omp process is orphaned.
    pub fn stop_all(&self) {
        // Cancel pending grace-period starts first: an attempt re-checks
        // this set under the sessions lock, so none can slip in after the drain.
        if let Ok(mut starting) = self.starting.lock() {
            starting.clear();
        }
        if let Ok(mut sessions) = self.sessions.lock() {
            for (_, mut inner) in sessions.drain() {
                inner.stdin = None;
                if let Some(mut c) = inner.child.take() {
                    let _ = c.kill();
                    let _ = c.wait();
                }
            }
        }
    }
}

impl Drop for AgentBridge {
    fn drop(&mut self) {
        self.stop_all();
    }
}

#[cfg(test)]
mod tests;
