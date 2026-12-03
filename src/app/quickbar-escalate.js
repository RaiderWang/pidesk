/* app/quickbar-escalate.js — decides which tab "open in PiDesk" should jump to.

   The Quick Bar sends `quickbar://escalate { fromTurn }`; `quickbar-host.js`
   remembers the session id its last prompt went to; a non-empty `text` is the
   unsent draft handed to the main composer (see `draftOf`). Pure logic — covered by
   test/quickbar-escalate.test.mjs. */
(function () {
  "use strict";

  /**
   * Session id to activate, or null when the main window should just be shown
   * as-is.
   *
   * - `fromTurn`: the Quick Bar was showing a turn (not a freshly opened bar).
   * - `sessionId`: tab the Quick Bar's latest prompt was sent to (null while a
   *   new-session tab is still opening, or after a failed open).
   * - `activeId`: tab currently active in the main window.
   * - `openIds`: ids of the tabs that still exist.
   */
  function resolveTarget({ fromTurn, sessionId, activeId, openIds } = {}) {
    if (!fromTurn || !sessionId) return null;
    if (sessionId === activeId) return null;
    if (!Array.isArray(openIds) || !openIds.includes(sessionId)) return null;
    return sessionId;
  }

  /**
   * Unsent Quick Bar text to carry into the main composer, or null when there
   * is none (missing, non-string, or only whitespace).
   */
  function draftOf(payload) {
    const text = payload && payload.text;
    if (typeof text !== "string") return null;
    const trimmed = text.trim();
    return trimmed === "" ? null : trimmed;
  }

  const QuickBarEscalate = { resolveTarget, draftOf };
  if (typeof window !== "undefined") window.QuickBarEscalate = QuickBarEscalate;
  if (typeof module !== "undefined" && module.exports) module.exports = QuickBarEscalate;
})();
