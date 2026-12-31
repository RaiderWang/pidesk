//! Screen capture and region selection for the Quick Bar.
//!
//! Provides full-screen capture with auto-downscaling to manage resolution/payload size,
//! and an interactive region-selection overlay window.

use std::sync::Mutex;
use std::time::Duration;

use base64::Engine;
use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{DynamicImage, ExtendedColorType, RgbaImage};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// Label for the fullscreen selection overlay window.
pub const OVERLAY_LABEL: &str = "screenshot-overlay";
/// Quick Bar window label.
const QUICK_BAR_LABEL: &str = "quick-bar";
/// Main window label.
const MAIN_WINDOW_LABEL: &str = "main";

/// Target window that requested the region capture.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum CaptureTarget {
    #[default]
    QuickBar,
    Main,
}

/// Maximum width for screenshot payloads sent to models.
pub const DEFAULT_MAX_WIDTH: u32 = 1920;
/// Default JPEG quality (balanced for text readability vs size).
pub const DEFAULT_JPEG_QUALITY: u8 = 75;

// ── State ───────────────────────────────────────────────────────────────

#[derive(Default)]
pub struct ScreenshotState {
    /// Full-resolution image held while the region overlay is active.
    pub frozen_image: Mutex<Option<RgbaImage>>,
    /// Base64 data-URL of the current frozen screenshot for the overlay window.
    pub current_background: Mutex<Option<String>>,
    /// Window that should receive the capture result and be restored.
    pub target: Mutex<CaptureTarget>,
    /// Whether the target window was visible prior to capture and should be restored on cancel.
    pub restore_on_cancel: Mutex<bool>,
}

impl ScreenshotState {
    /// Return the current capture target and restore flag, resetting both to
    /// their defaults (`QuickBar`, `false`).
    fn take_target_and_restore(&self) -> (CaptureTarget, bool) {
        let target = std::mem::replace(&mut *self.target.lock().unwrap(), CaptureTarget::QuickBar);
        let restore = std::mem::take(&mut *self.restore_on_cancel.lock().unwrap());
        (target, restore)
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegionResult {
    pub base64: String,
    pub mime_type: String,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BackgroundPayload {
    data_url: String,
}

// ── Pure transformation helpers (tested below) ──────────────────────────

/// Calculate physical crop bounds from logical selection and device pixel ratio.
#[must_use]
// Operands are non-negative (scale > 0) and clamped to image bounds afterwards;
// `as` saturates rather than wraps, so the casts are safe.
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
pub fn compute_crop_rect(
    img_w: u32,
    img_h: u32,
    x: u32,
    y: u32,
    w: u32,
    h: u32,
    scale_factor: f64,
) -> (u32, u32, u32, u32) {
    let scale = if scale_factor <= 0.0 {
        1.0
    } else {
        scale_factor
    };
    let px = (f64::from(x) * scale).round() as u32;
    let py = (f64::from(y) * scale).round() as u32;
    let pw = (f64::from(w) * scale).round() as u32;
    let ph = (f64::from(h) * scale).round() as u32;

    let clamped_x = px.min(img_w);
    let clamped_y = py.min(img_h);
    let clamped_w = pw.min(img_w.saturating_sub(clamped_x));
    let clamped_h = ph.min(img_h.saturating_sub(clamped_y));

    (clamped_x, clamped_y, clamped_w.max(1), clamped_h.max(1))
}

/// Compute new dimensions preserving aspect ratio if wider than `max_w`.
#[must_use]
// Result is bounded by `orig_h * max_w / orig_w` with positive operands.
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
pub fn compute_resize_dims(orig_w: u32, orig_h: u32, max_w: u32) -> (u32, u32) {
    if orig_w == 0 || orig_h == 0 {
        return (1, 1);
    }
    if orig_w > max_w {
        let aspect = f64::from(orig_h) / f64::from(orig_w);
        let new_h = ((f64::from(max_w) * aspect).round() as u32).max(1);
        (max_w, new_h)
    } else {
        (orig_w, orig_h)
    }
}

/// Downscale an RGBA image if wider than `max_w`.
#[must_use]
pub fn resize_if_needed(img: RgbaImage, max_w: u32) -> RgbaImage {
    let (new_w, new_h) = compute_resize_dims(img.width(), img.height(), max_w);
    if new_w != img.width() || new_h != img.height() {
        image::imageops::resize(&img, new_w, new_h, FilterType::Lanczos3)
    } else {
        img
    }
}

/// Encode RGBA image buffer to JPEG base64 string.
pub fn encode_jpeg_base64(img: &RgbaImage, quality: u8) -> Result<String, String> {
    let rgb_img = DynamicImage::ImageRgba8(img.clone()).to_rgb8();
    let mut buf = Vec::new();
    let mut encoder = JpegEncoder::new_with_quality(&mut buf, quality);
    encoder
        .encode(
            rgb_img.as_raw(),
            rgb_img.width(),
            rgb_img.height(),
            ExtendedColorType::Rgb8,
        )
        .map_err(|e| format!("jpeg encode error: {e}"))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(&buf))
}

/// Capture the primary screen using the backend selected at preparation time.
///
/// Dispatches to the UKUI `KWin` D-Bus path or the standard `xcap` path.
pub fn capture_primary_screen(prep: &CapturePrep) -> Result<RgbaImage, String> {
    use crate::screenshot_backend::ScreenshotBackend;

    match prep.backend {
        #[cfg(target_os = "linux")]
        ScreenshotBackend::UkuiKwin => crate::screenshot_kwin::capture_primary(prep.primary_rect),
        #[cfg(not(target_os = "linux"))]
        ScreenshotBackend::UkuiKwin => {
            Err("UKUI KWin backend is only available on Linux".to_string())
        }
        ScreenshotBackend::Xcap => capture_primary_screen_xcap(),
    }
}

/// Standard xcap-based capture (works on X11, non-UKUI Wayland, Windows, macOS).
fn capture_primary_screen_xcap() -> Result<RgbaImage, String> {
    let monitors = xcap::Monitor::all().map_err(|e| format!("failed to list monitors: {e}"))?;
    let primary = monitors
        .into_iter()
        .find(|m| m.is_primary().unwrap_or(false))
        .ok_or_else(|| "no primary monitor found".to_string())?;
    primary
        .capture_image()
        .map_err(|e| format!("screen capture failed: {e}"))
}

/// Pre-computed capture parameters, created before entering `spawn_blocking`.
pub struct CapturePrep {
    backend: crate::screenshot_backend::ScreenshotBackend,
    /// Only used by the `KWin` backend; `None` means single-monitor or
    /// primary unknown → full-screen capture.
    #[cfg(target_os = "linux")]
    primary_rect: Option<crate::screenshot_kwin::MonitorRect>,
}

/// Choose backend and (on Linux) query primary monitor bounds.
///
/// Safe to call from any thread: the Linux path uses
/// `app.run_on_main_thread` to read GDK state on the GTK main thread.
pub fn prepare_capture(app: &AppHandle) -> CapturePrep {
    let backend = crate::screenshot_backend::choose_backend_from_env();
    // Suppress the unused-variable warning on Windows / macOS where `app`
    // is only needed in the Linux cfg block below.
    #[cfg(not(target_os = "linux"))]
    let _ = app;
    CapturePrep {
        #[cfg(target_os = "linux")]
        primary_rect: if backend == crate::screenshot_backend::ScreenshotBackend::UkuiKwin {
            crate::screenshot_kwin::primary_monitor_rect(app)
        } else {
            None
        },
        backend,
    }
}

/// Determine whether the target window should be re-shown when region capture is cancelled.
/// Only restore if the target window was actually visible before capture started.
#[must_use]
pub const fn should_restore_target_on_cancel(target_was_visible: bool) -> bool {
    target_was_visible
}

// ── Tauri Commands ──────────────────────────────────────────────────────

/// Capture full screen, downscaling if wider than [`DEFAULT_MAX_WIDTH`].
/// Temporarily hides Quick Bar during capture.
#[tauri::command]
pub async fn capture_screen(app: AppHandle) -> Result<String, String> {
    let prep = prepare_capture(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let qb_opt = app.get_webview_window(QUICK_BAR_LABEL);
        if let Some(ref qb) = qb_opt {
            let _ = qb.hide();
        }
        std::thread::sleep(Duration::from_millis(150));

        let raw = capture_primary_screen(&prep);

        if let Some(ref qb) = qb_opt {
            let _ = qb.show();
            let _ = qb.set_focus();
        }

        let raw_img = raw?;
        let resized = resize_if_needed(raw_img, DEFAULT_MAX_WIDTH);
        encode_jpeg_base64(&resized, DEFAULT_JPEG_QUALITY)
    })
    .await
    .map_err(|e| format!("capture task panicked: {e}"))?
}

/// Pre-create or retrieve the region-selection overlay window.
///
/// Created initially hidden (`visible: false`) so `WebView2` finishes initializing
/// without popping up during startup.
pub fn get_or_create_overlay(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(w) = app.get_webview_window(OVERLAY_LABEL) {
        Ok(w)
    } else {
        let builder = WebviewWindowBuilder::new(
            app,
            OVERLAY_LABEL,
            WebviewUrl::App("screenshot-overlay.html".into()),
        )
        .title("Screenshot")
        .decorations(false)
        .transparent(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false);

        #[cfg(any(target_os = "windows", target_os = "linux"))]
        let builder = builder.fullscreen(true);

        let win = builder
            .build()
            .map_err(|e| format!("failed to build overlay window: {e}"))?;

        // GTK3 clears the focused child widget on `hide()`; re-focus the child
        // webview on re-show so the first keystroke (e.g. Esc) is not swallowed.
        #[cfg(target_os = "linux")]
        {
            let win_clone = win.clone();
            win.on_window_event(move |event| {
                if matches!(event, tauri::WindowEvent::Focused(true)) {
                    let webview: &tauri::Webview = win_clone.as_ref();
                    let _ = webview.set_focus();
                }
            });
        }

        #[cfg(target_os = "macos")]
        {
            if let Ok(Some(monitor)) = win.primary_monitor() {
                let _ = win.set_position(tauri::Position::Physical(*monitor.position()));
                let _ = win.set_size(tauri::Size::Physical(*monitor.size()));
            }
        }

        Ok(win)
    }
}

/// Pre-warm the overlay window at startup so the first region capture does
/// not suffer from a cold `WebView2` attach or a missed background event.
pub fn warm_up(app: &AppHandle) -> Result<(), String> {
    get_or_create_overlay(app).map(|_| ())
}

/// Begin region capture: hide target/source window, freeze screen, show overlay.
pub async fn begin_region_capture(app: &AppHandle, target: CaptureTarget) -> Result<(), String> {
    let target_was_visible = match target {
        CaptureTarget::Main => app
            .get_webview_window(MAIN_WINDOW_LABEL)
            .and_then(|w| w.is_visible().ok())
            .unwrap_or(false),
        CaptureTarget::QuickBar => app
            .get_webview_window(QUICK_BAR_LABEL)
            .and_then(|w| w.is_visible().ok())
            .unwrap_or(false),
    };
    let restore_on_cancel = should_restore_target_on_cancel(target_was_visible);
    let prep = prepare_capture(app);

    let raw_img_res = tauri::async_runtime::spawn_blocking({
        let app = app.clone();
        move || {
            match target {
                CaptureTarget::Main => {
                    if let Some(main) = app.get_webview_window(MAIN_WINDOW_LABEL) {
                        let _ = main.hide();
                    }
                    if let Some(qb) = app.get_webview_window(QUICK_BAR_LABEL) {
                        let _ = qb.hide();
                    }
                }
                CaptureTarget::QuickBar => {
                    if let Some(qb) = app.get_webview_window(QUICK_BAR_LABEL) {
                        let _ = qb.hide();
                    }
                }
            }
            std::thread::sleep(Duration::from_millis(150));
            capture_primary_screen(&prep)
        }
    })
    .await
    .map_err(|e| format!("capture task panicked: {e}"))?;

    let raw_img = match raw_img_res {
        Ok(img) => img,
        Err(e) => {
            if restore_on_cancel {
                match target {
                    CaptureTarget::Main => {
                        if let Some(main) = app.get_webview_window(MAIN_WINDOW_LABEL) {
                            let _ = main.show();
                            let _ = main.set_focus();
                        }
                    }
                    CaptureTarget::QuickBar => {
                        if let Some(qb) = app.get_webview_window(QUICK_BAR_LABEL) {
                            let _ = qb.show();
                            let _ = qb.set_focus();
                        }
                    }
                }
            }
            return Err(e);
        }
    };

    let base64_str = encode_jpeg_base64(&raw_img, 85)?;
    let data_url = format!("data:image/jpeg;base64,{base64_str}");

    let state = app.state::<ScreenshotState>();
    {
        let mut guard = state.frozen_image.lock().unwrap();
        *guard = Some(raw_img);
    }
    {
        let mut bg_guard = state.current_background.lock().unwrap();
        *bg_guard = Some(data_url.clone());
    }
    {
        let mut target_guard = state.target.lock().unwrap();
        *target_guard = target;
    }
    {
        let mut restore_guard = state.restore_on_cancel.lock().unwrap();
        *restore_guard = restore_on_cancel;
    }

    let win = get_or_create_overlay(app)?;
    #[cfg(any(target_os = "windows", target_os = "linux"))]
    let _ = win.set_fullscreen(true);

    #[cfg(target_os = "macos")]
    {
        if let Ok(Some(monitor)) = win.primary_monitor() {
            let _ = win.set_position(tauri::Position::Physical(*monitor.position()));
            let _ = win.set_size(tauri::Size::Physical(*monitor.size()));
        }
    }
    win.show().map_err(|e| e.to_string())?;
    win.set_focus().map_err(|e| e.to_string())?;
    let _ = win.emit("screenshot://background", BackgroundPayload { data_url });

    Ok(())
}

/// Begin region capture via Tauri command.
/// Accepts optional `target` ("main" or "quick-bar"); defaults to "main" if main is visible.
#[tauri::command]
pub async fn start_region_capture(app: AppHandle, target: Option<String>) -> Result<(), String> {
    let resolved_target = match target.as_deref() {
        Some("main") => CaptureTarget::Main,
        Some("quick-bar" | "quickbar") => CaptureTarget::QuickBar,
        _ => {
            let main_visible = app
                .get_webview_window(MAIN_WINDOW_LABEL)
                .and_then(|w| w.is_visible().ok())
                .unwrap_or(false);
            if main_visible {
                CaptureTarget::Main
            } else {
                CaptureTarget::QuickBar
            }
        }
    };
    begin_region_capture(&app, resolved_target).await
}

/// Get the current screenshot background data URL.
/// Called proactively by the overlay frontend when mounting to ensure it
/// displays the background even if the `screenshot://background` event fired early.
#[tauri::command]
pub fn get_screenshot_background(state: State<'_, ScreenshotState>) -> Option<String> {
    state.current_background.lock().unwrap().clone()
}

/// Complete region capture: crop from frozen buffer, return cropped base64, restore target window.
#[tauri::command]
pub fn finish_region_capture(
    app: AppHandle,
    state: State<'_, ScreenshotState>,
    x: u32,
    y: u32,
    width: u32,
    height: u32,
    scale_factor: f64,
) -> Result<(), String> {
    if let Some(overlay) = app.get_webview_window(OVERLAY_LABEL) {
        let _ = overlay.hide();
    }

    let frozen = state.frozen_image.lock().unwrap().take();
    *state.current_background.lock().unwrap() = None;
    let (target, restore) = state.take_target_and_restore();

    let Some(raw_img) = frozen else {
        if restore {
            match target {
                CaptureTarget::Main => {
                    if let Some(main) = app.get_webview_window(MAIN_WINDOW_LABEL) {
                        let _ = main.show();
                        let _ = main.set_focus();
                    }
                }
                CaptureTarget::QuickBar => {
                    if let Some(qb) = app.get_webview_window(QUICK_BAR_LABEL) {
                        let _ = qb.show();
                        let _ = qb.set_focus();
                    }
                }
            }
        }
        return Err("no frozen screenshot found".to_string());
    };

    let (cx, cy, cw, ch) = compute_crop_rect(
        raw_img.width(),
        raw_img.height(),
        x,
        y,
        width,
        height,
        scale_factor,
    );

    let cropped = image::imageops::crop_imm(&raw_img, cx, cy, cw, ch).to_image();
    let final_img = resize_if_needed(cropped, DEFAULT_MAX_WIDTH);
    let base64_str = encode_jpeg_base64(&final_img, DEFAULT_JPEG_QUALITY)?;

    let result = RegionResult {
        base64: base64_str,
        mime_type: "image/jpeg".to_string(),
        width: final_img.width(),
        height: final_img.height(),
    };

    match target {
        CaptureTarget::Main => {
            if let Some(main) = app.get_webview_window(MAIN_WINDOW_LABEL) {
                let _ = main.show();
                let _ = main.set_focus();
                let _ = main.emit("main://screenshot-result", result);
            }
        }
        CaptureTarget::QuickBar => {
            if let Some(qb) = app.get_webview_window(QUICK_BAR_LABEL) {
                let _ = qb.show();
                let _ = qb.set_focus();
                let _ = qb.emit("quickbar://region-result", result);
            }
        }
    }

    Ok(())
}

/// Cancel region selection and re-show target window only if it was originally visible.
#[tauri::command]
pub fn cancel_region_capture(app: AppHandle, state: State<'_, ScreenshotState>) {
    if let Some(overlay) = app.get_webview_window(OVERLAY_LABEL) {
        let _ = overlay.hide();
    }
    *state.frozen_image.lock().unwrap() = None;
    *state.current_background.lock().unwrap() = None;
    let (target, restore) = state.take_target_and_restore();

    if restore {
        match target {
            CaptureTarget::Main => {
                if let Some(main) = app.get_webview_window(MAIN_WINDOW_LABEL) {
                    let _ = main.show();
                    let _ = main.set_focus();
                }
            }
            CaptureTarget::QuickBar => {
                if let Some(qb) = app.get_webview_window(QUICK_BAR_LABEL) {
                    let _ = qb.show();
                    let _ = qb.set_focus();
                }
            }
        }
    }
}

/// Complete region capture with an annotated image synthesized on the frontend.
///
/// Hides the overlay, restores the target window (Main or `QuickBar`),
/// cleans up frozen buffers, and delivers the payload via events.
#[tauri::command]
pub fn finish_annotated_capture(
    app: AppHandle,
    state: State<'_, ScreenshotState>,
    base64_data: String,
    width: u32,
    height: u32,
) {
    if let Some(overlay) = app.get_webview_window(OVERLAY_LABEL) {
        let _ = overlay.hide();
    }

    *state.frozen_image.lock().unwrap() = None;
    *state.current_background.lock().unwrap() = None;
    let (target, _) = state.take_target_and_restore();

    let raw_base64 = base64_data
        .find(',')
        .map_or(base64_data.as_str(), |idx| &base64_data[idx + 1..])
        .to_string();

    let result = RegionResult {
        base64: raw_base64,
        mime_type: "image/png".to_string(),
        width,
        height,
    };

    match target {
        CaptureTarget::Main => {
            if let Some(main) = app.get_webview_window(MAIN_WINDOW_LABEL) {
                let _ = main.show();
                let _ = main.set_focus();
                let _ = main.emit("main://screenshot-result", result);
            }
        }
        CaptureTarget::QuickBar => {
            if let Some(qb) = app.get_webview_window(QUICK_BAR_LABEL) {
                let _ = qb.show();
                let _ = qb.set_focus();
                let _ = qb.emit("quickbar://region-result", result);
            }
        }
    }
}

/// Save an annotated screenshot to disk via native save dialog.
///
/// Prompts the user with a save-file picker. If chosen, decodes base64 and writes to disk.
/// Returns the saved absolute file path, or `None` if the user cancelled.
#[tauri::command]
pub async fn save_screenshot_to_disk(
    app: AppHandle,
    base64_data: String,
    default_filename: Option<String>,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;

    let default_name = default_filename.unwrap_or_else(|| "screenshot.png".to_string());

    let overlay = app.get_webview_window(OVERLAY_LABEL);
    if let Some(ref win) = overlay {
        let _ = win.set_always_on_top(false);
    }

    let (tx, rx) = std::sync::mpsc::channel();
    let mut builder = app
        .dialog()
        .file()
        .set_title("Save Screenshot")
        .add_filter("PNG Image", &["png"])
        .add_filter("JPEG Image", &["jpg", "jpeg"])
        .set_file_name(&default_name);

    if let Some(ref win) = overlay {
        builder = builder.set_parent(win);
    }

    builder.save_file(move |result| {
        let _ = tx.send(result);
    });

    let picked = tauri::async_runtime::spawn_blocking(move || rx.recv())
        .await
        .map_err(|e| format!("join error: {e}"))?
        .map_err(|e| format!("channel error: {e}"))?;

    if let Some(ref win) = overlay {
        let _ = win.set_always_on_top(true);
        let _ = win.set_focus();
    }

    let Some(picked) = picked else {
        return Ok(None);
    };

    let dest = picked
        .into_path()
        .map_err(|e| format!("invalid path: {e}"))?;

    let raw_base64 = base64_data
        .find(',')
        .map_or(base64_data.as_str(), |idx| &base64_data[idx + 1..]);

    let bytes = base64::engine::general_purpose::STANDARD
        .decode(raw_base64)
        .map_err(|e| format!("invalid base64: {e}"))?;

    std::fs::write(&dest, bytes).map_err(|e| format!("failed to write file: {e}"))?;

    Ok(Some(dest.to_string_lossy().into_owned()))
}

// ── Tests ───────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crop_rect_scaling() {
        let (x, y, w, h) = compute_crop_rect(1920, 1080, 100, 100, 200, 150, 2.0);
        assert_eq!((x, y, w, h), (200, 200, 400, 300));
    }

    #[test]
    fn crop_rect_clamps_to_boundary() {
        let (x, y, w, h) = compute_crop_rect(500, 500, 400, 400, 300, 300, 1.0);
        assert_eq!(x, 400);
        assert_eq!(y, 400);
        assert_eq!(w, 100);
        assert_eq!(h, 100);
    }

    #[test]
    fn resize_dims_preserves_aspect() {
        let (w, h) = compute_resize_dims(3840, 2160, 1920);
        assert_eq!(w, 1920);
        assert_eq!(h, 1080);
    }

    #[test]
    fn resize_dims_no_op_when_smaller() {
        let (w, h) = compute_resize_dims(1280, 720, 1920);
        assert_eq!(w, 1280);
        assert_eq!(h, 720);
    }

    #[test]
    fn encode_jpeg_round_trip() {
        let img = RgbaImage::new(10, 10);
        let res = encode_jpeg_base64(&img, 75);
        assert!(res.is_ok());
        let b64 = res.unwrap();
        assert_ne!(b64, "");
    }

    #[test]
    fn screenshot_state_mutation() {
        let state = ScreenshotState::default();
        assert!(state.frozen_image.lock().unwrap().is_none());
        assert!(state.current_background.lock().unwrap().is_none());
        assert_eq!(*state.target.lock().unwrap(), CaptureTarget::QuickBar);
        assert!(!*state.restore_on_cancel.lock().unwrap());

        *state.current_background.lock().unwrap() = Some("data:image/jpeg;base64,abc".to_string());
        *state.target.lock().unwrap() = CaptureTarget::Main;
        *state.restore_on_cancel.lock().unwrap() = true;
        assert_eq!(
            state.current_background.lock().unwrap().as_deref(),
            Some("data:image/jpeg;base64,abc")
        );
        assert_eq!(*state.target.lock().unwrap(), CaptureTarget::Main);
        assert!(*state.restore_on_cancel.lock().unwrap());

        *state.current_background.lock().unwrap() = None;
        assert!(state.current_background.lock().unwrap().is_none());
    }

    #[test]
    fn restore_on_cancel_decision() {
        assert!(!should_restore_target_on_cancel(false));
        assert!(should_restore_target_on_cancel(true));
    }
}
