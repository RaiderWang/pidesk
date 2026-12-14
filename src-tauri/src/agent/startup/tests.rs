use super::*;
use crate::agent::inner::BridgeInner;

const SHORT: Duration = Duration::from_secs(1);

fn spec(retries_used: u32) -> RespawnSpec {
    RespawnSpec {
        retries_used,
        ..RespawnSpec::fresh(PathBuf::from("."), None)
    }
}

fn install(bridge: &AgentBridge, sid: &str, gen: u64) {
    bridge.sessions.lock().expect("sessions").insert(
        sid.to_owned(),
        BridgeInner {
            gen,
            stdin: None,
            child: None,
        },
    );
}

fn input<'a>(
    lines: &'a Mutex<Vec<String>>,
    spec: &'a RespawnSpec,
    lines_seen: bool,
    lifetime: Duration,
) -> ExitInput<'a> {
    ExitInput {
        io_error: None,
        lines_seen,
        lifetime,
        stderr_lines: lines,
        spec,
    }
}

/// Settle the early death of `gen` and return the respawn spec it hands over.
fn early_death(bridge: &AgentBridge, sid: &str, gen: u64) -> RespawnSpec {
    let lines = Mutex::new(Vec::new());
    let s = spec(0);
    match bridge.settle_exit(sid, gen, &input(&lines, &s, false, SHORT)) {
        ExitAction::Retry(next) => next,
        other => panic!("expected Retry, got {other:?}"),
    }
}

#[test]
fn stale_generation_is_silent_whatever_else() {
    assert_eq!(
        decide_exit(false, false, SHORT, 0, SHORT),
        ExitVerdict::Silent
    );
    assert_eq!(
        decide_exit(false, true, SHORT, 9, CHAIN_BUDGET),
        ExitVerdict::Silent
    );
}

#[test]
fn early_death_without_output_retries() {
    assert_eq!(
        decide_exit(true, false, SHORT, 0, SHORT),
        ExitVerdict::RetryStartup
    );
    assert_eq!(
        decide_exit(true, false, SHORT, MAX_RETRIES - 1, SHORT),
        ExitVerdict::RetryStartup
    );
}

#[test]
fn window_boundary_is_exclusive() {
    let just_in = Duration::from_millis(9_999);
    assert!(just_in < EARLY_EXIT_WINDOW);
    assert_eq!(
        decide_exit(true, false, just_in, 0, SHORT),
        ExitVerdict::RetryStartup
    );
    assert_eq!(
        decide_exit(true, false, EARLY_EXIT_WINDOW, 0, SHORT),
        ExitVerdict::Report
    );
}

#[test]
fn retries_and_budget_are_hard_caps() {
    assert_eq!(
        decide_exit(true, false, SHORT, MAX_RETRIES, SHORT),
        ExitVerdict::Report
    );
    assert_eq!(
        decide_exit(true, false, SHORT, 0, CHAIN_BUDGET),
        ExitVerdict::Report
    );
}

#[test]
fn a_process_that_produced_output_is_reported_not_retried() {
    assert_eq!(
        decide_exit(true, true, SHORT, 0, SHORT),
        ExitVerdict::Report
    );
}

#[test]
fn backoff_doubles_from_300ms() {
    assert_eq!(backoff_delay(1), Duration::from_millis(300));
    assert_eq!(backoff_delay(2), Duration::from_millis(600));
    assert_eq!(backoff_delay(3), Duration::from_millis(1200));
    assert_eq!(backoff_delay(0), Duration::from_millis(300));
}

#[test]
fn exit_reason_priority() {
    assert_eq!(exit_reason(Some("io"), "tail", Some("status".into())), "io");
    assert_eq!(exit_reason(None, "tail", Some("status".into())), "tail");
    assert_eq!(exit_reason(None, "", Some("status".into())), "status");
    assert_eq!(exit_reason(None, "", None), "");
}

#[test]
fn superseded_process_does_not_touch_errors_or_starting() {
    let bridge = AgentBridge::new();
    install(&bridge, "a", 2);
    let lines = Mutex::new(vec!["old stderr".to_string()]);
    let s = spec(0);
    // Generation 1 was replaced by generation 2.
    let action = bridge.settle_exit("a", 1, &input(&lines, &s, false, SHORT));
    assert_eq!(action, ExitAction::Silent);
    assert!(bridge.is_running("a"));
    assert_eq!(bridge.last_error("a"), None);
    assert!(!bridge.is_starting("a"));
}

#[test]
fn stopped_session_exit_is_silent() {
    let bridge = AgentBridge::new();
    install(&bridge, "a", 1);
    bridge.stop_session("a");
    let lines = Mutex::new(vec!["killed".to_string()]);
    let s = spec(0);
    let action = bridge.settle_exit("a", 1, &input(&lines, &s, false, SHORT));
    assert_eq!(action, ExitAction::Silent);
    assert_eq!(bridge.last_error("a"), None);
}

#[test]
fn early_death_hands_over_to_starting_without_a_gap() {
    let bridge = AgentBridge::new();
    install(&bridge, "a", 1);
    let lines = Mutex::new(vec!["boom".to_string()]);
    let s = spec(0);
    let action = bridge.settle_exit("a", 1, &input(&lines, &s, false, SHORT));
    let ExitAction::Retry(next) = action else {
        panic!("expected Retry, got {action:?}");
    };
    assert_eq!(next.retries_used, 1);
    assert!(!bridge.is_running("a"));
    assert!(bridge.is_starting("a"));
    assert!(
        bridge.owns_start("a", next.start_token),
        "the retry owns the new start"
    );
    // The transient stderr must not be cached as the final error.
    assert_eq!(bridge.last_error("a"), None);
    // While starting, `send` reports it instead of "not found".
    assert_eq!(bridge.send("a", "{}"), Err("agent is starting".to_string()));
}

#[test]
fn exhausted_retries_report_the_real_stderr_and_leave_starting() {
    let bridge = AgentBridge::new();
    install(&bridge, "a", 1);
    bridge.set_starting("a", true);
    let lines = Mutex::new(vec!["real failure".to_string()]);
    let s = spec(MAX_RETRIES);
    let action = bridge.settle_exit("a", 1, &input(&lines, &s, false, SHORT));
    assert_eq!(action, ExitAction::Report("real failure".to_string()));
    assert!(!bridge.is_starting("a"));
    assert!(!bridge.is_running("a"));
    assert_eq!(bridge.last_error("a"), Some("real failure".to_string()));
}

#[test]
fn clean_exit_after_output_reports_empty_and_caches_nothing() {
    let bridge = AgentBridge::new();
    install(&bridge, "a", 1);
    let lines = Mutex::new(Vec::new());
    let s = spec(0);
    let action = bridge.settle_exit("a", 1, &input(&lines, &s, true, Duration::from_secs(60)));
    assert_eq!(action, ExitAction::Report(String::new()));
    assert_eq!(bridge.last_error("a"), None);
    assert!(!bridge.is_running("a"));
}

#[test]
fn io_error_wins_over_stderr() {
    let bridge = AgentBridge::new();
    install(&bridge, "a", 1);
    let lines = Mutex::new(vec!["noise".to_string()]);
    let s = spec(0);
    let mut i = input(&lines, &s, true, SHORT);
    i.io_error = Some("stdout read error: x".into());
    assert_eq!(
        bridge.settle_exit("a", 1, &i),
        ExitAction::Report("stdout read error: x".to_string())
    );
}

#[test]
fn backoff_wait_is_cancelled_by_stop_and_by_takeover() {
    let bridge = AgentBridge::new();
    // Never pending (or already cancelled).
    assert!(!bridge.wait_backoff("a", 1, SHORT));
    let token = bridge.begin_starting("a");
    assert!(bridge.wait_backoff("a", token, Duration::from_millis(5)));
    // A newer start of the same id invalidates the old token.
    let newer = bridge.begin_starting("a");
    assert!(!bridge.wait_backoff("a", token, SHORT));
    assert!(bridge.wait_backoff("a", newer, Duration::from_millis(5)));
    bridge.stop_session("a");
    assert!(!bridge.wait_backoff("a", newer, SHORT));
}

#[test]
fn fail_start_caches_before_leaving_starting_and_ignores_takeovers() {
    let bridge = AgentBridge::new();
    assert!(!bridge.fail_start("a", 1, "x".into()));
    assert_eq!(bridge.last_error("a"), None);
    let token = bridge.begin_starting("a");
    assert!(bridge.fail_start("a", token, "no omp".into()));
    assert!(!bridge.is_starting("a"));
    assert_eq!(bridge.last_error("a"), Some("no omp".to_string()));
}

#[test]
fn a_late_retry_cannot_hijack_or_cancel_a_newer_starts_respawn() {
    let bridge = AgentBridge::new();
    // gen 1 dies early; its reader R1 holds `first` and is about to respawn.
    install(&bridge, "a", 1);
    let first = early_death(&bridge, "a", 1);
    // Meanwhile an explicit restart installs gen 2, which also dies early.
    bridge.set_starting("a", false);
    install(&bridge, "a", 2);
    let second = early_death(&bridge, "a", 2);
    assert_ne!(first.start_token, second.start_token);

    // R1 wakes up: it is no longer the owner of the pending start.
    assert!(!bridge.wait_backoff("a", first.start_token, SHORT));
    assert!(!bridge.may_install("a", true, first.start_token));
    assert!(!bridge.fail_start("a", first.start_token, "late spawn error".into()));
    assert_eq!(bridge.last_error("a"), None);
    // ...and the newer respawn is untouched.
    assert!(bridge.owns_start("a", second.start_token));
    assert!(bridge.may_install("a", true, second.start_token));
}

#[test]
fn respawn_spec_counts_retries_and_keeps_the_chain_start() {
    let first = RespawnSpec::fresh(PathBuf::from("/p"), Some("sess.jsonl"));
    let next = first.next_attempt(7);
    assert_eq!(next.retries_used, 1);
    assert_eq!(next.start_token, 7);
    assert_eq!(next.resume.as_deref(), Some("sess.jsonl"));
    assert_eq!(next.began, first.began);
}
