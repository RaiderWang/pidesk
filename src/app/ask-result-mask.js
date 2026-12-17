/* ═════════════════════════════════════════════════════════════════════
   ask-result-mask.js — keep typed passwords out of the `ask` tool's log.

   omp echoes a submitted form back verbatim: the `tool_execution_end` result text of an
   `ask` call is `User answers:\n{ "secret": "<what was typed>" }` (and so is
   `details.answers`). live/events-tool.js stores that text as the tool log (visible and
   copyable in the Tool Log dialog, part of the tab snapshot), so the value of every
   `<input type="password">` of the form is masked before it is stored.

   `maskText(text, names)` rewrites `"name": <json string>` pairs for the given names;
   `passwordNames(messages)` reads those names from the newest `form` ask bubble.
   Pure, no side effects. Not a general redaction: it masks exactly the fields the form
   declared as passwords.
   ═════════════════════════════════════════════════════════════════════ */

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.AskResultMask = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const MASK = "••••••";
  const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  const isForm = (m) => m?.kind === "ask" && m.mode === "form" && m.form;

  /**
   * Names of the password fields of the form this tool call answered (deduped): the newest
   * still-open `form` bubble (the one being ended), else the newest one at all. The fallback
   * can only over-mask (a stale name from an earlier turn); skipping a bubble that was closed
   * early would leak the typed value.
   */
  function passwordNames(messages) {
    const list = messages ?? [];
    const bubble = list.findLast(m => isForm(m) && !m.closed) ?? list.findLast(isForm);
    const names = (bubble?.form?.fields ?? [])
      .filter(f => f.kind === "text" && f.type === "password" && f.name)
      .map(f => f.name);
    return [...new Set(names)];
  }

  /** `text` with the JSON string value of every `"name": "…"` pair (name in `names`) replaced by a mask. */
  function maskText(text, names) {
    if (typeof text !== "string" || !names || names.length === 0) return text;
    return names.reduce((out, name) => {
      const key = escapeRegExp(JSON.stringify(name));
      // `+`: an empty value (an optional password left blank) stays visible as empty, like the bubble summary.
      return out.replace(new RegExp(`(${key}\\s*:\\s*)"(?:[^"\\\\]|\\\\.)+"`, "g"), `$1${JSON.stringify(MASK)}`);
    }, text);
  }

  return { MASK, passwordNames, maskText };
});
