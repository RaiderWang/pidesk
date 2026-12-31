//! Pure conversion from canonical shortcut strings to Qt 5 key sequence codes.
//!
//! Canonical strings match `ShortcutUtil.parseKeyCombo` in
//! `src/design/tweaks/shortcut-util.js` (e.g. `"CmdOrCtrl+Alt+Space"`,
//! `"Alt+S"`, `"Ctrl+Shift+F1"`). Kept cross-platform so unit tests run on
//! every CI OS.

/// Qt modifier bitflags (`Qt::KeyboardModifier`).
pub const QT_SHIFT: i32 = 0x0200_0000;
pub const QT_CTRL: i32 = 0x0400_0000;
pub const QT_ALT: i32 = 0x0800_0000;
pub const QT_META: i32 = 0x1000_0000;

/// Base offset for Qt function keys (`Qt::Key_F1`).
const QT_KEY_F1: i32 = 0x0100_0030;

/// Parse a canonical shortcut string into a Qt 5 key sequence integer for Linux
/// (`CmdOrCtrl` maps to `Qt::CTRL`).
///
/// # Errors
///
/// Returns an error if the shortcut is empty, has no main key, contains empty
/// tokens, or uses an unrecognized modifier or key name.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn to_qt_key(shortcut: &str) -> Result<i32, String> {
    to_qt_key_for_platform(shortcut, false)
}

/// Parse a canonical shortcut string with explicit `CmdOrCtrl` semantics.
///
/// Pass `cmd_is_meta = true` for macOS (`CmdOrCtrl` → `Qt::META`) and `false`
/// for Linux/Windows (`CmdOrCtrl` → `Qt::CTRL`), matching
/// `global_hotkey::hotkey::CMD_OR_CTRL`.
///
/// # Errors
///
/// Returns an error if the shortcut is empty, has no main key, contains empty
/// tokens, or uses an unrecognized modifier or key name.
pub fn to_qt_key_for_platform(shortcut: &str, cmd_is_meta: bool) -> Result<i32, String> {
    let trimmed = shortcut.trim();
    if trimmed.is_empty() {
        return Err("empty shortcut".to_string());
    }

    let mut mods = 0i32;
    let mut main_key: Option<i32> = None;

    for raw in trimmed.split('+') {
        let token = raw.trim();
        if token.is_empty() {
            return Err(format!("empty token in shortcut '{shortcut}'"));
        }

        if let Some(bit) = modifier_bit(token, cmd_is_meta) {
            if main_key.is_some() {
                return Err(format!(
                    "modifier '{token}' must appear before main key in '{shortcut}'"
                ));
            }
            mods |= bit;
            continue;
        }

        if main_key.is_some() {
            return Err(format!("multiple main keys in shortcut '{shortcut}'"));
        }
        main_key = Some(key_code(token)?);
    }

    let key = main_key.ok_or_else(|| format!("missing main key in shortcut '{shortcut}'"))?;
    Ok(mods | key)
}

fn modifier_bit(token: &str, cmd_is_meta: bool) -> Option<i32> {
    match token.to_ascii_lowercase().as_str() {
        "cmdorctrl" | "commandorcontrol" | "commandorctrl" | "cmdorcontrol" => {
            Some(if cmd_is_meta { QT_META } else { QT_CTRL })
        }
        "ctrl" | "control" => Some(QT_CTRL),
        "alt" | "option" => Some(QT_ALT),
        "shift" => Some(QT_SHIFT),
        "meta" | "super" | "cmd" | "command" => Some(QT_META),
        _ => None,
    }
}

fn key_code(token: &str) -> Result<i32, String> {
    let lower = token.to_ascii_lowercase();
    let code = match lower.as_str() {
        "space" => 0x20,
        "esc" | "escape" => 0x0100_0000,
        "tab" => 0x0100_0001,
        "backtab" => 0x0100_0002,
        "backspace" => 0x0100_0003,
        "enter" | "return" => 0x0100_0004,
        "insert" | "ins" => 0x0100_0006,
        "delete" | "del" => 0x0100_0007,
        "pause" => 0x0100_0008,
        "print" | "printscreen" => 0x0100_0009,
        "home" => 0x0100_0010,
        "end" => 0x0100_0011,
        "left" | "arrowleft" => 0x0100_0012,
        "up" | "arrowup" => 0x0100_0013,
        "right" | "arrowright" => 0x0100_0014,
        "down" | "arrowdown" => 0x0100_0015,
        "pageup" | "pgup" => 0x0100_0016,
        "pagedown" | "pgdn" => 0x0100_0017,
        "capslock" => 0x0100_0024,
        "numlock" => 0x0100_0025,
        "scrolllock" => 0x0100_0026,
        "minus" => i32::from(b'-'),
        "equal" | "equals" => i32::from(b'='),
        "plus" => i32::from(b'+'),
        "bracketleft" => i32::from(b'['),
        "bracketright" => i32::from(b']'),
        "backslash" => i32::from(b'\\'),
        "semicolon" => i32::from(b';'),
        "quote" | "apostrophe" => i32::from(b'\''),
        "comma" => i32::from(b','),
        "period" => i32::from(b'.'),
        "slash" => i32::from(b'/'),
        "backquote" | "grave" => i32::from(b'`'),
        _ => parse_function_or_ascii(&lower, token)?,
    };
    Ok(code)
}

fn parse_function_or_ascii(lower: &str, original: &str) -> Result<i32, String> {
    if let Some(rest) = lower.strip_prefix('f') {
        if let Ok(num) = rest.parse::<i32>() {
            if (1..=24).contains(&num) {
                return Ok(QT_KEY_F1 + (num - 1));
            }
        }
    }

    let bytes = original.as_bytes();
    if bytes.len() == 1 {
        let ch = bytes[0];
        if ch.is_ascii_graphic() {
            return Ok(i32::from(ch.to_ascii_uppercase()));
        }
    }

    Err(format!("unsupported key '{original}'"))
}

// ── Tests ───────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_default_shortcuts() {
        assert_eq!(
            to_qt_key("CmdOrCtrl+Alt+Space").unwrap(),
            QT_CTRL | QT_ALT | 0x20
        );
        assert_eq!(
            to_qt_key("CmdOrCtrl+Shift+Space").unwrap(),
            QT_CTRL | QT_SHIFT | 0x20
        );
        assert_eq!(to_qt_key("Alt+S").unwrap(), QT_ALT | i32::from(b'S'));
    }

    #[test]
    fn modifier_aliases_and_case_insensitivity() {
        assert_eq!(
            to_qt_key("ctrl+alt+space").unwrap(),
            to_qt_key("CmdOrCtrl+Alt+Space").unwrap()
        );
        assert_eq!(
            to_qt_key("Control+Option+a").unwrap(),
            QT_CTRL | QT_ALT | i32::from(b'A')
        );
        assert_eq!(to_qt_key("Meta+C").unwrap(), QT_META | i32::from(b'C'));
        assert_eq!(
            to_qt_key("Super+Shift+z").unwrap(),
            QT_META | QT_SHIFT | i32::from(b'Z')
        );
    }

    #[test]
    fn converts_special_and_navigation_keys() {
        assert_eq!(to_qt_key("Ctrl+Esc").unwrap(), QT_CTRL | 0x0100_0000);
        assert_eq!(to_qt_key("Ctrl+Escape").unwrap(), QT_CTRL | 0x0100_0000);
        assert_eq!(to_qt_key("Alt+Up").unwrap(), QT_ALT | 0x0100_0013);
        assert_eq!(to_qt_key("Alt+Down").unwrap(), QT_ALT | 0x0100_0015);
        assert_eq!(to_qt_key("Alt+Left").unwrap(), QT_ALT | 0x0100_0012);
        assert_eq!(to_qt_key("Alt+Right").unwrap(), QT_ALT | 0x0100_0014);
        assert_eq!(to_qt_key("Ctrl+Return").unwrap(), QT_CTRL | 0x0100_0004);
        assert_eq!(to_qt_key("Ctrl+Enter").unwrap(), QT_CTRL | 0x0100_0004);
        assert_eq!(
            to_qt_key("Shift+PrintScreen").unwrap(),
            QT_SHIFT | 0x0100_0009
        );
        assert_eq!(to_qt_key("Ctrl+PageUp").unwrap(), QT_CTRL | 0x0100_0016);
        assert_eq!(to_qt_key("Ctrl+PageDown").unwrap(), QT_CTRL | 0x0100_0017);
    }

    #[test]
    fn converts_function_keys_digits_and_punctuation() {
        assert_eq!(to_qt_key("F1").unwrap(), QT_KEY_F1);
        assert_eq!(
            to_qt_key("Ctrl+Alt+Shift+F11").unwrap(),
            QT_CTRL | QT_ALT | QT_SHIFT | (QT_KEY_F1 + 10)
        );
        assert_eq!(to_qt_key("Ctrl+1").unwrap(), QT_CTRL | i32::from(b'1'));
        assert_eq!(to_qt_key("Ctrl+/").unwrap(), QT_CTRL | i32::from(b'/'));
        assert_eq!(to_qt_key("Ctrl+[").unwrap(), QT_CTRL | i32::from(b'['));
        assert_eq!(to_qt_key("Ctrl+-").unwrap(), QT_CTRL | i32::from(b'-'));
        assert_eq!(to_qt_key("Ctrl+`").unwrap(), QT_CTRL | i32::from(b'`'));
        assert_eq!(to_qt_key("Ctrl+Plus").unwrap(), QT_CTRL | i32::from(b'+'));
    }

    #[test]
    fn cmd_or_ctrl_respects_platform_semantics() {
        assert_eq!(
            to_qt_key_for_platform("CmdOrCtrl+S", true).unwrap(),
            QT_META | i32::from(b'S')
        );
        assert_eq!(
            to_qt_key_for_platform("CmdOrCtrl+S", false).unwrap(),
            QT_CTRL | i32::from(b'S')
        );
        assert_ne!(
            to_qt_key_for_platform("CmdOrCtrl+S", true).unwrap(),
            to_qt_key_for_platform("Ctrl+S", true).unwrap()
        );
    }

    #[test]
    fn rejects_invalid_shortcuts() {
        assert!(to_qt_key("").is_err());
        assert!(to_qt_key("   ").is_err());
        assert!(to_qt_key("Ctrl+Alt").is_err());
        assert!(to_qt_key("Ctrl+").is_err());
        assert!(to_qt_key("Ctrl++A").is_err());
        assert!(to_qt_key("Ctrl+A+B").is_err());
        assert!(to_qt_key("A+Ctrl").is_err());
        assert!(to_qt_key("Ctrl+F25").is_err());
        assert!(to_qt_key("Ctrl+UnknownKey").is_err());
        assert!(to_qt_key("Ctrl+中").is_err());
    }
}
