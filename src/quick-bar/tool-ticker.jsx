/* tool-ticker.jsx — one-line "waiting on a tool" row for the Quick Bar result
   area. Shown instead of `.qb-result` while the reply has no text yet and a
   tool is running: fixed tool name + its target, the target ellipsised when
   it does not fit (unlike the thinking ticker, which scrolls to the tail).

   Intentionally no top-level `const` destructures: Babel scripts share the
   document top-level scope with quick-bar.jsx. */

function ToolTicker({ label, target }) {
  const aria = window.t?.("quickbar.toolRunning", { tool: label }, `running ${label}`)
    ?? `running ${label}`;

  return (
    <div className="qb-tool" role="status" aria-label={aria}>
      <span className="qb-tool-dot" aria-hidden="true" />
      <span className="qb-tool-label" aria-hidden="true">{label}</span>
      {target ? (
        <span className="qb-tool-target" title={target} aria-hidden="true">{target}</span>
      ) : null}
    </div>
  );
}

Object.assign(window, { ToolTicker });
