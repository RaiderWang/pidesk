/* use-busy-report.jsx — tells the host whether the Quick Bar is mid-turn
   (streaming / thinking). While busy, Rust keeps the window open when it
   loses focus; when idle, clicking elsewhere hides it.

   Intentionally no top-level `const` destructures: Babel scripts share the
   document top-level scope with quick-bar.jsx. */

/** Push the busy flag to Rust immediately (no render round-trip). */
function reportQuickBarBusy(busy) {
  if (!window.__TAURI__) return;
  window.__TAURI__.core.invoke("set_quick_bar_busy", { busy }).catch(() => {});
}

/** Keep the host's busy flag aligned with React state. */
function useBusyReport(busy) {
  React.useEffect(() => {
    reportQuickBarBusy(busy);
  }, [busy]);
}

Object.assign(window, { reportQuickBarBusy, useBusyReport });
