/* quick-bar.jsx — React component for the Quick Bar overlay.
   This runs in its own webview; it does NOT load live.js.
   Communication with the main window goes through Tauri events:
     quickbar://submit  → main window (text, newSession, images)
     quickbar://abort   → main window
     quickbar://delta   ← main window { html, markdown, thought, tool, cwd } streaming snapshot;
                          `thought` = one-line tail of the model's thinking,
                          `tool` = { label, target } of the newest running tool (or null);
                          both shown until reply text starts, tool first
     quickbar://done    ← main window (stream finished)
*/

const { useState, useRef, useEffect, useCallback } = React;

const EMPTY_RESULT = { html: "", markdown: "", thought: "", tool: null };

// Same platform test as design/tweaks/shortcut-util.js; computed once.
const QB_HINT_KEYS = window.QuickBarInput.hintKeys(
  /Mac|iPod|iPhone|iPad/i.test(navigator.platform || ""),
);

function QuickBarApp() {
  const [text, setText] = useState("");
  const [result, setResult] = useState(EMPTY_RESULT);
  const [streaming, setStreaming] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [copied, setCopied] = useState(false);
  const [screenMode, setScreenMode] = useState("off"); // "off" | "auto" | "region"
  const [screenThumb, setScreenThumb] = useState(null); // { base64, mimeType, width, height, dataUrl }
  const [capturing, setCapturing] = useState(false);
  const [screenshotShortcut, setScreenshotShortcut] = useState(() => {
    const t = window.loadTweaksFromStorage?.();
    return t?.screenshotShortcut || "Alt+S";
  });
  const inputRef = useRef(null);
  const resultRef = useRef(null);
  // Mirrors `submitted` synchronously so late relay events from a turn the
  // user already dismissed (hotkey hide / escalate) can be ignored.
  const submittedRef = useRef(false);

  const triggerRegionCapture = useCallback(() => {
    if (window.__TAURI__) {
      window.__TAURI__.core.invoke("start_region_capture", { target: "quick-bar" }).catch((err) => {
        console.error("[quickbar] region capture failed:", err);
      });
    }
  }, []);

  // Reset state when the Quick Bar is freshly shown via toggle_quick_bar.
  useEffect(() => {
    if (!window.__TAURI__) return;
    let unsub;
    window.__TAURI__.event.listen("quickbar://show", () => {
      setText("");
      setResult(EMPTY_RESULT);
      submittedRef.current = false;
      setStreaming(false);
      setSubmitted(false);
      setCopied(false);
      setScreenMode("off");
      setScreenThumb(null);
      setCapturing(false);
      setTimeout(() => inputRef.current?.focus(), 50);
      // Rust reset the window to idle height; re-measure once React has
      // re-rendered the reset state so the card is never clipped.
      requestAnimationFrame(() => window.reportQuickBarHeight?.());

      const t = window.loadTweaksFromStorage?.();
      if (t) {
        if (window.applyAppearance) window.applyAppearance(t);
        if (t.screenshotShortcut) setScreenshotShortcut(t.screenshotShortcut);
      }
    }).then(u => { unsub = u; });
    setTimeout(() => inputRef.current?.focus(), 50);
    return () => unsub?.();
  }, []);

  // Listen for streaming deltas, done signal, and shortcut events.
  useEffect(() => {
    if (!window.__TAURI__) return;
    const { listen } = window.__TAURI__.event;
    const unsubs = [];

    listen("quickbar://delta", (ev) => {
      // Late frame from a turn dismissed before this card was re-shown.
      if (!submittedRef.current) return;
      setResult(ev.payload ?? EMPTY_RESULT);
      window.LinkHandler?.setCwd(ev.payload?.cwd);
      setStreaming(true);
    }).then(u => unsubs.push(u));

    listen("quickbar://done", () => {
      if (!submittedRef.current) return;
      setStreaming(false);
      // Idle first, so the refocus below can never meet a stale busy flag.
      window.reportQuickBarBusy(false);
      // Finished = idle. If the bar stayed open but unfocused while busy,
      // take focus back so an outside click / Esc can close it again.
      window.__TAURI__.core.invoke("refocus_quick_bar").catch(() => {});
      setTimeout(() => inputRef.current?.focus(), 50);
    }).then(u => unsubs.push(u));

    // Listen for manual region screenshot result
    listen("quickbar://region-result", (ev) => {
      const payload = ev.payload;
      if (!payload?.base64) return;
      const mime = payload.mimeType || "image/jpeg";
      setScreenThumb({
        base64: payload.base64,
        mimeType: mime,
        dataUrl: `data:${mime};base64,${payload.base64}`,
        width: payload.width,
        height: payload.height,
      });
      setScreenMode("region");
      setTimeout(() => inputRef.current?.focus(), 50);
    }).then(u => unsubs.push(u));

    // Listen for shortcut update pushed by Tauri backend
    listen("shortcuts://updated", (ev) => {
      if (ev.payload?.screenshot) {
        setScreenshotShortcut(ev.payload.screenshot);
      }
    }).then(u => unsubs.push(u));

    // Listen for global screenshot hotkey pressed when Quick Bar is visible
    listen("quickbar://shortcut-screen", () => {
      setScreenMode(prev => {
        if (prev === "auto") {
          setScreenThumb(null);
          return "off";
        }
        triggerRegionCapture();
        return prev;
      });
    }).then(u => unsubs.push(u));

    // Initial query for persisted shortcuts
    window.__TAURI__.core.invoke("get_shortcuts").then((sc) => {
      if (sc?.screenshot) setScreenshotShortcut(sc.screenshot);
    }).catch(() => {});

    return () => unsubs.forEach(u => u());
  }, [triggerRegionCapture]);

  const handleSubmit = useCallback(async (opts) => {
    const trimmed = text.trim();
    const hasThumb = screenMode === "region" && screenThumb;
    const isAuto = screenMode === "auto";

    if (!trimmed && !hasThumb && !isAuto) return;
    if (!window.__TAURI__ || capturing) return;

    // Busy before any await so an immediate click outside keeps the bar open.
    submittedRef.current = true;
    window.reportQuickBarBusy(true);
    setSubmitted(true);
    setResult(EMPTY_RESULT);
    setCopied(false);
    setStreaming(true);
    setText("");

    let images = [];
    if (isAuto) {
      setCapturing(true);
      try {
        const b64 = await window.__TAURI__.core.invoke("capture_screen");
        if (b64) {
          images.push({ type: "image", data: b64, mimeType: "image/jpeg" });
        }
      } catch (err) {
        console.error("[quickbar] auto capture failed:", err);
      } finally {
        setCapturing(false);
      }
    } else if (hasThumb) {
      images.push({
        type: "image",
        data: screenThumb.base64,
        mimeType: screenThumb.mimeType || "image/jpeg",
      });
      setScreenThumb(null);
      setScreenMode("off");
    }

    // Auto-capture failed and there is no text: nothing to send, and the
    // host would never answer with `done`.
    if (!trimmed && images.length === 0) {
      submittedRef.current = false;
      setStreaming(false);
      setSubmitted(false);
      window.reportQuickBarBusy(false);
      return;
    }

    window.__TAURI__.event.emitTo("main", "quickbar://submit", {
      text: trimmed,
      newSession: opts?.newSession ?? false,
      images,
    });
  }, [text, screenMode, screenThumb, capturing]);

  const handleAbort = useCallback(() => {
    if (window.__TAURI__) {
      window.__TAURI__.event.emitTo("main", "quickbar://abort", {});
    }
    setStreaming(false);
    window.reportQuickBarBusy(false);
  }, []);

  const handleCopy = useCallback(() => {
    if (!result.markdown) return;
    navigator.clipboard?.writeText(result.markdown).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }).catch(() => {});
  }, [result.markdown]);

  const handleToggleScreen = useCallback(() => {
    if (screenMode === "auto") {
      setScreenMode("off");
      setScreenThumb(null);
    } else if (screenMode === "region") {
      setScreenThumb(null);
      setScreenMode("auto");
    } else {
      setScreenMode("auto");
    }
  }, [screenMode]);

  // Show the main window (jumping to this turn's tab) and hide the bar.
  // Shared by the Ctrl/Cmd+Enter shortcut and the "open in PiDesk" button.
  const handleEscalate = useCallback(() => {
    if (!window.__TAURI__) return;
    // Read before the reset below: tells the host whether this bar was
    // showing a turn (jump to its tab) or was freshly opened (just show).
    const fromTurn = submittedRef.current;
    // The turn keeps running in the main window; drop this card's
    // view of it so a later re-show starts idle.
    submittedRef.current = false;
    setStreaming(false);
    setSubmitted(false);
    window.__TAURI__.event.emitTo("main", "quickbar://escalate", {
      text: text.trim(),
      fromTurn,
    }).catch(() => {});
    // Any unsent text moved to the main composer: don't keep a second copy here.
    if (text) setText("");
    window.__TAURI__.core.invoke("hide_quick_bar").catch(() => {});
  }, [text]);

  const handleKeyDown = useCallback((e) => {
    // Enter / Esc belong to the IME while a composition is active.
    if (window.QuickBarInput.isComposingEvent(e)) return;

    if (e.key === "Escape") {
      e.preventDefault();
      if (streaming) {
        handleAbort();
      } else {
        window.__TAURI__?.core.invoke("hide_quick_bar").catch(() => {});
      }
      return;
    }

    // Configured screenshot shortcut (e.g. Alt+S)
    const isScreenshotMatch = window.ShortcutUtil
      ? window.ShortcutUtil.matchesShortcut(e, screenshotShortcut)
      : (e.altKey && (e.key === "s" || e.key === "S" || e.code === "KeyS"));

    if (isScreenshotMatch) {
      e.preventDefault();
      if (screenMode === "auto") {
        setScreenMode("off");
        setScreenThumb(null);
      } else {
        triggerRegionCapture();
      }
      return;
    }

    switch (window.QuickBarInput.classifyKey(e)) {
      // Ctrl/Cmd+Enter → escalate to full PiDesk (show main, hide bar)
      case "escalate":
        e.preventDefault();
        handleEscalate();
        return;
      // Alt+Enter → send to a new session
      case "newSession":
        e.preventDefault();
        handleSubmit({ newSession: true });
        return;
      // Enter → send to current session
      case "send":
        e.preventDefault();
        handleSubmit();
        return;
      // Shift+Enter (newline) and everything else: native textarea behaviour.
      default:
    }
  }, [streaming, screenMode, screenshotShortcut, handleSubmit, handleAbort, handleEscalate, triggerRegionCapture]);

  // Fallback Escape handler when focus sits outside the textarea (e.g. buttons,
  // result pane, or document.body), and restore textarea focus on window focus.
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.defaultPrevented || window.QuickBarInput.isComposingEvent(e)) return;
      if (e.key !== "Escape") return;
      e.preventDefault();
      if (streaming) {
        handleAbort();
      } else {
        window.__TAURI__?.core.invoke("hide_quick_bar").catch(() => {});
      }
    };
    const onFocus = () => {
      if (document.activeElement === document.body || !document.activeElement) {
        inputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("focus", onFocus);
    };
  }, [streaming, handleAbort]);

  window.useAutoHeight();
  window.useBusyReport(streaming || capturing);
  window.useAutoGrow(inputRef, text);
  const onResultScroll = window.useStickToBottom(resultRef, [result.html, streaming], result.html);

  // No reply text yet: a running tool wins (any thinking text is stale while
  // it executes), then the model thinking out loud, then the static
  // "thinking…".
  const showTool = streaming && !result.html && Boolean(result.tool);
  const showThought = streaming && !result.html && !showTool && Boolean(result.thought);

  const placeholder = submitted
    ? (window.t?.("quickbar.placeholder.followup") ?? "Follow up…")
    : (screenMode === "auto"
        ? (window.t?.("quickbar.placeholder.screen") ?? "Ask about this screen…")
        : (window.t?.("quickbar.placeholder") ?? "Ask omp…"));

  const displayScreenshotKey = window.ShortcutUtil
    ? window.ShortcutUtil.formatDisplayShortcut(screenshotShortcut)
    : screenshotShortcut;

  const openLabel = window.t?.("quickbar.openInPiDesk") ?? "Open in PiDesk";

  const hintItems = [
    ["send", QB_HINT_KEYS.send, window.t?.("quickbar.hint.send") ?? "send"],
    ["newline", QB_HINT_KEYS.newline, window.t?.("quickbar.hint.newline") ?? "newline"],
    ["newSession", QB_HINT_KEYS.newSession, window.t?.("quickbar.hint.newSession") ?? "new session"],
    ["region", displayScreenshotKey, window.t?.("quickbar.hint.region") ?? "region capture"],
    text.trim()
      ? ["escalate", QB_HINT_KEYS.escalate, window.t?.("quickbar.hint.escalateDraft") ?? "draft to main"]
      : ["escalate", QB_HINT_KEYS.escalate, window.t?.("quickbar.hint.escalate") ?? "open main window"],
  ];

  return (
    React.createElement("div", { className: "qb-root" },
      React.createElement("div", { className: "qb-input-row" },
        React.createElement("svg", {
          className: "qb-icon", viewBox: "0 0 20 20", fill: "none",
          stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round"
        },
          React.createElement("circle", { cx: "9", cy: "9", r: "6" }),
          React.createElement("line", { x1: "13.5", y1: "13.5", x2: "17", y2: "17" })
        ),
        React.createElement("textarea", {
          ref: inputRef,
          className: "qb-input",
          rows: 1,
          placeholder,
          value: text,
          onChange: (e) => setText(e.target.value),
          onKeyDown: handleKeyDown,
          autoFocus: true,
        }),
        React.createElement("button", {
          type: "button",
          className: `qb-screen-btn qb-screen-${screenMode}` + (capturing ? " qb-capturing" : ""),
          title: screenMode === "auto"
            ? (window.t?.("quickbar.screen.tooltip.auto") ?? "Auto-screenshot on send (Alt+S for region)")
            : screenMode === "region"
              ? (window.t?.("quickbar.screen.tooltip.region") ?? "Region captured")
              : (window.t?.("quickbar.screen.tooltip.off") ?? "Ask about screen"),
          onClick: handleToggleScreen,
        },
          React.createElement("svg", {
            width: 16, height: 16, viewBox: "0 0 20 20", fill: "none",
            stroke: "currentColor", strokeWidth: "1.75", strokeLinecap: "round", strokeLinejoin: "round",
          },
            React.createElement("path", { d: "M3 7a2 2 0 0 1 2-2h2l1.5-2h3L13 5h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" }),
            React.createElement("circle", { cx: "10", cy: "11.5", r: "3" })
          )
        )
      ),
      screenThumb && React.createElement("div", { className: "qb-thumb-row" },
        React.createElement("div", { className: "qb-thumb-wrap" },
          React.createElement("img", {
            src: screenThumb.dataUrl,
            alt: "Screen selection",
            className: "qb-thumb-img",
          }),
          React.createElement("button", {
            type: "button",
            className: "qb-thumb-remove",
            title: window.t?.("quickbar.removeImage") ?? "remove screenshot",
            onClick: () => {
              setScreenThumb(null);
              setScreenMode("off");
              inputRef.current?.focus();
            },
          },
            React.createElement("svg", {
              width: 10, height: 10, viewBox: "0 0 10 10", fill: "none",
              stroke: "currentColor", strokeWidth: "2", strokeLinecap: "round",
            },
              React.createElement("line", { x1: "2", y1: "2", x2: "8", y2: "8" }),
              React.createElement("line", { x1: "8", y1: "2", x2: "2", y2: "8" })
            )
          )
        ),
        React.createElement("span", { className: "qb-thumb-label" },
          `${screenThumb.width} × ${screenThumb.height}`
        )
      ),
      submitted && React.createElement("div", { className: "qb-result-wrap" },
        // Sibling switch, not a child of `.qb-result`: that element's
        // streaming caret (::after) and 40px copy-button padding would clash
        // with the ticker.
        showTool
          ? React.createElement(window.ToolTicker, { label: result.tool.label, target: result.tool.target })
          : showThought
          ? React.createElement(window.ThoughtTicker, { text: result.thought })
          : React.createElement("div", {
              ref: resultRef,
              onScroll: onResultScroll,
              className: "qb-result md-content selectable" + (streaming ? " qb-streaming" : ""),
              dangerouslySetInnerHTML: result.html ? { __html: result.html } : undefined,
            }, result.html ? undefined : (streaming ? (window.t?.("quickbar.thinking") ?? "thinking…") : "")),
        result.markdown && React.createElement("button", {
          className: "qb-copy-btn",
          title: copied
            ? (window.t?.("quickbar.copied") ?? "copied!")
            : (window.t?.("quickbar.copy") ?? "copy"),
          onClick: handleCopy,
        },
          copied
            ? React.createElement("svg", {
                width: 12, height: 12, viewBox: "0 0 12 12", fill: "none",
                stroke: "currentColor", strokeWidth: "2",
                strokeLinecap: "round", strokeLinejoin: "round",
              },
                React.createElement("polyline", { points: "2,6 5,9 10,3" })
              )
            : React.createElement("svg", {
                width: 12, height: 12, viewBox: "0 0 12 12", fill: "none",
                stroke: "currentColor", strokeWidth: "1.5", strokeLinecap: "round",
              },
                React.createElement("rect", { x: "3.5", y: "0.5", width: "8", height: "8", rx: "1.5" }),
                React.createElement("rect", { x: "0.5", y: "3.5", width: "8", height: "8", rx: "1.5" })
              )
        ),
        // Turn over (even with no reply text: tool-only or failed turns).
        !streaming && React.createElement(window.OpenInMainBtn, {
          label: openLabel,
          title: `${openLabel} (${QB_HINT_KEYS.escalate})`,
          onClick: handleEscalate,
        })
      ),
      !streaming && React.createElement("div", { className: "qb-hint" },
        hintItems.map(([id, keys, label]) =>
          React.createElement("span", { key: id, className: "qb-hint-item" },
            React.createElement("kbd", null, keys), " ", label
          )
        )
      )
    )
  );
}

Object.assign(window, { QuickBarApp });
