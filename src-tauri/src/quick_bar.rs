//! Quick Bar — a lightweight floating input panel invoked by a global
//! hotkey. The window is lazily created on first toggle and reused
//! across subsequent show/hide cycles.

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

/// Quick Bar window label — must match the capability file.
const LABEL: &str = "quick-bar";

/// Logical width of the visible Quick Bar card (excluding the gutter).
const DEFAULT_WIDTH: f64 = 680.0;
/// Transparent margin on every side of the card, in logical pixels. The card
/// shadow is drawn by CSS inside this margin because the native window shadow
/// renders a grey rectangular edge on transparent macOS windows.
/// Must match the `body` padding in `quick-bar.html`.
const GUTTER: f64 = 24.0;
/// Total gutter along one axis (both sides).
const GUTTER_PAD: f64 = GUTTER * 2.0;
/// Minimum logical card height (input row only).
const MIN_HEIGHT: f64 = 56.0;
/// Card height in its idle state (input row + hint bar).
const IDLE_HEIGHT: f64 = 88.0;
/// Maximum logical card height (multi-line input + result area + hint bar).
/// Must match the `max-height` of `.qb-root` in `quick-bar/quick-bar.css`;
/// the CSS cap shrinks the scrollable result area so nothing is clipped.
const MAX_HEIGHT: f64 = 620.0;
/// Vertical offset from top of screen (fraction of monitor height).
const TOP_FRACTION: f64 = 0.22;

// ── Pure helpers (tested below) ─────────────────────────────────────────

/// Compute the top-left `(x, y)` for centering the Quick Bar horizontally
/// and placing it at `TOP_FRACTION` of the monitor height.
///
/// `monitor_w` / `monitor_h` are the available monitor dimensions in
/// logical pixels; `bar_w` / `bar_h` are the Quick Bar's own dimensions.
#[must_use]
pub fn compute_position(monitor_w: f64, monitor_h: f64, bar_w: f64, bar_h: f64) -> (f64, f64) {
    let x = ((monitor_w - bar_w) / 2.0).max(0.0);
    let y = monitor_h.mul_add(TOP_FRACTION, -(bar_h / 2.0)).max(0.0);
    (x.round(), y.round())
}

/// Clamp a requested height to [`MIN_HEIGHT`, `MAX_HEIGHT`].
#[must_use]
pub const fn clamp_height(h: f64) -> f64 {
    h.clamp(MIN_HEIGHT, MAX_HEIGHT)
}

/// Full window size `(width, height)` for a card of `content_h` logical
/// pixels: the height is clamped, then the gutter is added on every side.
#[must_use]
pub const fn window_size(content_h: f64) -> (f64, f64) {
    (
        DEFAULT_WIDTH + GUTTER_PAD,
        clamp_height(content_h) + GUTTER_PAD,
    )
}

/// Whether losing focus should auto-hide the Quick Bar. A busy bar (reply
/// streaming / thinking) stays open so the user can work elsewhere meanwhile.
#[must_use]
pub const fn should_hide_on_blur(busy: bool) -> bool {
    !busy
}

/// Whether a finished turn should pull the Quick Bar back to the foreground:
/// only a visible window that lost focus while busy. A finished turn is idle,
/// so the next outside click (or `Esc`) must be able to close it again — an
/// unfocused window would never see another blur.
#[must_use]
pub const fn should_refocus_on_idle(visible: bool, focused: bool) -> bool {
    visible && !focused
}

// ── Busy state ──────────────────────────────────────────────────────────

/// Whether the Quick Bar is mid-turn, as reported by its webview via
/// [`set_quick_bar_busy`]. Read on focus loss to decide about auto-hide.
#[derive(Default)]
pub struct QuickBarState {
    busy: AtomicBool,
}

/// Update the busy flag; a missing state (never managed) is ignored.
fn store_busy(app: &AppHandle, busy: bool) {
    if let Some(state) = app.try_state::<QuickBarState>() {
        state.busy.store(busy, Ordering::Relaxed);
    }
}

/// Read the busy flag; a missing state counts as idle.
fn load_busy(app: &AppHandle) -> bool {
    app.try_state::<QuickBarState>()
        .is_some_and(|state| state.busy.load(Ordering::Relaxed))
}

/// Hide the window and clear the busy flag, so a later `show()` that does not
/// go through [`toggle_quick_bar`] (e.g. region-capture restore) starts idle.
fn hide_and_reset(app: &AppHandle, win: &tauri::WebviewWindow) -> Result<(), String> {
    store_busy(app, false);
    win.hide().map_err(|e| e.to_string())
}

// ── Window management ───────────────────────────────────────────────────

/// Get the existing Quick Bar window, or lazily create one.
fn get_or_create(app: &AppHandle) -> Result<tauri::WebviewWindow, String> {
    if let Some(win) = app.get_webview_window(LABEL) {
        return Ok(win);
    }

    let (width, height) = window_size(IDLE_HEIGHT);
    let win = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("quick-bar.html".into()))
        .title("Quick Bar")
        .inner_size(width, height)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false)
        // Native shadow is off: CSS draws it inside the transparent gutter.
        .shadow(false)
        .focused(true)
        .build()
        .map_err(|e| format!("failed to create quick-bar window: {e}"))?;

    // Auto-hide when the window loses focus, unless a turn is in flight.
    let win_clone = win.clone();
    let app_handle = app.clone();
    win.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Focused(false))
            && should_hide_on_blur(load_busy(&app_handle))
        {
            let _ = hide_and_reset(&app_handle, &win_clone);
        }
        // GTK3 clears the focused child widget on `hide()`.
        // `WebviewWindow::set_focus()` only focuses the `GtkWindow` (and `tao`
        // skips it while `show()` is still queued), so without re-grabbing
        // focus on the child webview the first keystroke after re-show is
        // consumed by GTK instead of reaching the page.
        #[cfg(target_os = "linux")]
        if matches!(event, tauri::WindowEvent::Focused(true)) {
            let webview: &tauri::Webview = win_clone.as_ref();
            let _ = webview.set_focus();
        }
    });

    Ok(win)
}

/// Reposition the window to the primary monitor's center-top area.
///
/// Main thread only: `primary_monitor()` converts the monitor handle on the
/// *calling* thread, and on Linux that reads `_NET_WORKAREA` through GDK.
/// Doing so off the main thread corrupts GTK's X connection and aborts the
/// process with a `Gdk-ERROR`.
fn reposition(win: &tauri::WebviewWindow) -> Result<(), String> {
    let monitor = win
        .primary_monitor()
        .map_err(|e| format!("monitor query failed: {e}"))?
        .ok_or_else(|| "no primary monitor".to_string())?;

    let scale = monitor.scale_factor();
    let mon_w = f64::from(monitor.size().width) / scale;
    let mon_h = f64::from(monitor.size().height) / scale;

    let size = win.outer_size().map_err(|e| e.to_string())?;
    let bar_w = f64::from(size.width) / scale;
    let bar_h = f64::from(size.height) / scale;

    let (x, y) = compute_position(mon_w, mon_h, bar_w, bar_h);
    win.set_position(tauri::LogicalPosition::new(x, y))
        .map_err(|e| e.to_string())
}

// ── Tauri commands ──────────────────────────────────────────────────────

/// Pre-create the Quick Bar window (hidden) during app startup.
///
/// `WebView2` initialisation is asynchronous. When the window was instead
/// built lazily on the very first [`toggle_quick_bar`] call, that same
/// call's `show()`/`set_focus()` could race the `WebView2` controller still
/// attaching to the freshly-created HWND — the window would silently
/// fail to come to the foreground, so the first hotkey/tray click after
/// launch appeared to do nothing. The second click always worked because
/// by then the webview had finished attaching. Building the window here
/// gives it the rest of the startup sequence to finish warming up before
/// the user can possibly trigger the first toggle.
pub fn warm_up(app: &AppHandle) -> Result<(), String> {
    get_or_create(app).map(|_| ())
}

/// Toggle the Quick Bar: show (with reposition) if hidden, hide if visible.
/// Emits `quickbar://show` to the Quick Bar webview so the frontend can
/// reset its state (clear input, result, mode) on each fresh invocation.
///
/// Callable from any thread: the global-shortcut and tray-timer callbacks run
/// on their own threads, so the work is dispatched to the main thread (see
/// [`reposition`]). Failures there are logged rather than returned.
#[tauri::command]
pub fn toggle_quick_bar(app: AppHandle) -> Result<(), String> {
    let handle = app.clone();
    app.run_on_main_thread(move || {
        if let Err(e) = toggle_on_main_thread(&handle) {
            eprintln!("[pidesk] quick-bar toggle failed: {e}");
        }
    })
    .map_err(|e| e.to_string())
}

fn toggle_on_main_thread(app: &AppHandle) -> Result<(), String> {
    let win = get_or_create(app)?;
    let visible = win.is_visible().unwrap_or(false);
    if visible {
        hide_and_reset(app, &win)
    } else {
        store_busy(app, false);
        // Reset to minimum height each time it appears. Sizing/reposition
        // are cosmetic best-effort steps — if either fails (e.g. a
        // transient monitor/size query right after creation) we still
        // must reach `show()`/`set_focus()` below, or the window stays
        // hidden with no visible feedback at all. See `warm_up` for the
        // startup-time fix to the underlying race.
        let (width, height) = window_size(IDLE_HEIGHT);
        if let Err(e) = win.set_size(tauri::LogicalSize::new(width, height)) {
            eprintln!("[pidesk] quick-bar resize failed: {e}");
        }
        if let Err(e) = reposition(&win) {
            eprintln!("[pidesk] quick-bar reposition failed: {e}");
        }
        // Notify the frontend to reset state before showing.
        let _ = win.emit("quickbar://show", ());
        win.show().map_err(|e| e.to_string())?;
        win.set_focus().map_err(|e| e.to_string())
    }
}

/// Hide the Quick Bar. No-op if already hidden or not yet created.
#[tauri::command]
pub fn hide_quick_bar(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(LABEL) {
        hide_and_reset(&app, &win)?;
    }
    Ok(())
}

/// Called when a turn finishes: if the bar stayed open but unfocused while it
/// was busy, bring it back to the foreground so it behaves like an idle bar
/// (outside click and `Esc` close it). No-op if hidden or already focused.
#[tauri::command]
pub fn refocus_quick_bar(app: AppHandle) -> Result<(), String> {
    let Some(win) = app.get_webview_window(LABEL) else {
        return Ok(());
    };
    let visible = win.is_visible().unwrap_or(false);
    let focused = win.is_focused().unwrap_or(false);
    if should_refocus_on_idle(visible, focused) {
        win.set_focus().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Report whether the Quick Bar is mid-turn (streaming / thinking). While
/// busy, losing focus does not auto-hide the window.
#[tauri::command]
pub fn set_quick_bar_busy(state: State<'_, QuickBarState>, busy: bool) {
    state.busy.store(busy, Ordering::Relaxed);
}

/// Resize the Quick Bar's height (e.g. when the result area expands).
/// `height` is the card's content height (without the gutter), clamped to
/// [`MIN_HEIGHT`, `MAX_HEIGHT`].
///
/// Must stay a synchronous command: those run on the main thread, which
/// [`reposition`] requires. Making it `async` brings the Linux crash back.
#[tauri::command]
pub fn set_quick_bar_height(app: AppHandle, height: f64) -> Result<(), String> {
    let win = app
        .get_webview_window(LABEL)
        .ok_or_else(|| "quick-bar not open".to_string())?;
    let (width, height) = window_size(height);
    win.set_size(tauri::LogicalSize::new(width, height))
        .map_err(|e| e.to_string())?;
    reposition(&win)
}

// ── Tests ───────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blur_hides_only_when_idle() {
        assert!(should_hide_on_blur(false));
        assert!(!should_hide_on_blur(true));
    }

    #[test]
    fn refocus_only_when_visible_and_unfocused() {
        assert!(should_refocus_on_idle(true, false));
        assert!(!should_refocus_on_idle(true, true));
        assert!(!should_refocus_on_idle(false, false));
        assert!(!should_refocus_on_idle(false, true));
    }

    #[test]
    fn busy_flag_defaults_to_idle() {
        let state = QuickBarState::default();
        assert!(!state.busy.load(Ordering::Relaxed));
    }

    #[test]
    fn position_centers_horizontally() {
        let (x, _) = compute_position(1920.0, 1080.0, 680.0, 56.0);
        // (1920 - 680) / 2 = 620
        assert!((x - 620.0).abs() < 1.0);
    }

    #[test]
    fn position_top_fraction() {
        let (_, y) = compute_position(1920.0, 1080.0, 680.0, 56.0);
        // 1080 * 0.22 - 56/2 = 237.6 - 28 = 209.6 → round = 210
        assert!((y - 210.0).abs() < 1.0);
    }

    #[test]
    fn position_clamps_to_zero() {
        // Tiny monitor where the bar is wider/taller than the screen.
        let (x, y) = compute_position(100.0, 50.0, 680.0, 56.0);
        assert_eq!(x, 0.0);
        assert_eq!(y, 0.0);
    }

    #[test]
    fn clamp_within_range() {
        assert!((clamp_height(200.0) - 200.0).abs() < f64::EPSILON);
    }

    #[test]
    fn clamp_below_min() {
        assert!((clamp_height(10.0) - MIN_HEIGHT).abs() < f64::EPSILON);
    }

    #[test]
    fn clamp_above_max() {
        assert!((clamp_height(9999.0) - MAX_HEIGHT).abs() < f64::EPSILON);
    }

    #[test]
    fn window_size_adds_gutter_on_both_axes() {
        let (w, h) = window_size(200.0);
        assert!((w - (DEFAULT_WIDTH + GUTTER_PAD)).abs() < f64::EPSILON);
        assert!((h - (200.0 + GUTTER_PAD)).abs() < f64::EPSILON);
    }

    #[test]
    fn window_size_clamps_content_before_adding_gutter() {
        let (_, low) = window_size(1.0);
        let (_, high) = window_size(9999.0);
        assert!((low - (MIN_HEIGHT + GUTTER_PAD)).abs() < f64::EPSILON);
        assert!((high - (MAX_HEIGHT + GUTTER_PAD)).abs() < f64::EPSILON);
    }
}
