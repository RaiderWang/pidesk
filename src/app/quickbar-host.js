// app/quickbar-host.js — Main-window relay for the Quick Bar overlay.
// Listens for Tauri events from the quick-bar webview and proxies them
// into OMP_BRIDGE. Streams a throttled snapshot back so the Quick Bar
// can show a live result without loading live.js itself.
//
// Events consumed (from quick-bar → main):
//   quickbar://submit            { text, newSession? } — send prompt
//   quickbar://abort             {}               — abort streaming
//   quickbar://escalate          { text }         — show main window
//   quickbar://appearance-request {}              — request current tweaks
//
// Events emitted (main → quick-bar):
//   quickbar://delta   { html, markdown, cwd } — rendered + raw result so far;
//                                          cwd resolves relative file links
//   quickbar://done    null                — streaming finished
//   quickbar://appearance { theme, accent, density, fontSize, monoChat }
//                                          — pushed on tweakchange + request

(function () {
  "use strict";
  if (!window.__TAURI__) return;

  const { listen, emitTo } = window.__TAURI__.event;
  const BRIDGE = () => window.OMP_BRIDGE;

  // ── Minimal snapshot projection ────────────────────────────────────────

  // Render assistant markdown to HTML using the same `marked` (+
  // highlight.js) pipeline the main chat view uses — wired in
  // index.html's inline setup script, which loads before this file (see
  // CLAUDE.md "Frontend load order"). This runs in the *main* window
  // (quickbar-host.js is never loaded by quick-bar.html), so the Quick
  // Bar overlay itself stays markdown-free and just receives ready-made
  // HTML over `quickbar://delta`.
  // Reads the global `window.marked` singleton rather than taking it as
  // a parameter — this repo has no JS test runner (see CLAUDE.md), so
  // this is exercised via manual QA of the Quick Bar overlay rather than
  // an isolated unit test. The escaping fallback below is the piece that
  // previously shipped as the only behaviour; it's kept so a missing/
  // broken `marked` never breaks the overlay, only degrades it.
  function renderMarkdown(text) {
    if (!text) return "";
    if (window.marked) {
      try {
        return window.marked.parse(text);
      } catch (_) {
        // fall through to the plain-text rendering below
      }
    }
    return text
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\n/g, "<br>");
  }

  // Extract the last assistant turn from the messages array.
  // Returns { html, markdown } where `markdown` is the raw text blocks joined
  // with "\n\n" and `html` is the same text rendered through renderMarkdown.
  // `baselineLen` is the message count captured right before this turn's
  // reply could appear — indices before it belong to *older* turns (either
  // earlier history in the active session, or a previous Quick Bar prompt)
  // and must never be projected, even transiently. Without this guard,
  // `turn_start` flips isStreaming=true a beat before the new assistant
  // message is appended, so a naive "last assistant message" scan would
  // briefly surface the *previous* reply.
  // This is the pure function tested via eval proof below.
  function projectLastAssistant(messages, baselineLen = 0) {
    const empty = { html: "", markdown: "" };
    if (!messages || messages.length === 0) return empty;
    for (let i = messages.length - 1; i >= baselineLen; i--) {
      const m = messages[i];
      if (m.kind !== "assistant" || m.notice) continue;
      if (!m.blocks || m.blocks.length === 0) return empty;
      const markdown = m.blocks
        .filter(b => b.type === "text")
        .map(b => b.text ?? "")
        .join("\n\n");
      return { html: renderMarkdown(markdown), markdown };
    }
    return empty;
  }

  // ── Throttled relay ────────────────────────────────────────────────────

  let _unsub = null;        // OMP_BRIDGE.onUpdate unsubscriber
  let _sawStreaming = false; // Must see isStreaming=true before auto-unsubscribe
  let _baselineLen = null;  // Message count before this turn's reply can exist
  let _baselineError = null; // Newest assistant error before this turn (see quickbar-failure.js)
  let _submitSeq = 0;       // Bumped per submit; stale async continuations bail out
  let _throttleTimer = null;
  let _lastEmitMs = 0;
  let _pendingSnap = null;  // Always holds the most recent snapshot
  const THROTTLE_MS = 60;   // ~16 fps

  // Stop relaying without telling the Quick Bar anything. Used when a newer
  // submit / an abort supersedes the relay: a late `done` from the old one
  // would otherwise flip the *new* turn back to idle.
  function _detach() {
    if (_unsub) {
      _unsub();
      _unsub = null;
    }
    clearTimeout(_throttleTimer);
    _throttleTimer = null;
    _pendingSnap = null;
    _sawStreaming = false;
    _baselineLen = null;
    _baselineError = null;
  }

  // End the current turn: tell the Quick Bar it is over and stop listening.
  // Safe to call with no active relay (e.g. a failed start).
  function _finish() {
    emitTo("quick-bar", "quickbar://done", null).catch(() => {});
    window.__TAURI__.core.invoke("set_tray_activity", { activity: "idle" }).catch(() => {});
    _detach();
  }

  function _emitSnap(snap) {
    _lastEmitMs = Date.now();

    if (snap.isStreaming) _sawStreaming = true;

    // Don't emit deltas until streaming has actually started — avoids
    // flashing stale content from the session's existing history.
    if (!_sawStreaming) return;

    // `cwd` lets the Quick Bar resolve relative file links against the
    // session the reply came from ("" = standalone → default workspace).
    const payload = {
      ...projectLastAssistant(snap.messages, _baselineLen ?? 0),
      cwd: BRIDGE()?.getCwd?.() || "",
    };
    emitTo("quick-bar", "quickbar://delta", payload);

    const activity = snap.isStreaming ? "streaming" : "idle";
    window.__TAURI__.core.invoke("set_tray_activity", { activity }).catch(() => {});

    // Only auto-unsubscribe after we've seen at least one streaming
    // snapshot — prevents premature teardown when _initFetch fires
    // notify() before the turn actually starts.
    if (!snap.isStreaming && _sawStreaming && _unsub) _finish();
  }

  function _relay(snap) {
    if (_baselineLen === null) {
      // First snapshot seen after subscribing: fixes the boundary between
      // "old" messages and this turn's reply, before any new assistant
      // message has been appended.
      _baselineLen = snap.messages?.length ?? 0;
      _baselineError = window.QuickBarFailure.lastAssistantError(snap.messages);
    } else if (!_sawStreaming && window.QuickBarFailure.failedBeforeStream(snap, _baselineError)) {
      // The turn failed before it ever streamed: no `done` would follow.
      _finish();
      return;
    }
    // Throttling can drop a short streaming window; remember it here so the
    // final snapshot still ends the relay.
    if (snap.isStreaming) _sawStreaming = true;
    _pendingSnap = snap;
    const now = Date.now();
    if (now - _lastEmitMs < THROTTLE_MS) {
      if (!_throttleTimer) {
        _throttleTimer = setTimeout(() => {
          _throttleTimer = null;
          if (_pendingSnap) _emitSnap(_pendingSnap);
        }, THROTTLE_MS - (now - _lastEmitMs));
      }
      return;
    }
    _emitSnap(snap);
  }

  function _startRelay() {
    if (_unsub) return; // already relaying
    _sawStreaming = false;
    _baselineLen = null; // re-captured from the next snapshot
    const bridge = BRIDGE();
    if (!bridge) {
      _finish();
      return;
    }
    _unsub = bridge.onUpdate(_relay);
  }

  // ── Event handlers ─────────────────────────────────────────────────────

  listen("quickbar://submit", (ev) => {
    const { text, newSession, images } = ev.payload ?? {};
    if (!text && (!images || images.length === 0)) return;
    const bridge = BRIDGE();
    if (!bridge) {
      _finish();
      return;
    }
    const imgs = images ?? [];
    // Async continuations below act only while this is still the latest
    // submit; a newer one owns the relay and the Quick Bar's busy state.
    const seq = ++_submitSeq;
    const isCurrent = () => seq === _submitSeq;
    // A relay left over from a turn the user walked away from must not end
    // this one (switching tabs below notifies it with isStreaming=false).
    _detach();

    // `bridge.send` resolves false when the prompt never reached omp (omp
    // not running, no session). No reply will come, so end the turn rather
    // than wait for a `done` that never arrives — this also covers an
    // `agentError` that already existed before the submit, which no later
    // snapshot would announce. If the relay already ended the turn itself
    // (`_unsub` cleared by `_finish`), don't announce `done` twice.
    const sendPrompt = () => {
      Promise.resolve(bridge.send(text, imgs))
        .then((ok) => { if (ok === false && isCurrent() && _unsub) _finish(); })
        .catch(() => { if (isCurrent()) _finish(); });
      _startRelay();
    };

    if (newSession) {
      // Create a fresh tab, then send the prompt there. If another submit
      // arrived while the tab was opening, this prompt is superseded: sending
      // it now would land in whichever tab happens to be active.
      bridge.openSession(null).then(() => {
        if (isCurrent()) sendPrompt();
        else console.warn("[quickbar] superseded new-session prompt dropped");
      }).catch(() => { if (isCurrent()) _finish(); });
    } else {
      // Inject into the current active session.
      sendPrompt();
    }
  });

  listen("quickbar://abort", () => {
    // Aborted before the reply ever began: nothing more to relay, and a
    // lingering subscription would surface stale frames later.
    if (!_sawStreaming) _detach();
    BRIDGE()?.abort();
  });

  listen("quickbar://escalate", (ev) => {
    // Show main window. If text is non-empty, the user can continue there.
    const win = window.__TAURI__.window.getCurrentWindow();
    win.unminimize().catch(() => {});
    win.show().catch(() => {});
    win.setFocus().catch(() => {});
  });

  // ── Appearance sync ──────────────────────────────────────────────────────
  // Pushes theme/density/accent/fontSize/monoChat to the Quick Bar so it
  // matches the main window even though it runs in a separate webview.

  function _appearancePayload() {
    const t = window.loadTweaksFromStorage?.();
    if (!t) return null;
    return {
      theme:    t.theme,
      accent:   t.accent,
      density:  t.density,
      fontSize: t.fontSize,
      monoChat: t.monoChat,
    };
  }

  // Respond to the Quick Bar requesting current tweaks (fires on QB first
  // load while hidden, so quickbar-host.js has its listener set up in time).
  listen("quickbar://appearance-request", () => {
    const payload = _appearancePayload();
    if (payload) emitTo("quick-bar", "quickbar://appearance", payload).catch(() => {});
  });

  // Propagate tweak changes to the Quick Bar in real time.
  // Deferred by one setTimeout so React has flushed _save to localStorage
  // before we read (tweakchange fires while the setState updater may still
  // be pending in the React scheduler).
  window.addEventListener("tweakchange", () => {
    setTimeout(() => {
      const payload = _appearancePayload();
      if (payload) emitTo("quick-bar", "quickbar://appearance", payload).catch(() => {});
    }, 0);
  });

  window.QuickBarHost = { projectLastAssistant, renderMarkdown };
})();
