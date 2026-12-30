//! Screenshot backend selection logic.
//!
//! Pure functions that decide which capture backend to use based on
//! environment variables. Kept cross-platform so that the selection
//! logic and its unit tests compile and run on all CI targets.

/// Which screenshot capture implementation to use.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScreenshotBackend {
    /// Standard `xcap` path — works on X11 and non-UKUI Wayland desktops.
    Xcap,
    /// UKUI + Wayland: use `org.ukui.kwin.Screenshot` over D-Bus.
    UkuiKwin,
}

/// Detect whether the session is running under Wayland.
///
/// Mirrors the logic in `xcap`'s internal `wayland_detect()` so we
/// never accidentally fall through to `xcap`'s Wayland code path
/// (which panics on UKUI due to unsupported `zxdg_output_manager_v1`
/// version).
#[must_use]
#[allow(clippy::missing_const_for_fn)] // eq_ignore_ascii_case is not const on stable
pub fn is_wayland(session_type: &str, wayland_display: &str) -> bool {
    session_type.eq_ignore_ascii_case("wayland") || !wayland_display.trim().is_empty()
}

/// Detect whether the desktop environment is UKUI.
#[must_use]
pub fn is_ukui(current_desktop: &str) -> bool {
    current_desktop
        .split(':')
        .any(|seg| seg.trim().eq_ignore_ascii_case("ukui"))
}

/// Choose the screenshot backend based on the current environment.
///
/// On UKUI + Wayland the `xcap` crate's Wayland path triggers a panic
/// in `libwayshot-xcap` (`zxdg_output_manager_v1` version mismatch),
/// so we route to the `KWin` D-Bus interface instead.
///
/// All other environments use `xcap` (X11, GNOME Wayland, etc.).
#[must_use]
pub fn choose_backend(
    session_type: &str,
    wayland_display: &str,
    current_desktop: &str,
) -> ScreenshotBackend {
    if is_wayland(session_type, wayland_display) && is_ukui(current_desktop) {
        ScreenshotBackend::UkuiKwin
    } else {
        ScreenshotBackend::Xcap
    }
}

/// Read environment variables and choose the backend for the current process.
#[must_use]
pub fn choose_backend_from_env() -> ScreenshotBackend {
    let session_type = std::env::var("XDG_SESSION_TYPE").unwrap_or_default();
    let wayland_display = std::env::var("WAYLAND_DISPLAY").unwrap_or_default();
    let current_desktop = std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_default();
    choose_backend(&session_type, &wayland_display, &current_desktop)
}

// ── Tests ───────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn x11_session_uses_xcap() {
        assert_eq!(choose_backend("x11", "", "UKUI"), ScreenshotBackend::Xcap,);
    }

    #[test]
    fn wayland_ukui_uses_kwin() {
        assert_eq!(
            choose_backend("wayland", "wayland-0", "UKUI"),
            ScreenshotBackend::UkuiKwin,
        );
    }

    #[test]
    fn wayland_ukui_session_type_only() {
        assert_eq!(
            choose_backend("wayland", "", "UKUI"),
            ScreenshotBackend::UkuiKwin,
        );
    }

    #[test]
    fn wayland_ukui_display_only() {
        assert_eq!(
            choose_backend("", "wayland-0", "ukui"),
            ScreenshotBackend::UkuiKwin,
        );
    }

    #[test]
    fn wayland_gnome_uses_xcap() {
        assert_eq!(
            choose_backend("wayland", "wayland-0", "GNOME"),
            ScreenshotBackend::Xcap,
        );
    }

    #[test]
    fn wayland_kde_uses_xcap() {
        assert_eq!(
            choose_backend("wayland", "wayland-0", "KDE"),
            ScreenshotBackend::Xcap,
        );
    }

    #[test]
    fn empty_env_uses_xcap() {
        assert_eq!(choose_backend("", "", ""), ScreenshotBackend::Xcap);
    }

    #[test]
    fn colon_separated_desktop_with_ukui() {
        assert_eq!(
            choose_backend("wayland", "wayland-0", "UKUI:KDE"),
            ScreenshotBackend::UkuiKwin,
        );
    }

    #[test]
    fn case_insensitive_wayland() {
        assert_eq!(
            choose_backend("Wayland", "", "ukui"),
            ScreenshotBackend::UkuiKwin,
        );
    }

    #[test]
    fn is_wayland_checks() {
        assert!(is_wayland("wayland", ""));
        assert!(is_wayland("", "wayland-0"));
        assert!(is_wayland("WAYLAND", "wayland-0"));
        assert!(!is_wayland("x11", ""));
        assert!(!is_wayland("", ""));
    }

    #[test]
    fn is_ukui_checks() {
        assert!(is_ukui("UKUI"));
        assert!(is_ukui("ukui"));
        assert!(is_ukui("UKUI:KDE"));
        assert!(is_ukui("KDE:UKUI"));
        assert!(!is_ukui("GNOME"));
        assert!(!is_ukui(""));
    }
}
