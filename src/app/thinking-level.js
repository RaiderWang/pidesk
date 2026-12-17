/* ═════════════════════════════════════════════════════════════════════
   thinking-level.js — pure helpers for the thinking-level list.

   omp 19.6+ reports `get_state.thinkingLevels` (selectors: `off`, `auto`, then the
   model's efforts — `minimal … xhigh, max, persistent`; `[]` for a non-reasoning
   model); every omp also answers `get_available_thinking_levels`. PiDesk only
   drives concrete levels, never `auto`/`inherit` (omp 18/19.0 silently ignore them).

   `pickAvailable` merges every source into one list and says whether it is
   AUTHORITATIVE. Only an authoritative list may clamp the user's saved level,
   write prefs or send `set_thinking_level`; the fallback ladder and a built-in
   model's own efforts only feed the UI cycle and must never rewrite a saved
   `xhigh` / `persistent` before omp has reported what the model really supports.
   ═════════════════════════════════════════════════════════════════════ */

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(root);
  } else {
    root.ThinkingLevel = factory(root);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";

  const DEFAULT_LADDER = ["off", "low", "medium", "high"];
  // Selectors that are omp dialect, not concrete levels PiDesk may send.
  const NOT_CONCRETE = new Set(["auto", "inherit"]);

  /**
   * Clean a level list: strings only, no `auto`/`inherit`, de-duplicated, `off` first.
   * `["off"]` is kept as is (omp's "this model cannot think"). Returns null when the
   * input is not an array or nothing valid remains (an empty array included).
   */
  function normalizeLevels(list) {
    if (!Array.isArray(list)) return null;
    const seen = new Set();
    const rest = [];
    let hasOff = false;
    for (const raw of list) {
      if (typeof raw !== "string") continue;
      const level = raw.trim();
      if (!level || NOT_CONCRETE.has(level) || seen.has(level)) continue;
      seen.add(level);
      if (level === "off") hasOff = true;
      else rest.push(level);
    }
    if (!hasOff && rest.length === 0) return null;
    return ["off", ...rest];
  }

  /** Localized name of a level; unknown levels fall back to the raw id, empty to "off". */
  function label(level, t = root.t) {
    const id = typeof level === "string" && level.trim() ? level.trim() : "off";
    return typeof t === "function" ? t(`chrome.status.thinking.${id}`, null, id) : id;
  }

  /**
   * The thinking-level list for the active model, by source priority:
   *   1. `reasoning === false`      → ["off"]                      (authoritative)
   *   2. `customEfforts` (models.yml) → ["off", ...efforts]        (authoritative)
   *   3. `reported` (from omp)      → as reported                  (authoritative)
   *   4. `modelEfforts` (model row) → ["off", ...efforts]
   *   5. default ladder             → off/low/medium/high
   * @returns {{ levels: string[], authoritative: boolean }}
   */
  function pickAvailable({ reported, customEfforts, reasoning, modelEfforts } = {}) {
    if (reasoning === false) return { levels: ["off"], authoritative: true };
    const custom = normalizeLevels(customEfforts);
    if (custom) return { levels: custom, authoritative: true };
    const fromOmp = normalizeLevels(reported);
    if (fromOmp) return { levels: fromOmp, authoritative: true };
    const fromModel = normalizeLevels(modelEfforts);
    if (fromModel && fromModel.length > 1) return { levels: fromModel, authoritative: false };
    return { levels: [...DEFAULT_LADDER], authoritative: false };
  }

  return { normalizeLevels, label, pickAvailable };
});
