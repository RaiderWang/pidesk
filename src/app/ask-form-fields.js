/* ═════════════════════════════════════════════════════════════════════
   ask-form-fields.js — turn ONE form control element into a field of the
   `ask` form AST. Mirrors omp 19.x `tools/html-form/parse.ts`, so the names
   and values PiDesk submits are the ones omp's own parser expects.

   Field shapes
     choice  { kind:"choice", name, multi, select, other, label, options[], required }
             options: { value, label(spans), checked, disabled }
     text    { kind:"text", name, type, multiline, label, value, placeholder, required,
               min?, max?, pattern?, minLength?, maxLength?, rows }

   DOM use is limited to localName / getAttribute / hasAttribute / textContent /
   querySelectorAll, which behave the same in WebView2, WKWebKit and linkedom.
   ═════════════════════════════════════════════════════════════════════ */

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./ask-form-spans.js"));
  } else {
    root.AskFormFields = factory(root.AskFormSpans);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (Spans) {
  "use strict";

  const IGNORED_INPUTS = { button: true, file: true, image: true, reset: true, submit: true };

  const attr = (el, name) => el.getAttribute(name);
  const inputType = (el) => String(attr(el, "type") ?? "text").toLowerCase();

  /** What a control is: "select" | "textarea" | "radio" | "checkbox" | "text" | "hidden" | "ignored". */
  function kindOf(control) {
    const tag = control.localName;
    if (tag === "select" || tag === "textarea") return tag;
    const type = inputType(control);
    if (type === "hidden") return "hidden";
    if (IGNORED_INPUTS[type]) return "ignored";
    return type === "radio" || type === "checkbox" ? type : "text";
  }

  /** Radio/checkbox grouping key: one field per type and name. */
  const groupKey = (control) => `${inputType(control)}\0${attr(control, "name") ?? ""}`;

  /** A field that reports an array: a checkbox group / multi-select with 2+ options. */
  const isArrayChoice = (field) => field.multi && field.options.length > 1;

  function numberAttr(el, name) {
    const raw = attr(el, name);
    if (raw === null || String(raw).trim() === "") return undefined;
    const n = Number(raw);
    return Number.isFinite(n) ? n : undefined;
  }

  /** A placeholder paints as one hint row: line breaks collapse to single spaces. */
  const placeholderOf = (el) => String(attr(el, "placeholder") ?? "").replace(/[^\S\n]*\r?\n\s*/g, " ");

  /** Last-resort label from the control name: `sentry_dsn` → `sentry dsn`. */
  const nameLabel = (name) => (name ? Spans.fromText(name.replace(/[_-]+/g, " ")) : []);

  function buildSelect(control, label) {
    const multi = control.hasAttribute("multiple");
    const options = Array.from(control.querySelectorAll("option")).map((option) => {
      const text = String(option.textContent ?? "").replace(/\s+/g, " ").trim();
      return {
        value: attr(option, "value") ?? text,
        label: [{ text }],
        checked: option.hasAttribute("selected"),
        disabled: option.hasAttribute("disabled"),
      };
    });
    // A single select always has a selection: the first enabled option unless one is marked.
    if (!multi && !options.some(o => o.checked)) {
      const first = options.find(o => !o.disabled);
      if (first) first.checked = true;
    }
    return {
      kind: "choice", name: attr(control, "name") ?? "", multi, select: true, other: false,
      label, options, required: control.hasAttribute("required"),
    };
  }

  function buildTextarea(control, label) {
    const name = attr(control, "name") ?? "";
    return {
      kind: "text", name, type: "textarea", multiline: true,
      label: label.length ? label : nameLabel(name),
      value: String(control.textContent ?? "").replace(/^\r?\n/, ""),
      placeholder: placeholderOf(control),
      required: control.hasAttribute("required"),
      minLength: numberAttr(control, "minlength"), maxLength: numberAttr(control, "maxlength"),
      rows: numberAttr(control, "rows") ?? 4,
    };
  }

  function buildTextInput(control, label) {
    const name = attr(control, "name") ?? "";
    return {
      kind: "text", name, type: inputType(control), multiline: false,
      label: label.length ? label : nameLabel(name),
      value: attr(control, "value") ?? "",
      placeholder: placeholderOf(control),
      required: control.hasAttribute("required"),
      min: numberAttr(control, "min"), max: numberAttr(control, "max"),
      pattern: attr(control, "pattern") ?? undefined,
      minLength: numberAttr(control, "minlength"), maxLength: numberAttr(control, "maxlength"),
      rows: 1,
    };
  }

  /** One radio/checkbox as an option; `label` falls back to its value (upstream rule). */
  function buildOption(control, label) {
    const value = attr(control, "value");
    return {
      value: value ?? "on",
      label: label.length ? label : [{ text: value ?? attr(control, "name") ?? "" }],
      checked: control.hasAttribute("checked"),
      disabled: control.hasAttribute("disabled"),
    };
  }

  /** A fresh radio/checkbox group seeded with its first option. */
  function newGroup(control, option) {
    return {
      kind: "choice", name: attr(control, "name") ?? "", multi: inputType(control) === "checkbox",
      select: false, other: false, label: [], options: [option],
      required: control.hasAttribute("required"),
    };
  }

  /**
   * Set `other` once every option of a group is known: radio/checkbox groups of two or more
   * options that do not already offer an "Other…" option get a free-text answer.
   */
  function finalizeFields(fields) {
    for (const f of fields) {
      if (f.kind !== "choice" || f.select || f.options.length < 2) continue;
      f.other = !f.options.some(o => /^\s*other\b/i.test(Spans.spansText(o.label)));
    }
  }

  return {
    kindOf, groupKey, isArrayChoice, nameLabel,
    buildSelect, buildTextarea, buildTextInput, buildOption, newGroup, finalizeFields,
  };
});
