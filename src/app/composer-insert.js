/* ═════════════════════════════════════════════════════════════════════
   composer-insert.js — Programmatically append text to the composer
   The composer <textarea> is React-controlled. Assigning `el.value`
   directly updates React's internal value tracker, so the following
   `input` event looks like "no change" and `onChange` never fires. We
   therefore call the prototype's native value setter first.
   ═════════════════════════════════════════════════════════════════════ */

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.ComposerInsert = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const COMPOSER_SELECTOR = ".composer-input textarea";

  /** Set `value` through the prototype setter so React's tracker sees the change. */
  function setNativeValue(el, value) {
    const proto = Object.getPrototypeOf(el);
    const desc = proto ? Object.getOwnPropertyDescriptor(proto, "value") : null;
    if (desc && typeof desc.set === "function") desc.set.call(el, value);
    else el.value = value;
  }

  function joinText(current, text) {
    return current ? `${current}\n\n${text}` : text;
  }

  /** Append `text` to a textarea element and notify React. Returns true on success. */
  function appendToElement(el, text) {
    if (!el || !text) return false;
    setNativeValue(el, joinText(el.value, text));
    el.dispatchEvent(new Event("input", { bubbles: true }));
    if (typeof el.focus === "function") el.focus();
    return true;
  }

  /** Append `text` to the main composer. Returns false when it is not mounted. */
  function appendToComposer(text) {
    if (typeof document === "undefined") return false;
    return appendToElement(document.querySelector(COMPOSER_SELECTOR), text);
  }

  /**
   * Grow `el` to fit its content (capped at `maxPx`). An unlaid-out element
   * (hidden / minimized window → `scrollHeight` 0) is left untouched, so a
   * multi-line value never collapses to a single line. Returns true when the
   * height was written.
   */
  function fitHeight(el, maxPx = 320) {
    if (!el || !el.style) return false;
    const previous = el.style.height;
    el.style.height = "auto";
    const sh = el.scrollHeight;
    if (!(sh > 0)) {
      el.style.height = previous;
      return false;
    }
    el.style.height = `${Math.min(sh, maxPx)}px`;
    return true;
  }

  const EDITABLE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

  /**
   * Whether a programmatic insert may move keyboard focus to the composer.
   * Not when a stacked modal is open, or focus sits inside a dialog or in an
   * editable control other than the composer (e.g. the command palette input).
   */
  function canTakeFocus({ modalCount = 0, active = null, composer = null } = {}) {
    if (modalCount > 0) return false;
    if (!active || active === composer) return true;
    if (typeof active.closest === "function" && active.closest('[role="dialog"]')) return false;
    if (EDITABLE_TAGS.has(active.tagName) || active.isContentEditable) return false;
    return true;
  }

  return { setNativeValue, joinText, appendToElement, appendToComposer, fitHeight, canTakeFocus };
});
