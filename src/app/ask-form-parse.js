/* ═════════════════════════════════════════════════════════════════════
   ask-form-parse.js — parse the agent-written HTML of an omp 19.x `ask`
   form (`extension_ui_request { method: "form", html }`) into a plain AST.

   `AskFormParse.parse(html, { parseHtml })` → HtmlForm
     { sections:[{ title, fieldset, blocks }], fields[], hidden:[[name,value]], cards[] }
   block kinds: text | list | pre | table | image | svg | mermaid | field.

   Safety: the HTML goes through DOMParser only (an inert document: no scripts
   run, nothing is fetched) and nothing but this AST leaves it — the UI never
   injects the markup. `<a>` is flattened to text (href dropped), inline `<svg>`
   keeps only its alt text. Images keep their `src`; the renderer must gate it
   with `isInlineImage` (the app CSP only allows `data:`).

   Root: `form ?? document` (never body/documentElement — linkedom adds no
   <html>/<body> around fragments; see test/dom-parser-probe.test.mjs).

   Known simplification vs omp's parser: a table that contains controls is
   walked as plain flow (cells in order); omp's "decision matrix" row/column
   labelling is not reproduced, so such options may show their value as label.
   Names and values — what gets submitted — are unaffected.
   ═════════════════════════════════════════════════════════════════════ */

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./ask-form-spans.js"), require("./ask-form-fields.js"));
  } else {
    root.AskFormParse = factory(root.AskFormSpans, root.AskFormFields);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (Spans, F) {
  "use strict";

  const set = (s) => Object.fromEntries(s.split(" ").map(k => [k, true]));
  const SKIPPED = set("button head iframe link meta noscript script style template title");
  const HEADING = set("h1 h2 h3 h4 h5 h6 summary");
  const BLOCK = set(
    "address article aside blockquote dd details div dl dt figure figcaption footer header li main nav p section"
    + " table tbody thead tfoot tr td th caption",
  );
  const CONTROL = "input, select, textarea";
  const ELEMENT = 1;
  const TEXT = 3;

  const kids = (node) => Array.from(node.childNodes ?? []);
  const elementKids = (node) => kids(node).filter(n => n.nodeType === ELEMENT);
  const attr = (el, name) => el.getAttribute(name);
  const sideLabel = (el, name) => String(attr(el, name) ?? "").replace(/\s+/g, " ").trim() || undefined;

  /** `<img src>` values the app CSP can show: inline image data URIs only. */
  const isInlineImage = (src) => /^data:image\//i.test(String(src ?? ""));

  function mermaidSource(pre) {
    const children = elementKids(pre);
    const code = children.length === 1 && children[0].localName === "code" ? children[0] : null;
    const classes = `${attr(pre, "class") ?? ""} ${code ? attr(code, "class") ?? "" : ""}`;
    return /(?:^|\s)(?:language-)?mermaid(?:\s|$)/i.test(classes) ? String(pre.textContent ?? "").trim() : undefined;
  }

  function svgTitle(svg) {
    const label = attr(svg, "aria-label");
    if (label) return label.trim();
    const title = elementKids(svg).find(c => c.localName === "title");
    return String(title?.textContent ?? "").replace(/\s+/g, " ").trim();
  }

  class FormBuilder {
    constructor(rootNode) {
      this.root = rootNode;
      this.fields = [];
      this.hidden = [];
      this.cards = [];
      this.groups = new Map();
      this.labelFor = new Map();
      this.inline = [];
      this.inCard = false;
      this.fieldsetDepth = 0;
      this.section = { title: [], blocks: [], fieldset: false };
      this.sections = [this.section];
    }

    build() {
      const ids = new Set();
      for (const c of this.root.querySelectorAll(CONTROL)) {
        const id = attr(c, "id");
        if (id) ids.add(id);
      }
      for (const label of this.root.querySelectorAll("label")) {
        const target = attr(label, "for");
        if (target && ids.has(target) && !this.labelFor.has(target)) this.labelFor.set(target, label);
      }
      this.children(this.root, undefined);
      this.flush(false);
      F.finalizeFields(this.fields);
      return {
        sections: this.sections.filter(s => s.blocks.length > 0 || s.title.length > 0),
        fields: this.fields, hidden: this.hidden, cards: this.cards,
      };
    }

    children(node, style) {
      for (const child of kids(node)) this.walk(child, style);
    }

    walk(node, style) {
      if (node.nodeType === TEXT) {
        Spans.appendSpan(this.inline, String(node.data ?? node.textContent ?? ""), style);
        return;
      }
      if (node.nodeType !== ELEMENT) return;
      const tag = node.localName;
      if (SKIPPED[tag]) return;
      switch (tag) {
        case "br": Spans.appendSpan(this.inline, "\n", undefined); return;
        case "hr": this.flush(false); return;
        case "input": case "select": case "textarea": this.control(node, undefined); return;
        case "label": this.label(node, style); return;
        case "fieldset":
          if (this.inCard) break; // a card has no sections: its fieldset is a plain block
          this.fieldset(node);
          return;
        case "booldeck": if (!this.inCard) this.deck(node); return;
        case "card": if (this.inCard) return; break;
        case "legend":
          this.flush(false); this.children(node, style); this.flush(true);
          return;
        case "ul": case "ol": this.list(node, tag === "ol"); return;
        case "pre": this.pre(node); return;
        case "table": this.table(node, style); return;
        case "img": {
          const src = String(attr(node, "src") ?? "").trim();
          if (!src) return;
          this.flush(false);
          this.section.blocks.push({ kind: "image", src, alt: String(attr(node, "alt") ?? "").trim() });
          return;
        }
        case "svg":
          this.flush(false);
          this.section.blocks.push({ kind: "svg", alt: svgTitle(node) });
          return;
        default:
      }
      if (HEADING[tag]) { this.flush(false); this.children(node, style); this.flush(true); return; }
      if (BLOCK[tag] || tag === "fieldset") { this.flush(false); this.children(node, style); this.flush(false); return; }
      this.children(node, Spans.STYLE_OF[tag] ?? style);
    }

    flush(heading) {
      const spans = Spans.normalizeSpans(this.inline);
      this.inline = [];
      if (spans.length > 0) this.section.blocks.push({ kind: "text", spans, heading });
    }

    /** Inline spans of `element`, skipping controls (their label is the text around them). */
    spansOf(element) {
      const spans = [];
      const visit = (node, style) => {
        if (node.nodeType === TEXT) { Spans.appendSpan(spans, String(node.data ?? node.textContent ?? ""), style); return; }
        if (node.nodeType !== ELEMENT) return;
        const tag = node.localName;
        if (SKIPPED[tag] || tag === "input" || tag === "select" || tag === "textarea" || tag === "svg") return;
        if (tag === "br") { Spans.appendSpan(spans, "\n", undefined); return; }
        if (tag === "img") { Spans.appendSpan(spans, String(attr(node, "alt") ?? ""), style); return; }
        if (BLOCK[tag] || HEADING[tag]) Spans.appendSpan(spans, " ", undefined);
        for (const child of kids(node)) visit(child, Spans.STYLE_OF[tag] ?? style);
      };
      for (const child of kids(element)) visit(child, undefined);
      return Spans.normalizeSpans(spans);
    }

    label(label, style) {
      const controls = Array.from(label.querySelectorAll(CONTROL));
      if (controls.length === 0) {
        const target = attr(label, "for");
        if (target && this.labelFor.get(target) === label) return; // borrowed by its control
        this.children(label, style);
        return;
      }
      this.flush(false);
      const spans = this.spansOf(label);
      for (const control of controls) this.control(control, spans);
    }

    fieldset(fieldset) {
      this.flush(false);
      const legend = elementKids(fieldset).find(c => c.localName === "legend");
      if (this.fieldsetDepth > 0) {
        if (legend) this.walk(legend, undefined); // nested: the legend becomes a heading
      } else {
        this.startSection(legend ? this.spansOf(legend) : [], true);
      }
      this.fieldsetDepth++;
      for (const child of kids(fieldset)) if (child !== legend) this.walk(child, undefined);
      this.flush(false);
      this.fieldsetDepth--;
      if (this.fieldsetDepth === 0) this.startSection([], false);
    }

    startSection(title, fieldset) {
      if (this.section.blocks.length === 0 && this.section.title.length === 0) {
        this.section.title = title;
        this.section.fieldset = fieldset;
        return;
      }
      this.section = { title, blocks: [], fieldset };
      this.sections.push(this.section);
    }

    deck(deck) {
      this.flush(false);
      const yes = sideLabel(deck, "yes") ?? "Yes";
      const no = sideLabel(deck, "no") ?? "No";
      const outer = this.section;
      this.inCard = true;
      for (const card of deck.querySelectorAll("card")) {
        this.section = { title: [], blocks: [], fieldset: false };
        this.children(card, undefined);
        this.flush(false);
        this.cards.push({
          name: attr(card, "name") ?? "", blocks: this.section.blocks,
          yes: sideLabel(card, "yes") ?? yes, no: sideLabel(card, "no") ?? no,
        });
      }
      this.inCard = false;
      this.section = outer;
    }

    list(list, ordered) {
      this.flush(false);
      if (list.querySelector(CONTROL)) { this.children(list, undefined); this.flush(false); return; }
      const items = elementKids(list).filter(c => c.localName === "li").map(li => this.spansOf(li)).filter(s => s.length > 0);
      if (items.length > 0) this.section.blocks.push({ kind: "list", items, ordered });
    }

    pre(pre) {
      this.flush(false);
      const source = mermaidSource(pre);
      this.section.blocks.push(source === undefined
        ? { kind: "pre", text: String(pre.textContent ?? "").replace(/^\n/, "").trimEnd() }
        : { kind: "mermaid", source });
    }

    table(table, style) {
      this.flush(false);
      if (table.querySelector(CONTROL)) { // a table of controls: plain flow (see header note)
        this.children(table, style);
        this.flush(false);
        return;
      }
      const rows = Array.from(table.querySelectorAll("tr")).filter(r => r.closest("table") === table);
      const cellsOf = (row) => elementKids(row).filter(c => c.localName === "td" || c.localName === "th");
      const cells = rows.map(r => cellsOf(r).map(c => this.spansOf(c)));
      let headerRows = 0;
      const isHeader = (row) => {
        const own = cellsOf(row);
        return row.parentNode?.localName === "thead" || (own.length > 0 && own.every(c => c.localName === "th"));
      };
      while (headerRows < rows.length && isHeader(rows[headerRows])) headerRows++;
      if (cells.some(r => r.length > 0)) this.section.blocks.push({ kind: "table", rows: cells, headerRows });
    }

    /** Label of a control outside any wrapping `<label>`: `<label for>`, then `aria-label`, `title`. */
    detachedLabel(control) {
      const id = attr(control, "id");
      const label = id ? this.labelFor.get(id) : undefined;
      if (label) return this.spansOf(label);
      const text = attr(control, "aria-label") ?? attr(control, "title");
      return text ? Spans.fromText(text) : [];
    }

    control(control, wrapping) {
      this.flush(false);
      if (this.inCard) return;
      const kind = F.kindOf(control);
      const name = attr(control, "name") ?? "";
      if (kind === "hidden") { if (name) this.hidden.push([name, attr(control, "value") ?? ""]); return; }
      // Unnamed controls ask nothing (omp ignores them when answering).
      if (kind === "ignored" || !name) return;
      const label = wrapping && wrapping.length > 0 ? wrapping : this.detachedLabel(control);
      if (kind === "select") return void this.addField(F.buildSelect(control, label));
      if (kind === "textarea") return void this.addField(F.buildTextarea(control, label));
      if (kind === "text") return void this.addField(F.buildTextInput(control, label));
      const option = F.buildOption(control, label);
      const key = F.groupKey(control);
      const group = this.groups.get(key);
      if (group) {
        group.options.push(option);
        group.required = group.required || control.hasAttribute("required");
        return;
      }
      const field = F.newGroup(control, option);
      this.groups.set(key, field);
      this.addField(field);
    }

    addField(field) {
      this.fields.push(field);
      this.section.blocks.push({ kind: "field", field });
    }
  }

  /**
   * @param {string} html  the `ev.html` of a `form` request
   * @param {{ parseHtml?: (html: string) => Document }} [opts]  defaults to the global DOMParser
   * @throws when `html` is not a non-empty string or the DOM cannot be built
   */
  function parse(html, opts) {
    if (typeof html !== "string" || !html.trim()) throw new Error("ask form: html must be a non-empty string");
    const parseHtml = opts?.parseHtml ?? ((h) => new globalThis.DOMParser().parseFromString(h, "text/html"));
    const doc = parseHtml(html);
    return new FormBuilder(doc.querySelector("form") ?? doc).build();
  }

  /** True when there is something to answer: a named field, or a named card. */
  const isAnswerable = (form) => form.fields.length > 0 || form.cards.some(c => c.name);

  return { parse, isAnswerable, isInlineImage };
});
