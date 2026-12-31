//! Global shortcut registration for Quick Bar and screenshot capture.
//!
//! The user's preferred shortcut strings are persisted as JSON in the app's
//! config directory (`quick-bar-shortcut.json`) so they survive restarts.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::GlobalShortcutExt;

#[cfg(target_os = "linux")]
use crate::shortcut_backend::{choose_backend, ShortcutBackend};
use crate::shortcut_backend::{
    conflict_error, is_plugin_conflict_error, is_same_shortcut, ERR_DUPLICATE,
};

/// Default Quick Bar shortcut when no config exists. Linux input methods
/// (fcitx) switch on a bare `Ctrl+Shift`, so it uses `Alt` there instead.
pub const DEFAULT_QUICK_BAR_SHORTCUT: &str = if cfg!(target_os = "linux") {
    "CmdOrCtrl+Alt+Space"
} else {
    "CmdOrCtrl+Shift+Space"
};
/// Default region screenshot shortcut when no config exists.
pub const DEFAULT_SCREENSHOT_SHORTCUT: &str = "Alt+S";

/// File name for the persisted shortcut config.
const CONFIG_FILE: &str = "quick-bar-shortcut.json";

fn default_quick_bar() -> String {
    DEFAULT_QUICK_BAR_SHORTCUT.to_string()
}

fn default_screenshot() -> String {
    DEFAULT_SCREENSHOT_SHORTCUT.to_string()
}

// ── Config persistence ──────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ShortcutConfig {
    #[serde(default = "default_quick_bar", alias = "shortcut")]
    pub quick_bar: String,
    #[serde(default = "default_screenshot")]
    pub screenshot: String,
}

impl Default for ShortcutConfig {
    fn default() -> Self {
        Self {
            quick_bar: default_quick_bar(),
            screenshot: default_screenshot(),
        }
    }
}

/// Resolve the config file path inside the app's config directory.
fn config_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("config dir error: {e}"))?;
    Ok(dir.join(CONFIG_FILE))
}

/// Read the persisted shortcut config, falling back to default.
pub fn read_config(app: &AppHandle) -> ShortcutConfig {
    let Ok(path) = config_path(app) else {
        return ShortcutConfig::default();
    };
    let Ok(data) = fs::read_to_string(&path) else {
        return ShortcutConfig::default();
    };
    serde_json::from_str(&data).unwrap_or_default()
}

/// Write the shortcut config to disk.
fn write_config(app: &AppHandle, cfg: &ShortcutConfig) -> Result<(), String> {
    let path = config_path(app)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("mkdir error: {e}"))?;
    }
    let json = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    fs::write(&path, json).map_err(|e| format!("write error: {e}"))
}

// ── Backend state ───────────────────────────────────────────────────────

enum ActiveBackend {
    Plugin,
    #[cfg(target_os = "linux")]
    KGlobalAccel(crate::shortcut_kglobalaccel::KGlobalAccelClient),
}

/// Process-wide owner of the active global shortcut backend.
pub struct ShortcutState(Mutex<ActiveBackend>);

impl Default for ShortcutState {
    fn default() -> Self {
        Self(Mutex::new(ActiveBackend::Plugin))
    }
}

fn is_using_kglobalaccel(app: &AppHandle) -> bool {
    app.try_state::<ShortcutState>().is_some_and(|st| {
        st.0.lock().is_ok_and(|guard| match &*guard {
            #[cfg(target_os = "linux")]
            ActiveBackend::KGlobalAccel(_) => true,
            ActiveBackend::Plugin => false,
        })
    })
}

fn is_action_bound(app: &AppHandle, kind: &str, current: &str) -> bool {
    #[cfg(not(target_os = "linux"))]
    let _ = kind;
    let kga_state = app.try_state::<ShortcutState>().and_then(|st| {
        let guard = st.0.lock().ok()?;
        match &*guard {
            #[cfg(target_os = "linux")]
            ActiveBackend::KGlobalAccel(client) => Some(client.is_action_bound(kind)),
            ActiveBackend::Plugin => None,
        }
    });
    kga_state.unwrap_or_else(|| app.global_shortcut().is_registered(current))
}

#[cfg(target_os = "linux")]
fn select_backend_from_env() -> ShortcutBackend {
    let session_type = std::env::var("XDG_SESSION_TYPE").unwrap_or_default();
    let wayland_display = std::env::var("WAYLAND_DISPLAY").unwrap_or_default();
    // Check `NameHasOwner` only on Wayland sessions so we never touch D-Bus
    // on X11 or activate `kglobalaccel5` on non-KDE desktops.
    let owned = crate::screenshot_backend::is_wayland(&session_type, &wayland_display)
        && crate::shortcut_kglobalaccel::is_service_owned();
    choose_backend(true, &session_type, &wayland_display, owned)
}

/// Release any native shortcuts registered by this process.
///
/// Safe to call even if `register_initial` never ran (e.g. a second instance
/// exiting during single-instance handoff): `ActiveBackend::Plugin` is a no-op.
pub fn cleanup(app: &AppHandle) {
    if let Some(st) = app.try_state::<ShortcutState>() {
        if let Ok(guard) = st.0.lock() {
            match &*guard {
                #[cfg(target_os = "linux")]
                ActiveBackend::KGlobalAccel(client) => client.unregister_all(),
                ActiveBackend::Plugin => {}
            }
        }
    }
}

// ── Registration ────────────────────────────────────────────────────────

/// Register both shortcuts initially during `setup`.
pub fn register_initial(app: &AppHandle) -> Result<(), String> {
    let cfg = read_config(app);

    #[cfg(target_os = "linux")]
    if select_backend_from_env() == ShortcutBackend::KGlobalAccel {
        match crate::shortcut_kglobalaccel::KGlobalAccelClient::register_pair(
            app,
            &cfg.quick_bar,
            &cfg.screenshot,
        ) {
            Ok((client, conflicts)) => {
                if let Some(st) = app.try_state::<ShortcutState>() {
                    if let Ok(mut guard) = st.0.lock() {
                        *guard = ActiveBackend::KGlobalAccel(client);
                    }
                }
                return if conflicts.is_empty() {
                    Ok(())
                } else {
                    Err(conflicts.join("; "))
                };
            }
            Err(e) => {
                eprintln!(
                    "[pidesk] KGlobalAccel unavailable ({e}); falling back to global-shortcut plugin"
                );
            }
        }
    }

    let mut errors = Vec::new();
    if let Err(e) = register_shortcut(app, &cfg.quick_bar) {
        errors.push(format!("quick_bar ({}): {e}", cfg.quick_bar));
    }
    if let Err(e) = register_shortcut(app, &cfg.screenshot) {
        errors.push(format!("screenshot ({}): {e}", cfg.screenshot));
    }

    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors.join("; "))
    }
}

/// Dispatch global shortcut event to the appropriate feature handler.
pub fn handle_global_shortcut(app: &AppHandle, triggered: &tauri_plugin_global_shortcut::Shortcut) {
    if is_using_kglobalaccel(app) {
        return;
    }

    let cfg = read_config(app);

    if let Ok(qb_sc) = cfg
        .quick_bar
        .parse::<tauri_plugin_global_shortcut::Shortcut>()
    {
        if triggered == &qb_sc {
            let _ = crate::quick_bar::toggle_quick_bar(app.clone());
            return;
        }
    }

    if let Ok(ss_sc) = cfg
        .screenshot
        .parse::<tauri_plugin_global_shortcut::Shortcut>()
    {
        if triggered == &ss_sc {
            handle_screenshot_action(app);
        }
    }
}

pub fn handle_screenshot_action(app: &AppHandle) {
    // If Quick Bar is currently visible, notify it so it can toggle auto-screen off
    // or trigger region capture in-place.
    if let Some(qb) = app.get_webview_window("quick-bar") {
        if qb.is_visible().unwrap_or(false) {
            let _ = qb.emit("quickbar://shortcut-screen", ());
            return;
        }
    }

    // When the main window is open/visible, capture goes to the main window's composer.
    // Otherwise, it targets the Quick Bar.
    let main_visible = app
        .get_webview_window("main")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);

    let target = if main_visible {
        crate::screenshot::CaptureTarget::Main
    } else {
        crate::screenshot::CaptureTarget::QuickBar
    };

    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = crate::screenshot::begin_region_capture(&app_handle, target).await {
            eprintln!("[pidesk] global region capture failed: {e}");
        }
    });
}

fn register_shortcut(app: &AppHandle, shortcut_str: &str) -> Result<(), String> {
    let gs = app.global_shortcut();
    gs.register(shortcut_str)
        .map_err(|e| format!("failed to register '{shortcut_str}': {e}"))
}

fn unregister_shortcut(app: &AppHandle, shortcut_str: &str) {
    let gs = app.global_shortcut();
    let _ = gs.unregister(shortcut_str);
}

// ── Tauri commands ──────────────────────────────────────────────────────

/// Return the complete shortcut configuration.
#[tauri::command]
pub fn get_shortcuts(app: AppHandle) -> ShortcutConfig {
    read_config(&app)
}

/// Return the platform's default shortcuts (drives the Tweaks "Reset" button).
#[tauri::command]
pub fn get_default_shortcuts() -> ShortcutConfig {
    ShortcutConfig::default()
}

fn validate_shortcut_change(
    cfg: &ShortcutConfig,
    kind: &str,
    new_shortcut: &str,
    already_bound: bool,
) -> Result<Option<String>, String> {
    let (old_val, other_val) = match kind {
        "quick_bar" => (&cfg.quick_bar, &cfg.screenshot),
        "screenshot" => (&cfg.screenshot, &cfg.quick_bar),
        other => return Err(format!("unknown shortcut kind: {other}")),
    };
    if old_val == new_shortcut && already_bound {
        return Ok(None);
    }
    if is_same_shortcut(new_shortcut, other_val, cfg!(target_os = "macos")) {
        return Err(ERR_DUPLICATE.to_string());
    }
    Ok(Some(old_val.clone()))
}

fn apply_plugin_change(app: &AppHandle, old_val: &str, new_shortcut: &str) -> Result<(), String> {
    unregister_shortcut(app, old_val);
    if let Err(e) = register_shortcut(app, new_shortcut) {
        let _ = register_shortcut(app, old_val);
        if is_plugin_conflict_error(&e) {
            return Err(conflict_error(new_shortcut));
        }
        return Err(e);
    }
    Ok(())
}

/// Change a shortcut by kind ("`quick_bar`" or "screenshot").
#[tauri::command]
pub fn set_shortcut(app: AppHandle, kind: String, shortcut: String) -> Result<(), String> {
    let mut cfg = read_config(&app);
    let current = match kind.as_str() {
        "quick_bar" => cfg.quick_bar.as_str(),
        "screenshot" => cfg.screenshot.as_str(),
        other => return Err(format!("unknown shortcut kind: {other}")),
    };
    let already_bound = is_action_bound(&app, &kind, current);
    let Some(old_val) = validate_shortcut_change(&cfg, &kind, &shortcut, already_bound)? else {
        return Ok(());
    };

    let handled_by_kga: Option<Result<(), String>> =
        app.try_state::<ShortcutState>().and_then(|st| {
            let guard = st.0.lock().ok()?;
            match &*guard {
                #[cfg(target_os = "linux")]
                ActiveBackend::KGlobalAccel(client) => {
                    Some(client.set_action_shortcut(&kind, &shortcut, &old_val))
                }
                ActiveBackend::Plugin => None,
            }
        });

    match handled_by_kga {
        Some(res) => res?,
        None => apply_plugin_change(&app, &old_val, &shortcut)?,
    }

    match kind.as_str() {
        "quick_bar" => cfg.quick_bar = shortcut,
        "screenshot" => cfg.screenshot = shortcut,
        _ => {}
    }

    write_config(&app, &cfg)?;
    let _ = app.emit("shortcuts://updated", cfg);
    Ok(())
}

/// Backwards-compatible commands
#[tauri::command]
pub fn get_quick_bar_shortcut(app: AppHandle) -> String {
    read_config(&app).quick_bar
}

#[tauri::command]
pub fn set_quick_bar_shortcut(app: AppHandle, shortcut: String) -> Result<(), String> {
    set_shortcut(app, "quick_bar".to_string(), shortcut)
}

#[tauri::command]
pub fn get_screenshot_shortcut(app: AppHandle) -> String {
    read_config(&app).screenshot
}

#[tauri::command]
pub fn set_screenshot_shortcut(app: AppHandle, shortcut: String) -> Result<(), String> {
    set_shortcut(app, "screenshot".to_string(), shortcut)
}

// ── Tests ───────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_default() {
        let cfg = ShortcutConfig::default();
        assert_eq!(cfg.quick_bar, DEFAULT_QUICK_BAR_SHORTCUT);
        assert_eq!(cfg.screenshot, DEFAULT_SCREENSHOT_SHORTCUT);
    }

    #[test]
    fn default_shortcuts_are_platform_specific_and_parseable() {
        let cfg = get_default_shortcuts();
        let expected = if cfg!(target_os = "linux") {
            "CmdOrCtrl+Alt+Space"
        } else {
            "CmdOrCtrl+Shift+Space"
        };
        assert_eq!(cfg.quick_bar, expected);
        for s in [&cfg.quick_bar, &cfg.screenshot] {
            assert!(s.parse::<tauri_plugin_global_shortcut::Shortcut>().is_ok());
        }
    }

    #[test]
    fn config_legacy_single_shortcut_deserialization() {
        let json = r#"{"shortcut":"Ctrl+Alt+P"}"#;
        let cfg: ShortcutConfig = serde_json::from_str(json).unwrap();
        assert_eq!(cfg.quick_bar, "Ctrl+Alt+P");
        assert_eq!(cfg.screenshot, DEFAULT_SCREENSHOT_SHORTCUT);
    }

    #[test]
    fn config_serde_round_trip() {
        let cfg = ShortcutConfig {
            quick_bar: "Ctrl+Alt+P".to_string(),
            screenshot: "Alt+Shift+S".to_string(),
        };
        let json = serde_json::to_string(&cfg).unwrap();
        let back: ShortcutConfig = serde_json::from_str(&json).unwrap();
        assert_eq!(cfg, back);
    }

    #[test]
    fn validate_change_rejects_duplicate_and_unknown_kind() {
        let cfg = ShortcutConfig {
            quick_bar: "CmdOrCtrl+Alt+Space".to_string(),
            screenshot: "Alt+S".to_string(),
        };
        assert_eq!(
            validate_shortcut_change(&cfg, "quick_bar", "Alt+S", true),
            Err(ERR_DUPLICATE.to_string())
        );
        #[cfg(not(target_os = "macos"))]
        assert_eq!(
            validate_shortcut_change(&cfg, "screenshot", "Ctrl+Alt+Space", true),
            Err(ERR_DUPLICATE.to_string())
        );
        #[cfg(target_os = "macos")]
        assert_eq!(
            validate_shortcut_change(&cfg, "screenshot", "Cmd+Alt+Space", true),
            Err(ERR_DUPLICATE.to_string())
        );
        assert_eq!(
            validate_shortcut_change(&cfg, "quick_bar", "CmdOrCtrl+Alt+Space", true),
            Ok(None)
        );
        // Unbound after a startup conflict: re-trying the same combo must proceed.
        assert_eq!(
            validate_shortcut_change(&cfg, "quick_bar", "CmdOrCtrl+Alt+Space", false),
            Ok(Some("CmdOrCtrl+Alt+Space".to_string()))
        );
        assert_eq!(
            validate_shortcut_change(&cfg, "quick_bar", "Ctrl+Alt+P", true),
            Ok(Some("CmdOrCtrl+Alt+Space".to_string()))
        );
        assert!(validate_shortcut_change(&cfg, "bogus", "Alt+P", true).is_err());
    }

    #[test]
    fn config_serde_default_on_invalid() {
        let bad = "not json at all";
        let cfg: ShortcutConfig = serde_json::from_str(bad).unwrap_or_default();
        assert_eq!(cfg.quick_bar, DEFAULT_QUICK_BAR_SHORTCUT);
        assert_eq!(cfg.screenshot, DEFAULT_SCREENSHOT_SHORTCUT);
    }
}
