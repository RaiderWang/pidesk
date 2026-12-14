/* app/agent-exit.js — what to do with an `agent://exit/{id}` event.

   An exit event is only a hint: the process it describes may already have
   been replaced (restart, Retry) or be respawning after an early death
   (src-tauri/src/agent/startup.rs). The caller therefore re-reads the
   session status and hands it here together with the event's reason.
   Pure logic, no DOM, no Tauri — covered by test/agent-exit.test.mjs. */
(function () {
  /**
   * @param {{ reason?: string, status?: { running?: boolean, starting?: boolean, error?: string|null } }} input
   * @returns {{ action: "ignore"|"wait"|"fail", error: string }}
   *   ignore — a process is running: the event is stale, show nothing
   *   wait   — a respawn is in flight: show "Starting agent…", not an error
   *   fail   — really gone; `error` is the best reason ("" = caller's generic text)
   */
  function judge({ reason, status } = {}) {
    const s = status || {};
    if (s.running) return { action: "ignore", error: "" };
    if (s.starting) return { action: "wait", error: "" };
    const fromEvent = typeof reason === "string" ? reason.trim() : "";
    const cached = typeof s.error === "string" ? s.error.trim() : "";
    return { action: "fail", error: fromEvent || cached };
  }

  window.AgentExit = { judge };
})();
