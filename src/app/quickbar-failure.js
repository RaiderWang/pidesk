/* app/quickbar-failure.js — detects a Quick Bar turn that failed before it
   ever started streaming (omp not running, `prompt_result` error, ...).

   `quickbar-host.js` only ends a relay once it has seen `isStreaming` go
   true then false. A turn that fails earlier never does, so the Quick Bar
   would wait for a `quickbar://done` that never comes. Pure logic — covered
   by test/quickbar-failure.test.mjs. */
(function () {
  "use strict";

  /** `error` of the newest non-notice assistant message, or null. */
  function lastAssistantError(messages) {
    if (!Array.isArray(messages)) return null;
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m && m.kind === "assistant" && !m.notice) return m.error ?? null;
    }
    return null;
  }

  /**
   * True when a non-streaming snapshot shows the turn failed.
   * `baselineError` is `lastAssistantError` of the first snapshot after
   * subscribing: an older failed reply must not count as this turn's failure
   * (omp's `prompt_result` error is attached to the newest assistant bubble
   * by identity, so a fresh error object means a fresh failure).
   */
  function failedBeforeStream(snap, baselineError) {
    if (!snap || snap.isStreaming) return false;
    if (snap.agentError) return true;
    const err = lastAssistantError(snap.messages);
    return err !== null && err !== baselineError;
  }

  const QuickBarFailure = { lastAssistantError, failedBeforeStream };
  if (typeof window !== "undefined") window.QuickBarFailure = QuickBarFailure;
  if (typeof module !== "undefined" && module.exports) module.exports = QuickBarFailure;
})();
