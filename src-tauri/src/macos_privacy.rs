//! Shortcuts into the macOS "Privacy & Security" settings.
//!
//! The Local Network switch gates connections to LAN model services (e.g.
//! `http://192.168.x.x/v1`); when it is off the omp child stalls and fails with
//! a generic connection error, so the chat error card offers a way to the pane.

/// Deep link to Privacy & Security → Local Network. A fixed constant: the
/// command takes no input, so the frontend cannot point it elsewhere.
#[cfg(any(target_os = "macos", test))]
const LOCAL_NETWORK_SETTINGS_URL: &str =
    "x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork";

/// Open System Settings on the Local Network pane.
#[cfg(target_os = "macos")]
#[tauri::command]
pub fn open_local_network_settings() -> Result<(), String> {
    let mut child = std::process::Command::new("/usr/bin/open")
        .arg(LOCAL_NETWORK_SETTINGS_URL)
        .spawn()
        .map_err(|e| format!("Failed to open System Settings: {e}"))?;
    // `open` exits right away; reap it off-thread so no zombie is left behind.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

/// No-op outside macOS: the Local Network permission does not exist there.
/// Kept as a command so the frontend can call it unconditionally.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
#[allow(clippy::unnecessary_wraps, clippy::missing_const_for_fn)]
pub fn open_local_network_settings() -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_url_targets_local_network_pane() {
        assert!(LOCAL_NETWORK_SETTINGS_URL.starts_with("x-apple.systempreferences:"));
        assert!(LOCAL_NETWORK_SETTINGS_URL.ends_with("Privacy_LocalNetwork"));
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn is_noop_off_macos() {
        assert_eq!(open_local_network_settings(), Ok(()));
    }
}
