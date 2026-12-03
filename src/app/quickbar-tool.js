/* app/quickbar-tool.js — picks the one running tool the Quick Bar shows while
   it waits for reply text (tool name + target, a single line).

   Runs in the main window on every relay frame (~16 fps); input is the
   `runningTools` list of the bridge snapshot ([{id, tool, target, startMs}]),
   whose `target` already went through ToolTarget.of (<= 200 chars). Pure
   logic — covered by test/quickbar-tool.test.mjs. */
(function () {
  "use strict";

  const MAX_TARGET = 200;

  const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

  /** Display name: TOOL_META label, else the raw tool name, else "tool". */
  function labelOf(tool, meta) {
    const name = typeof tool === "string" ? tool.trim() : "";
    if (!name) return "tool";
    if (meta && typeof meta === "object" && hasOwn(meta, name)) {
      const label = meta[name]?.label;
      if (typeof label === "string" && label.trim()) return label.trim();
    }
    return name;
  }

  /** One-line target, capped at MAX_TARGET code points (never splits a pair). */
  function targetOf(target) {
    if (typeof target !== "string") return "";
    const s = target.replace(/\s+/g, " ").trim();
    if (s.length <= MAX_TARGET) return s;
    const chars = Array.from(s);
    return chars.length > MAX_TARGET ? `${chars.slice(0, MAX_TARGET - 1).join("")}…` : s;
  }

  /**
   * Newest running tool as { label, target }, or null when none is running.
   * `meta` is window.TOOL_META — read by the caller at call time, because
   * icons.jsx (Babel) loads after the plain scripts.
   */
  function latest(runningTools, meta) {
    if (!Array.isArray(runningTools) || runningTools.length === 0) return null;
    const item = runningTools[runningTools.length - 1];
    if (typeof item !== "object" || item === null || Array.isArray(item)) return null;
    return { label: labelOf(item.tool, meta), target: targetOf(item.target) };
  }

  const QuickBarTool = { latest, MAX_TARGET };
  if (typeof window !== "undefined") window.QuickBarTool = QuickBarTool;
  if (typeof module !== "undefined" && module.exports) module.exports = QuickBarTool;
})();
