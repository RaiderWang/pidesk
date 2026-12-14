use super::*;

#[test]
fn starting_flag_tracks_set_and_clear() {
    let bridge = AgentBridge::new();
    assert!(!bridge.is_starting("a"));
    assert!(bridge.set_starting("a", true));
    assert!(bridge.is_starting("a"));
    assert!(!bridge.is_starting("b"));
    assert!(bridge.set_starting("a", false));
    assert!(!bridge.is_starting("a"));
    // Clearing something that was never starting reports no change,
    // which is how a grace thread detects it was superseded.
    assert!(!bridge.set_starting("a", false));
}

#[test]
fn send_reports_starting_before_generic_not_found() {
    let bridge = AgentBridge::new();
    assert_eq!(
        bridge.send("a", "{}"),
        Err("session 'a' not found".to_string())
    );
    bridge.set_starting("a", true);
    assert_eq!(bridge.send("a", "{}"), Err("agent is starting".to_string()));
    bridge.set_starting("a", false);
    bridge.cache_error("a", "boom".to_string());
    assert_eq!(bridge.send("a", "{}"), Err("boom".to_string()));
}

#[test]
fn finish_grace_failure_caches_error_before_clearing_starting() {
    let bridge = AgentBridge::new();
    let token = bridge.begin_starting("a");
    bridge.finish_grace("a", token, Err("no omp".to_string()));
    assert!(!bridge.is_starting("a"));
    assert_eq!(bridge.last_error("a"), Some("no omp".to_string()));
}

#[test]
fn finish_grace_success_leaves_a_newer_start_alone() {
    let bridge = AgentBridge::new();
    let grace = bridge.begin_starting("a");
    // The grace attempt installed (which left `starting`), then its process
    // died early and a respawn took the id over before the grace thread ran
    // `finish_grace`: that late `Ok` must not cancel the respawn.
    bridge.set_starting("a", false);
    let respawn = bridge.begin_starting("a");
    bridge.finish_grace("a", grace, Ok(()));
    assert!(bridge.owns_start("a", respawn));
    assert_eq!(bridge.last_error("a"), None);
}

#[test]
fn finish_grace_drops_a_superseded_outcome() {
    let bridge = AgentBridge::new();
    // An explicit start/stop already took the id over.
    let token = bridge.begin_starting("a");
    bridge.stop_session("a");
    bridge.finish_grace("a", token, Err("stale".to_string()));
    assert_eq!(bridge.last_error("a"), None);
    assert!(!bridge.is_starting("a"));
}

#[test]
fn finish_grace_failure_of_an_old_start_does_not_touch_a_newer_one() {
    let bridge = AgentBridge::new();
    let old = bridge.begin_starting("a");
    let newer = bridge.begin_starting("a");
    bridge.finish_grace("a", old, Err("stale".to_string()));
    assert!(bridge.owns_start("a", newer));
    assert_eq!(bridge.last_error("a"), None);
}

#[test]
fn may_install_requires_the_owning_start_only_for_pending_attempts() {
    let bridge = AgentBridge::new();
    assert!(bridge.may_install("a", false, 0));
    assert!(!bridge.may_install("a", true, 0));
    let token = bridge.begin_starting("a");
    assert!(bridge.may_install("a", true, token));
    assert!(!bridge.may_install("a", true, token + 1), "foreign token");
    bridge.stop_session("a");
    assert!(!bridge.may_install("a", true, token));
}

#[test]
fn a_newer_start_invalidates_the_older_token() {
    let bridge = AgentBridge::new();
    let old = bridge.begin_starting("a");
    let newer = bridge.begin_starting("a");
    assert_ne!(old, newer);
    assert!(!bridge.owns_start("a", old));
    assert!(bridge.owns_start("a", newer));
}

#[test]
fn stop_all_cancels_pending_starts() {
    let bridge = AgentBridge::new();
    let a = bridge.begin_starting("a");
    bridge.set_starting("b", true);
    bridge.stop_all();
    assert!(!bridge.is_starting("a"));
    assert!(!bridge.is_starting("b"));
    assert!(!bridge.may_install("a", true, a));
}

#[test]
fn stop_session_cancels_a_pending_start() {
    let bridge = AgentBridge::new();
    bridge.set_starting("a", true);
    bridge.stop_session("a");
    assert!(!bridge.is_starting("a"));
}
