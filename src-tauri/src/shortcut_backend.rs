//! Global shortcut backend selection and shared pure validation helpers.
//!
//! Kept cross-platform so selection logic and unit tests run on every CI OS.

use crate::screenshot_backend::is_wayland;
use crate::shortcut_qt_key::to_qt_key_for_platform;

/// Error code returned when a user picks a key already bound to another action.
pub const ERR_CONFLICT_PREFIX: &str = "shortcut_conflict:";
/// Error code returned when both `quick_bar` and `screenshot` share one key.
pub const ERR_DUPLICATE: &str = "shortcut_duplicate";

/// Which global shortcut implementation to use.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShortcutBackend {
    /// Standard `tauri-plugin-global-shortcut` path (Windows, macOS, X11,
    /// and fallback when `KGlobalAccel` is unavailable or fails to register).
    Plugin,
    /// Linux Wayland with an already-running `org.kde.kglobalaccel` service.
    KGlobalAccel,
}

/// Choose the shortcut backend without triggering D-Bus activation.
///
/// `kglobalaccel_owned` must come from `org.freedesktop.DBus.NameHasOwner`,
/// never from sending a message directly to `org.kde.kglobalaccel`.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[must_use]
pub fn choose_backend(
    is_linux: bool,
    session_type: &str,
    wayland_display: &str,
    kglobalaccel_owned: bool,
) -> ShortcutBackend {
    if is_linux && is_wayland(session_type, wayland_display) && kglobalaccel_owned {
        ShortcutBackend::KGlobalAccel
    } else {
        ShortcutBackend::Plugin
    }
}

/// Whether `KGlobalAccel::setShortcut` accepted the exact requested key.
///
/// KF5 returns `[0]` or an empty array when the key is already bound to
/// another action (without stealing it).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[must_use]
pub fn is_binding_accepted(actual: &[i32], expected_key: i32) -> bool {
    expected_key != 0 && actual.first() == Some(&expected_key)
}

/// Whether two shortcut strings represent the same key combination on a platform.
#[must_use]
pub fn is_same_shortcut(a: &str, b: &str, is_macos: bool) -> bool {
    if let (Ok(ka), Ok(kb)) = (
        to_qt_key_for_platform(a, is_macos),
        to_qt_key_for_platform(b, is_macos),
    ) {
        return ka == kb;
    }
    a.trim().eq_ignore_ascii_case(b.trim())
}

/// Format a conflict error code for the frontend to translate via `window.t()`.
#[must_use]
pub fn conflict_error(shortcut: &str) -> String {
    format!("{ERR_CONFLICT_PREFIX}{shortcut}")
}

/// Whether a `global-shortcut` plugin registration error indicates a key conflict.
#[must_use]
pub fn is_plugin_conflict_error(msg: &str) -> bool {
    let lower = msg.to_ascii_lowercase();
    lower.contains("already registered") || lower.contains("alreadyregistered")
}

// ── Tests ───────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linux_wayland_with_kglobalaccel_uses_native() {
        assert_eq!(
            choose_backend(true, "wayland", "wayland-0", true),
            ShortcutBackend::KGlobalAccel
        );
        assert_eq!(
            choose_backend(true, "", "wayland-0", true),
            ShortcutBackend::KGlobalAccel
        );
    }

    #[test]
    fn other_environments_use_plugin() {
        assert_eq!(
            choose_backend(false, "wayland", "wayland-0", true),
            ShortcutBackend::Plugin
        );
        assert_eq!(
            choose_backend(true, "x11", "", true),
            ShortcutBackend::Plugin
        );
        assert_eq!(
            choose_backend(true, "wayland", "wayland-0", false),
            ShortcutBackend::Plugin
        );
        assert_eq!(choose_backend(true, "", "", false), ShortcutBackend::Plugin);
    }

    #[test]
    fn binding_acceptance_checks_exact_nonzero_key() {
        assert!(is_binding_accepted(&[0x0c00_0020], 0x0c00_0020));
        assert!(!is_binding_accepted(&[0], 0x0c00_0020));
        assert!(!is_binding_accepted(&[], 0x0c00_0020));
        assert!(!is_binding_accepted(&[0x0800_0053], 0x0c00_0020));
        assert!(!is_binding_accepted(&[0], 0));
    }

    #[test]
    fn same_shortcut_normalizes_aliases() {
        // Linux / Windows: CmdOrCtrl == Ctrl != Cmd/Meta
        assert!(is_same_shortcut(
            "CmdOrCtrl+Alt+Space",
            "Ctrl+Alt+Space",
            false
        ));
        assert!(!is_same_shortcut("CmdOrCtrl+S", "Cmd+S", false));
        assert!(is_same_shortcut("alt+s", "Alt+S", false));
        assert!(!is_same_shortcut("CmdOrCtrl+Alt+Space", "Alt+S", false));

        // macOS: CmdOrCtrl == Cmd/Meta/Super != Ctrl
        assert!(is_same_shortcut("CmdOrCtrl+S", "Cmd+S", true));
        assert!(is_same_shortcut("CmdOrCtrl+S", "Meta+S", true));
        assert!(!is_same_shortcut("CmdOrCtrl+S", "Ctrl+S", true));
    }

    #[test]
    fn conflict_helpers() {
        assert_eq!(conflict_error("Alt+S"), "shortcut_conflict:Alt+S");
        assert!(is_plugin_conflict_error("HotKey already registered"));
        assert!(is_plugin_conflict_error("AlreadyRegistered(Alt+S)"));
        assert!(!is_plugin_conflict_error("unknown key"));
    }
}
