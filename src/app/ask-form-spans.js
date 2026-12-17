/* ═════════════════════════════════════════════════════════════════════
   ask-form-spans.js — inline text runs for omp's HTML `ask` forms.

   A span is `{ text, style? }` with style one of code | strong | em | mark;
   "\n" inside `text` is a hard line break (`<br>`). Pure helpers, no DOM.
   Used by ask-form-fields.js / ask-form-parse.js / ask-form-answer.js.
   ═════════════════════════════════════════════════════════════════════ */

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.AskFormSpans = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  /** Element → inline emphasis a span keeps. */
  const STYLE_OF = {
    b: "strong", strong: "strong", i: "em", em: "em",
    code: "code", kbd: "code", samp: "code", tt: "code", mark: "mark",
  };

  /** Append `text`, merging into the previous span when the style matches. */
  function appendSpan(spans, text, style) {
    if (!text) return;
    const last = spans[spans.length - 1];
    if (last && last.style === style) last.text += text;
    else spans.push(style ? { text, style } : { text });
  }

  /**
   * Collapse whitespace like HTML layout: runs become one space, spaces next to a
   * hard break vanish, the ends are trimmed, empty spans drop.
   */
  function normalizeSpans(spans) {
    const out = [];
    for (const span of spans) {
      const text = span.text.replace(/[^\S\n]+/g, " ").replace(/ ?\n ?/g, "\n");
      appendSpan(out, text, span.style);
    }
    if (out.length) out[0].text = out[0].text.replace(/^\s+/, "");
    if (out.length) out[out.length - 1].text = out[out.length - 1].text.replace(/\s+$/, "");
    return out.filter(s => s.text !== "");
  }

  /** Plain text of spans. */
  function spansText(spans) {
    return (Array.isArray(spans) ? spans : []).map(s => s.text).join("");
  }

  /** Spans from a plain string (already normalised). */
  function fromText(text) {
    return normalizeSpans([{ text: String(text ?? "") }]);
  }

  return { STYLE_OF, appendSpan, normalizeSpans, spansText, fromText };
});
