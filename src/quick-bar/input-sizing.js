/* ═════════════════════════════════════════════════════════════════════
   quick-bar/input-sizing.js — pure helpers for the Quick Bar textarea.

   isComposingEvent(e)        -> boolean (IME composition in flight)
   classifyKey(e)             -> "send" | "newline" | "newSession"
                                 | "escalate" | "none"
   clampInputHeight(sh, max)  -> { height, overflow } | null
   parseMaxHeight(cssValue)   -> whole px (rounded up) | NaN
   hintKeys(isMac)            -> short key labels for the hint bar

   `e` is a React SyntheticKeyboardEvent (or a plain KeyboardEvent): React
   does not expose `isComposing`, so `nativeEvent.isComposing` is checked too.
   ═════════════════════════════════════════════════════════════════════ */

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.QuickBarInput = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  /** True while an IME composition is active (Enter/Esc belong to the IME). */
  function isComposingEvent(e) {
    return Boolean(
      e &&
        (e.isComposing ||
          (e.nativeEvent && e.nativeEvent.isComposing) ||
          e.keyCode === 229 ||
          e.key === "Process"),
    );
  }

  /**
   * Map an Enter keydown to a Quick Bar intent. Modifiers must match exactly,
   * so Ctrl+Shift+Enter / Alt+Shift+Enter do nothing.
   */
  function classifyKey(e) {
    if (!e || isComposingEvent(e) || e.key !== "Enter") return "none";
    const shift = Boolean(e.shiftKey);
    const alt = Boolean(e.altKey);
    const mod = Boolean(e.ctrlKey || e.metaKey);
    if (!shift && !alt && !mod) return "send";
    if (shift && !alt && !mod) return "newline";
    if (alt && !shift && !mod) return "newSession";
    if (mod && !alt && !shift) return "escalate";
    return "none";
  }

  /**
   * Clamp a measured textarea `scrollHeight` to `maxPx`.
   * Returns null when the measurement is unusable (hidden element → 0).
   */
  function clampInputHeight(scrollHeight, maxPx) {
    if (!(scrollHeight > 0)) return null;
    const max = maxPx > 0 ? maxPx : Infinity;
    return {
      height: Math.min(scrollHeight, max),
      overflow: scrollHeight > max,
    };
  }

  /**
   * Parse a computed `max-height` ("177.756px", "none", "") into whole px.
   * Rounded up because `scrollHeight` is an integer: a fractional cap would
   * flag content that exactly fills it as overflowing. NaN means "no cap".
   */
  function parseMaxHeight(value) {
    return Math.ceil(parseFloat(value));
  }

  /** Short key labels for the hint bar. */
  function hintKeys(isMac) {
    return isMac
      ? { send: "↵", newline: "⇧↵", newSession: "⌥↵", escalate: "⌘↵" }
      : { send: "Enter", newline: "Shift+↵", newSession: "Alt+↵", escalate: "Ctrl+↵" };
  }

  return { isComposingEvent, classifyKey, clampInputHeight, parseMaxHeight, hintKeys };
});
