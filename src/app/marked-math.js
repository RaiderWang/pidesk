/* ═════════════════════════════════════════════════════════════════════
   app/marked-math.js — LaTeX math for marked 12 via KaTeX.

   Recognised (everything else stays stock marked):
     block  : a line starting with `$$ … $$` or `\[ … \]` and ending right
              after the closer (may span lines, never across a blank line).
     inline : `$$ … $$` and `\[ … \]` (display, e.g. mid-sentence or in a
              tight list item), `\( … \)`, and pandoc-style `$ … $`
              (opener not followed by whitespace, closer not preceded by
              whitespace nor followed by a digit, so "$5 and $10" is text).

   Token contract: `blockMath` / `inlineMath`, TeX source in `tok.text`
   (undecoded), delimiters kept in `tok.raw`, `tok.display` = displayMode.

   Block `start()` must anchor on "\n" only: marked 12 calls it on
   `src.slice(1)` and cuts the paragraph *before* it knows about code spans,
   so an unanchored `$$` would split a paragraph inside `` `$$x$$` ``.

   KaTeX runs with `output: "html"` (a hidden MathML twin would be selected
   by `.selectable *` and doubles the Quick Bar IPC payload), `trust:false`,
   `maxSize` to bound `\rule`-style blow-ups, and `errorColor` from the theme.
   Results are cached per (display, tex): streaming re-parses the whole
   message on every chunk. Without KaTeX (or on a throw) the escaped source
   is emitted instead, so a message never fails to render.

   Known limit (marked extensions are not masked from `emStrong`): a `**`
   *inside* a formula can be eaten by emphasis, e.g. `**a $x**y$ b**`.

   API: install(markedOrInstance, katex?) — idempotent per instance.
     `katex` omitted → the global `katex` is looked up at render time;
     explicit `null` → always the escaped fallback.
   Browser: auto-installs on window.marked. Node/tests: module.exports only.
   ═════════════════════════════════════════════════════════════════════ */

(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.MarkedMath = api;
    if (root.marked) api.install(root.marked);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const KATEX_OPTIONS = {
    output: "html",
    throwOnError: false,
    trust: false,
    strict: "ignore",
    maxSize: 10,
    maxExpand: 1000,
    errorColor: "var(--rose)",
  };
  const CACHE_LIMIT = 500;

  // Body of a math span: lazy, but never across a blank line.
  const BODY = "((?:(?!\\n[ \\t]*\\n)[\\s\\S])+?)";
  // Block bodies must also exclude their own closer. The line has to end right
  // after the closer, so on a mismatch (`$$a$$ and $$b$$`) the engine would
  // otherwise backtrack past the first closer and swallow both formulas;
  // failing instead lets paragraph + inlineMath render each one.
  const BODY_DOLLAR = "((?:(?!\\n[ \\t]*\\n|\\$\\$)[\\s\\S])+?)";
  const BODY_BRACKET = "((?:(?!\\n[ \\t]*\\n|\\\\\\])[\\s\\S])+?)";
  const BLOCK = new RegExp(
    "^ {0,3}(?:\\$\\$" + BODY_DOLLAR + "\\$\\$|\\\\\\[" + BODY_BRACKET + "\\\\\\])[ \\t]*(?:\\n|$)",
  );
  const BLOCK_START = /\n {0,3}(?:\$\$|\\\[)/;
  const DISPLAY = new RegExp("^(?:\\$\\$" + BODY + "\\$\\$|\\\\\\[" + BODY + "\\\\\\])");
  const PAREN = new RegExp("^\\\\\\(" + BODY + "\\\\\\)");
  const INLINE_START = /\$|\\[([]/;

  const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);

  /**
   * `$tex$` at the start of `src`, or null. Pandoc rules: no space after the
   * opener / before the closer, closer not followed by a digit, `\$` allowed
   * inside, never over a blank line.
   */
  function matchDollar(src) {
    if (src.charCodeAt(0) !== 36 /* $ */) return null;
    const first = src[1];
    if (first === undefined || first === "$" || /\s/.test(first)) return null;
    for (let i = 1; i < src.length; i++) {
      const c = src[i];
      if (c === "\\") {
        i++;
      } else if (c === "\n") {
        if (/^\n[ \t]*(?:\n|$)/.test(src.slice(i))) return null;
      } else if (c === "$") {
        if (/\s/.test(src[i - 1]) || /\d/.test(src[i + 1] ?? "")) return null;
        return { raw: src.slice(0, i + 1), text: src.slice(1, i) };
      }
    }
    return null;
  }

  function makeRenderer(katexOpt) {
    const cache = new Map();
    const resolve = () => (katexOpt === undefined ? globalThis.katex : katexOpt);

    function render(tex, display) {
      const key = (display ? "D" : "I") + tex;
      const hit = cache.get(key);
      if (hit !== undefined) return hit;
      let html;
      try {
        const k = resolve();
        html = k && typeof k.renderToString === "function"
          ? k.renderToString(tex, { ...KATEX_OPTIONS, displayMode: display })
          : null;
      } catch (_) {
        html = null;
      }
      // Not cached: cheap to rebuild, and a cached fallback would outlive a
      // late-loading `globalThis.katex`.
      if (html == null) return '<span class="md-math-fallback">' + escapeHtml(tex) + "</span>";
      if (cache.size >= CACHE_LIMIT) cache.clear();
      cache.set(key, html);
      return html;
    }
    return render;
  }

  function extensions(render) {
    return [
      {
        name: "blockMath",
        level: "block",
        start(src) {
          const m = BLOCK_START.exec(src);
          return m ? m.index + 1 : undefined;
        },
        tokenizer(src) {
          const m = BLOCK.exec(src);
          if (!m) return undefined;
          const text = (m[1] ?? m[2]).trim();
          if (!text) return undefined;
          return { type: "blockMath", raw: m[0], text, display: true };
        },
        renderer(tok) {
          return '<p class="md-math">' + render(tok.text, true) + "</p>\n";
        },
      },
      {
        name: "inlineMath",
        level: "inline",
        start(src) {
          const i = src.search(INLINE_START);
          return i < 0 ? undefined : i;
        },
        tokenizer(src) {
          let m = DISPLAY.exec(src);
          if (m) {
            const text = (m[1] ?? m[2]).trim();
            return text ? { type: "inlineMath", raw: m[0], text, display: true } : undefined;
          }
          m = PAREN.exec(src);
          if (m) {
            const text = m[1].trim();
            return text ? { type: "inlineMath", raw: m[0], text, display: false } : undefined;
          }
          const d = matchDollar(src);
          return d ? { type: "inlineMath", raw: d.raw, text: d.text.trim(), display: false } : undefined;
        },
        renderer(tok) {
          return render(tok.text, tok.display);
        },
      },
    ];
  }

  const installed = new WeakSet();
  /** Register the extensions on `m` (the `marked` singleton or `new Marked()`). */
  function install(m, katex) {
    if (!m || typeof m.use !== "function" || installed.has(m)) return m;
    installed.add(m);
    m.use({ extensions: extensions(makeRenderer(katex)) });
    return m;
  }

  return { install, matchDollar, KATEX_OPTIONS };
});
