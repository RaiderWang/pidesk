//! `KWin` D-Bus screenshot capture for UKUI Wayland.
//!
//! Calls `org.ukui.kwin.Screenshot` on the session bus to capture the
//! screen. This avoids `xcap`'s Wayland path which panics on UKUI due
//! to an unsupported `zxdg_output_manager_v1` version in `libwayshot`.

#![cfg(target_os = "linux")]

use image::RgbaImage;
use std::path::PathBuf;

/// RAII guard that deletes a temporary file on drop.
struct TempFileGuard(PathBuf);

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// Read a PNG/BMP/JPEG file from disk into an `RgbaImage`.
///
/// Uses `with_guessed_format()` so we don't rely on the extension being
/// correct (`KWin` always writes PNG, but defensive coding costs nothing).
fn read_image_file(path: &std::path::Path) -> Result<RgbaImage, String> {
    let reader = image::ImageReader::open(path)
        .map_err(|e| format!("failed to open screenshot file: {e}"))?
        .with_guessed_format()
        .map_err(|e| format!("failed to guess image format: {e}"))?;
    let img = reader
        .decode()
        .map_err(|e| format!("failed to decode screenshot image: {e}"))?;
    Ok(img.into_rgba8())
}

/// Call a `KWin` screenshot D-Bus method and return the resulting image.
///
/// `KWin` writes a temporary PNG and returns its path. We read the image
/// and clean up the file via [`TempFileGuard`].
fn call_kwin_screenshot<B: serde::Serialize + zbus::zvariant::DynamicType>(
    method: &str,
    body: &B,
) -> Result<RgbaImage, String> {
    let conn = zbus::blocking::Connection::session()
        .map_err(|e| format!("D-Bus session connection failed: {e}"))?;

    let reply = conn
        .call_method(
            Some("org.ukui.KWin"),
            "/Screenshot",
            Some("org.ukui.kwin.Screenshot"),
            method,
            body,
        )
        .map_err(|e| format!("KWin {method} call failed: {e}"))?;

    let filepath: String = reply
        .body()
        .deserialize::<String>()
        .map_err(|e| format!("failed to parse KWin reply: {e}"))?;

    if filepath.trim().is_empty() {
        return Err(format!("KWin {method} returned an empty file path"));
    }

    let guard = TempFileGuard(PathBuf::from(filepath));
    read_image_file(&guard.0)
}

/// Capture the full screen via `screenshotFullscreen`.
fn capture_fullscreen() -> Result<RgbaImage, String> {
    call_kwin_screenshot("screenshotFullscreen", &(false,))
}

/// Capture a rectangular area via `screenshotArea`.
///
/// Coordinates are in compositor logical pixels (physical at 100 % scale).
/// **Note**: at non-100 % `HiDPI` scale the relationship between Tauri's
/// physical pixel coordinates and `KWin`'s logical geometry has not been
/// verified on real hardware. The single-monitor `capture_fullscreen` path
/// avoids this entirely.
fn capture_area(x: i32, y: i32, width: i32, height: i32) -> Result<RgbaImage, String> {
    call_kwin_screenshot("screenshotArea", &(x, y, width, height, false))
}

/// Physical-pixel monitor bounds, safe to send across threads.
#[derive(Debug, Clone, Copy)]
pub struct MonitorRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

/// Query the primary monitor's physical-pixel bounds.
///
/// Safe to call from any thread.  Internally dispatches the GDK query to
/// the GTK main thread via `run_on_main_thread` to avoid UB from reading
/// GDK state off the main thread.
///
/// Returns `None` for single-monitor setups or when the primary monitor
/// cannot be determined (Wayland has no first-class primary concept).
pub fn primary_monitor_rect(app: &tauri::AppHandle) -> Option<MonitorRect> {
    let (tx, rx) = std::sync::mpsc::sync_channel::<Option<MonitorRect>>(1);
    let app2 = app.clone();
    // If run_on_main_thread fails (e.g. app is shutting down) the sender is
    // dropped, rx.recv() returns Err, and we fall back to None → fullscreen.
    app.run_on_main_thread(move || {
        let _ = tx.send(query_primary_rect_on_main(&app2));
    })
    .ok()?;
    rx.recv().ok()?
}

/// Inner helper that runs on the GTK main thread.
fn query_primary_rect_on_main(app: &tauri::AppHandle) -> Option<MonitorRect> {
    let monitors = app.available_monitors().ok()?;
    if monitors.len() <= 1 {
        return None;
    }
    let primary = app.primary_monitor().ok()??;
    let pos = primary.position();
    let size = primary.size();
    #[allow(clippy::cast_possible_wrap)]
    Some(MonitorRect {
        x: pos.x,
        y: pos.y,
        width: size.width as i32,
        height: size.height as i32,
    })
}

/// Capture the primary screen via `KWin` D-Bus.
///
/// `primary_rect` should come from [`primary_monitor_rect`] called on the
/// main thread before entering `spawn_blocking`. When `None` (single
/// monitor or primary unknown) the entire screen is captured.
pub fn capture_primary(primary_rect: Option<MonitorRect>) -> Result<RgbaImage, String> {
    primary_rect.map_or_else(capture_fullscreen, |r| {
        capture_area(r.x, r.y, r.width, r.height)
    })
}

// ── Tests ───────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn temp_file_guard_cleans_up() {
        let dir = std::env::temp_dir().join("pidesk_test_guard");
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join("test_guard.tmp");
        std::fs::write(&path, b"hello").unwrap();
        assert!(path.exists());
        {
            let _guard = TempFileGuard(path.clone());
        }
        assert!(!path.exists());
        let _ = std::fs::remove_dir(&dir);
    }

    #[test]
    fn read_image_file_valid_png() {
        let dir = std::env::temp_dir().join("pidesk_test_read_img");
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join("test.png");

        // Create a minimal 2x2 RGBA PNG.
        let img = RgbaImage::from_pixel(2, 2, image::Rgba([255, 0, 0, 255]));
        img.save(&path).unwrap();

        let result = read_image_file(&path);
        assert!(result.is_ok());
        let decoded = result.unwrap();
        assert_eq!(decoded.width(), 2);
        assert_eq!(decoded.height(), 2);

        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_dir(&dir);
    }

    #[test]
    fn read_image_file_missing_path() {
        let result = read_image_file(std::path::Path::new("/tmp/pidesk_nonexistent_12345.png"));
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("failed to open"));
    }

    #[test]
    fn read_image_file_corrupt_data() {
        let dir = std::env::temp_dir().join("pidesk_test_corrupt");
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join("corrupt.png");
        std::fs::write(&path, b"not a real image").unwrap();

        let result = read_image_file(&path);
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("failed to decode"));

        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_dir(&dir);
    }
}
