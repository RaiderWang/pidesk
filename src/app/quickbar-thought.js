/* app/quickbar-thought.js — turns a model's (possibly huge, half-typed)
   thinking text into the one short line the Quick Bar shows while it waits
   for the reply.

   Runs in the main window on every relay frame (~16 fps), so the cost is
   bounded: only a fixed-size window from the end of the text is ever
   touched, no matter how long the thought has grown. Pure logic — covered
   by test/quickbar-thought.test.mjs. */
(function () {
  "use strict";

  const DEFAULT_MAX = 240;

  const isLowSurrogate = (code) => code >= 0xdc00 && code <= 0xdfff;

  /** One paragraph -> single plain line ("" when nothing readable is left). */
  function cleanParagraph(paragraph) {
    const lines = [];
    for (const raw of paragraph.split("\n")) {
      if (/^\s*(```|~~~)/.test(raw)) continue; // fence line (open or close)
      if (/^\s*([-*_]\s*){3,}$/.test(raw)) continue; // horizontal rule
      // `(?:\s+|$)`: a marker typed but not yet followed by its space
      // ("##", "-", "1.") must vanish too, not flash as bare punctuation.
      lines.push(raw.replace(/^\s*(#{1,6}(?:\s+|$)|>+\s?|[-*+](?:\s+|$)|\d+[.)](?:\s+|$))/, ""));
    }
    // `_` is deliberately left alone: stripping it would mangle snake_case.
    return lines
      .join(" ")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\*\*|`/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  /**
   * Last readable line of `thought`, at most `max` code points, keeping the
   * END of the text (the newest words). Returns "" for nullish / blank input
   * or when the tail holds nothing but markdown scaffolding.
   */
  function tail(thought, max = DEFAULT_MAX) {
    if (typeof thought !== "string" || thought.length === 0 || !(max > 0)) return "";
    const windowSize = Math.max(max * 4, 1024);
    let text = thought.length > windowSize ? thought.slice(-windowSize) : thought;
    // The cut may land between the halves of a surrogate pair.
    if (text.length > 0 && isLowSurrogate(text.charCodeAt(0))) text = text.slice(1);

    // Newest paragraph first: a freshly typed "```" / "- " / "---" cleans to
    // "" and must fall back to the previous paragraph rather than blank out.
    const paragraphs = text.replace(/\r\n?/g, "\n").split(/\n\s*\n/);
    for (let i = paragraphs.length - 1; i >= 0; i--) {
      const line = cleanParagraph(paragraphs[i]);
      if (!line) continue;
      const chars = Array.from(line);
      return chars.length > max ? chars.slice(-max).join("") : line;
    }
    return "";
  }

  const QuickBarThought = { tail };
  if (typeof window !== "undefined") window.QuickBarThought = QuickBarThought;
  if (typeof module !== "undefined" && module.exports) module.exports = QuickBarThought;
})();
