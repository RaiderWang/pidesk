//! `KGlobalAccel` D-Bus global shortcut backend for Linux Wayland (KF5).
//!
//! Registers `PiDesk` actions with `org.kde.kglobalaccel` (hosted by
//! `ukui-kwin_wayland` on Kylin V10 SP1) so shortcuts work without X11
//! `XGrabKey` state-sticking or focus loss on native Wayland windows.

#![cfg(target_os = "linux")]

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::AppHandle;
use zbus::blocking::{Connection, MessageIterator};
use zbus::message::Type as MessageType;
use zbus::zvariant::OwnedObjectPath;
use zbus::MatchRule;

use crate::shortcut_backend::{conflict_error, is_binding_accepted};
use crate::shortcut_qt_key::to_qt_key;

const SERVICE: &str = "org.kde.kglobalaccel";
const OBJ_PATH: &str = "/kglobalaccel";
const IFACE: &str = "org.kde.KGlobalAccel";
const COMP_IFACE: &str = "org.kde.kglobalaccel.Component";

const COMPONENT: &str = "pidesk";
const COMPONENT_FRIENDLY: &str = "PiDesk";
const COMPONENT_PATH_FALLBACK: &str = "/component/pidesk";

/// KF5 `KGlobalAccel::SetShortcutFlag::SetPresent` (`0x2`).
const FLAG_SET_PRESENT: u32 = 2;
/// KF5 `KGlobalAccel::SetShortcutFlag::NoAutoloading` (`0x4`).
/// Ensures our requested key is applied instead of stale config entries.
const FLAG_NO_AUTOLOADING: u32 = 4;
const SET_FLAGS: u32 = FLAG_SET_PRESENT | FLAG_NO_AUTOLOADING;

/// Check whether `org.kde.kglobalaccel` is already owned on the session bus.
///
/// Uses `org.freedesktop.DBus.NameHasOwner` so it never triggers D-Bus
/// activation of `/usr/bin/kglobalaccel5` on non-KDE desktops.
#[must_use]
pub fn is_service_owned() -> bool {
    let Ok(conn) = Connection::session() else {
        return false;
    };
    let Ok(reply) = conn.call_method(
        Some("org.freedesktop.DBus"),
        "/org/freedesktop/DBus",
        Some("org.freedesktop.DBus"),
        "NameHasOwner",
        &(SERVICE,),
    ) else {
        return false;
    };
    reply.body().deserialize::<bool>().unwrap_or(false)
}

fn canonical_action(action: &str) -> Result<&'static str, String> {
    match action {
        "quick_bar" => Ok("quick_bar"),
        "screenshot" => Ok("screenshot"),
        other => Err(format!("unknown shortcut kind: {other}")),
    }
}

fn action_id(action: &str) -> [&str; 4] {
    let friendly = match action {
        "quick_bar" => "Toggle Quick Bar",
        "screenshot" => "Region Screenshot",
        other => other,
    };
    [COMPONENT, action, COMPONENT_FRIENDLY, friendly]
}

fn do_register(conn: &Connection, action: &str) -> Result<(), String> {
    let id = action_id(action);
    conn.call_method(
        Some(SERVICE),
        OBJ_PATH,
        Some(IFACE),
        "doRegister",
        &(id.as_slice(),),
    )
    .map_err(|e| format!("KGlobalAccel doRegister({action}) failed: {e}"))?;
    Ok(())
}

fn call_set_shortcut(conn: &Connection, action: &str, key: i32) -> Result<Vec<i32>, String> {
    let id = action_id(action);
    let keys = [key];
    let reply = conn
        .call_method(
            Some(SERVICE),
            OBJ_PATH,
            Some(IFACE),
            "setShortcut",
            &(id.as_slice(), keys.as_slice(), SET_FLAGS),
        )
        .map_err(|e| format!("KGlobalAccel setShortcut({action}) failed: {e}"))?;
    reply
        .body()
        .deserialize::<Vec<i32>>()
        .map_err(|e| format!("KGlobalAccel setShortcut({action}) bad reply: {e}"))
}

fn get_component_path(conn: &Connection) -> Result<OwnedObjectPath, String> {
    let reply = conn
        .call_method(
            Some(SERVICE),
            OBJ_PATH,
            Some(IFACE),
            "getComponent",
            &(COMPONENT,),
        )
        .map_err(|e| format!("KGlobalAccel getComponent failed: {e}"))?;
    reply
        .body()
        .deserialize::<OwnedObjectPath>()
        .map_err(|e| format!("KGlobalAccel getComponent bad reply: {e}"))
}

fn call_unregister(conn: &Connection, action: &str) {
    let _ = conn.call_method(
        Some(SERVICE),
        OBJ_PATH,
        Some(IFACE),
        "unregister",
        &(COMPONENT, action),
    );
}

/// Active `KGlobalAccel` registration owned by this process.
pub struct KGlobalAccelClient {
    conn: Connection,
    /// Actions currently registered *and* bound to a non-zero key.
    registered: Mutex<HashSet<&'static str>>,
    stop: Arc<AtomicBool>,
}

impl Drop for KGlobalAccelClient {
    fn drop(&mut self) {
        self.unregister_all();
    }
}

impl KGlobalAccelClient {
    /// Register both `quick_bar` and `screenshot`.
    ///
    /// D-Bus / protocol / key-parse errors roll back all registered actions and
    /// return `Err` so the caller can fall back wholesale to the Tauri plugin.
    /// Single-key conflicts (`setShortcut` returning `[0]`) keep `KGlobalAccel`
    /// active for the other action and are returned in the conflict list so the
    /// user can rebind (or retry the same key once the conflict clears).
    pub fn register_pair(
        app: &AppHandle,
        qb_shortcut: &str,
        ss_shortcut: &str,
    ) -> Result<(Self, Vec<String>), String> {
        let qb_key = to_qt_key(qb_shortcut)?;
        let ss_key = to_qt_key(ss_shortcut)?;

        let conn =
            Connection::session().map_err(|e| format!("D-Bus session connection failed: {e}"))?;

        let mut registered: HashSet<&'static str> = HashSet::with_capacity(2);
        let mut conflicts: Vec<String> = Vec::new();
        let steps = [
            ("quick_bar", qb_shortcut, qb_key),
            ("screenshot", ss_shortcut, ss_key),
        ];

        for (action, raw, key) in steps {
            match register_one(&conn, action, key) {
                Ok(true) => {
                    registered.insert(action);
                }
                Ok(false) => {
                    // Clean up the unbound entry so `kglobalshortcutsrc` has no `none` row.
                    call_unregister(&conn, action);
                    conflicts.push(format!("{action} ({raw}): {}", conflict_error(raw)));
                }
                Err(e) => {
                    for done in &registered {
                        call_unregister(&conn, done);
                    }
                    return Err(e);
                }
            }
        }

        let owned_path = if registered.is_empty() {
            None
        } else {
            match get_component_path(&conn) {
                Ok(p) => Some(p),
                Err(e) => {
                    for done in &registered {
                        call_unregister(&conn, done);
                    }
                    return Err(e);
                }
            }
        };
        let comp_path = owned_path
            .as_ref()
            .map_or(COMPONENT_PATH_FALLBACK, |p| p.as_str());

        let stop = Arc::new(AtomicBool::new(false));
        if let Err(e) = spawn_listener(app.clone(), comp_path, Arc::clone(&stop)) {
            for done in &registered {
                call_unregister(&conn, done);
            }
            return Err(e);
        }

        Ok((
            Self {
                conn,
                registered: Mutex::new(registered),
                stop,
            },
            conflicts,
        ))
    }

    /// Whether `action` currently holds a live `KGlobalAccel` binding.
    #[must_use]
    pub fn is_action_bound(&self, action: &str) -> bool {
        self.registered
            .lock()
            .is_ok_and(|guard| guard.contains(action))
    }

    /// Rebind one action to `new_shortcut`, restoring `old_shortcut` on conflict.
    pub fn set_action_shortcut(
        &self,
        action: &str,
        new_shortcut: &str,
        old_shortcut: &str,
    ) -> Result<(), String> {
        let action = canonical_action(action)?;
        let new_key = to_qt_key(new_shortcut)?;
        let was_bound = self.is_action_bound(action);

        if !was_bound {
            do_register(&self.conn, action)?;
        }

        let actual = call_set_shortcut(&self.conn, action, new_key)?;
        if is_binding_accepted(&actual, new_key) {
            if let Ok(mut guard) = self.registered.lock() {
                guard.insert(action);
            }
            return Ok(());
        }

        // KF5 clears the action's shortcut to `[0]` on conflict.
        if was_bound {
            let restored = to_qt_key(old_shortcut).is_ok_and(|old_key| {
                call_set_shortcut(&self.conn, action, old_key)
                    .is_ok_and(|r| is_binding_accepted(&r, old_key))
            });
            if !restored {
                call_unregister(&self.conn, action);
                if let Ok(mut guard) = self.registered.lock() {
                    guard.remove(action);
                }
            }
        } else {
            call_unregister(&self.conn, action);
        }
        Err(conflict_error(new_shortcut))
    }

    /// Remove all shortcuts registered by this process from `kglobalshortcutsrc`.
    ///
    /// Safe to call multiple times: subsequent calls are no-ops.
    pub fn unregister_all(&self) {
        self.stop.store(true, Ordering::Relaxed);
        let actions = {
            let Ok(mut guard) = self.registered.lock() else {
                return;
            };
            std::mem::take(&mut *guard)
        };
        for action in actions {
            call_unregister(&self.conn, action);
        }
    }
}

/// Returns `Ok(true)` when bound, `Ok(false)` on key conflict, `Err` on D-Bus error.
fn register_one(conn: &Connection, action: &'static str, key: i32) -> Result<bool, String> {
    do_register(conn, action)?;
    let actual = call_set_shortcut(conn, action, key)?;
    Ok(is_binding_accepted(&actual, key))
}

fn spawn_listener(app: AppHandle, comp_path: &str, stop: Arc<AtomicBool>) -> Result<(), String> {
    let conn = Connection::session()
        .map_err(|e| format!("KGlobalAccel listener D-Bus connection failed: {e}"))?;
    let rule = MatchRule::builder()
        .msg_type(MessageType::Signal)
        .interface(COMP_IFACE)
        .map_err(|e| format!("invalid match rule interface: {e}"))?
        .member("globalShortcutPressed")
        .map_err(|e| format!("invalid match rule member: {e}"))?
        .path(comp_path)
        .map_err(|e| format!("invalid match rule path: {e}"))?
        .add_arg(COMPONENT)
        .map_err(|e| format!("invalid match rule arg: {e}"))?
        .build();

    let iter = MessageIterator::for_match_rule(rule, &conn, Some(16))
        .map_err(|e| format!("KGlobalAccel match rule subscribe failed: {e}"))?;

    std::thread::Builder::new()
        .name("pidesk-kglobalaccel".to_string())
        .spawn(move || listen_loop(&app, iter, &stop))
        .map_err(|e| format!("failed to spawn KGlobalAccel listener thread: {e}"))?;
    Ok(())
}

fn listen_loop(app: &AppHandle, iter: MessageIterator, stop: &AtomicBool) {
    for msg in iter {
        if stop.load(Ordering::Relaxed) {
            break;
        }
        let Ok(msg) = msg else {
            eprintln!("[pidesk] KGlobalAccel listener stream error; stopping");
            break;
        };
        let Ok((comp, action, _timestamp)) = msg.body().deserialize::<(String, String, i64)>()
        else {
            continue;
        };
        if comp != COMPONENT {
            continue;
        }
        dispatch_action(app, &action);
    }
}

fn dispatch_action(app: &AppHandle, action: &str) {
    match action {
        "quick_bar" => {
            // `toggle_quick_bar` dispatches non-blockingly to the main thread.
            let _ = crate::quick_bar::toggle_quick_bar(app.clone());
        }
        "screenshot" => {
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || {
                crate::shortcut::handle_screenshot_action(&handle);
            });
        }
        _ => {}
    }
}

// ── Tests ───────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn action_id_has_expected_shape() {
        let qb = action_id("quick_bar");
        assert_eq!(qb[0], COMPONENT);
        assert_eq!(qb[1], "quick_bar");
        assert_eq!(qb[2], COMPONENT_FRIENDLY);
        assert_eq!(qb[3], "Toggle Quick Bar");

        let ss = action_id("screenshot");
        assert_eq!(ss[1], "screenshot");
    }

    #[test]
    fn set_flags_include_present_and_no_autoloading() {
        assert_eq!(SET_FLAGS, 6);
        assert_ne!(SET_FLAGS & FLAG_SET_PRESENT, 0);
        assert_ne!(SET_FLAGS & FLAG_NO_AUTOLOADING, 0);
    }

    #[test]
    fn canonical_action_accepts_known_and_rejects_unknown() {
        assert_eq!(canonical_action("quick_bar"), Ok("quick_bar"));
        assert_eq!(canonical_action("screenshot"), Ok("screenshot"));
        assert!(canonical_action("other").is_err());
    }
}
