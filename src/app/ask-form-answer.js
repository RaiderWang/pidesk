/* ═════════════════════════════════════════════════════════════════════
   ask-form-answer.js — pure logic: draft → validation → `data` for an omp
   19.x `ask` form (`extension_ui_response { data }`).

   Draft (lives in React state only, never in a bubble or snapshot)
     { values: { [fieldIdx]: string | string[] | null },   // text: string; array choice: string[];
                                                            // single choice: option value or null
       others: { [fieldIdx]: { active, text } },            // only fields with `other`
       cards:  { [cardIdx]: true | false | null } }         // <booldeck> verdicts (ask-form-cards.js)
   Keys are indexes into `form.fields` / `form.cards` (not names) so same-named fields never clash.

   What omp's `parseFormDialogResponse` accepts (and so what buildData emits)
     - only declared control names (hidden inputs are NOT echoed: omp merges them itself);
     - array choice (`multi && options > 1`) → string[] ([] when nothing is checked),
       every other choice → one string, omitted when nothing is chosen;
     - text → string (numbers too: omp converts); disabled options never;
     - a free-text "Other" entry joins/replaces the choice and must not duplicate an option.
   omp does NOT check required/min/max/pattern on RPC submits, so validate() does.
   No user-facing copy here: errors are `{ code, params }`, summaries are structured.
   ═════════════════════════════════════════════════════════════════════ */

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./ask-form-spans.js"), require("./ask-form-fields.js"), require("./ask-form-cards.js"));
  } else {
    root.AskFormAnswer = factory(root.AskFormSpans, root.AskFormFields, root.AskFormCards);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (Spans, F, Cards) {
  "use strict";

  const isText = (f) => f.kind === "text";
  const enabled = (f) => f.options.filter(o => !o.disabled);
  const otherOf = (f, i, draft) => (f.other && draft.others?.[i]?.active ? String(draft.others[i].text ?? "").trim() : "");
  const otherActive = (f, i, draft) => Boolean(f.other && draft.others?.[i]?.active);

  /** The draft a fresh form starts from (preselected options, prefilled text) — omp's `defaultFormData`. */
  function defaultDraft(form) {
    const values = {};
    const others = {};
    form.fields.forEach((f, i) => {
      if (isText(f)) { values[i] = f.value; return; }
      const checked = f.options.filter(o => o.checked && !o.disabled).map(o => o.value);
      values[i] = F.isArrayChoice(f) ? checked : (checked[0] ?? null);
      if (f.other) others[i] = { active: false, text: "" };
    });
    return { values, others, cards: Cards.defaultCards(form) };
  }

  /** Submitted value of field `i`, or undefined when it contributes nothing (omp's `choiceValue`/`textValue`). */
  function fieldValue(f, i, draft) {
    const raw = draft.values?.[i];
    if (isText(f)) return typeof raw === "string" ? raw : "";
    const allowed = new Set(enabled(f).map(o => o.value));
    const other = otherOf(f, i, draft);
    if (F.isArrayChoice(f)) {
      const out = [...new Set((Array.isArray(raw) ? raw : []).filter(v => allowed.has(v)))];
      if (other && !out.includes(other)) out.push(other);
      return out;
    }
    if (otherActive(f, i, draft)) return other || undefined;
    return typeof raw === "string" && allowed.has(raw) ? raw : undefined;
  }

  /** `data` for `extension_ui_response`: named fields only; same name → the last defined value wins. */
  function buildData(form, draft) {
    const entries = new Map();
    form.fields.forEach((f, i) => {
      const v = fieldValue(f, i, draft);
      if (f.name && v !== undefined) entries.set(f.name, v);
    });
    return { ...Object.fromEntries(entries), ...Cards.cardData(form, draft) };
  }

  function compilePattern(pattern) {
    for (const flags of ["v", "u"]) {
      try { return new RegExp(`^(?:${pattern})$`, flags); } catch { /* try the next flag set */ }
    }
    return null; // an invalid pattern is ignored, as omp does
  }

  function validUrl(text) {
    try { return Boolean(new URL(text)); } catch { return false; }
  }

  /** Port of omp's `fieldError`: `{ code, params? }` or null. */
  function fieldError(f, i, draft, value) {
    if (!isText(f)) {
      const array = F.isArrayChoice(f);
      const empty = value === undefined || (Array.isArray(value) && value.length === 0);
      // A single select whose chosen option is the empty placeholder counts as unanswered (HTML rule).
      const placeholder = f.select && !f.multi && value === "";
      if (f.required && (empty || placeholder)) return { code: array ? "selectOne" : "required" };
      const typed = otherOf(f, i, draft);
      if (typed && f.options.some(o => o.disabled && o.value === typed)) return { code: "otherInvalid" };
      return null;
    }
    const text = String(value ?? "");
    if (text.trim() === "") return f.required ? { code: "required" } : null;
    if (f.type === "number" || f.type === "range") {
      const n = Number(text);
      if (!Number.isFinite(n)) return { code: "number" };
      if (f.min !== undefined && n < f.min) return { code: "min", params: { min: f.min } };
      if (f.max !== undefined && n > f.max) return { code: "max", params: { max: f.max } };
    }
    if (f.minLength !== undefined && text.length < f.minLength) return { code: "minLength", params: { n: f.minLength } };
    if (f.maxLength !== undefined && text.length > f.maxLength) return { code: "maxLength", params: { n: f.maxLength } };
    if (f.type === "email" && !/^[^\s@]+@[^\s@]+$/.test(text)) return { code: "email" };
    if (f.type === "url" && !validUrl(text)) return { code: "url" };
    if (f.pattern) {
      const re = compilePattern(f.pattern);
      if (re && !re.test(text)) {
        return { code: "pattern", params: { pattern: f.pattern.length > 40 ? `${f.pattern.slice(0, 39)}…` : f.pattern } };
      }
    }
    return null;
  }

  /** `{ [fieldIdx]: { code, params? } }` — empty object when the draft may be submitted. */
  function validate(form, draft) {
    const errors = {};
    form.fields.forEach((f, i) => {
      const err = fieldError(f, i, draft, fieldValue(f, i, draft));
      if (err) errors[i] = err;
    });
    return errors;
  }

  /** The question each field answers: own label, else the text block before it, else the section title, else name. */
  function questions(form) {
    const flat = (spans) => Spans.spansText(spans).replace(/\s+/g, " ").trim();
    const out = new Map();
    for (const section of form.sections) {
      const title = flat(section.title);
      let caption = "";
      for (const block of section.blocks) {
        if (block.kind === "field") {
          const f = block.field;
          const lone = f.kind === "choice" && f.options.length === 1 ? flat(f.options[0].label) : "";
          out.set(f, flat(f.label) || caption || title || lone || f.name);
          caption = "";
        } else {
          caption = block.kind === "text" ? flat(block.spans) : "";
        }
      }
    }
    return out;
  }

  /**
   * Read-only answer summary for the settled bubble. Structured (the UI localises):
   * `[{ label, values: string[], masked, empty }]`. Password fields never carry their value.
   */
  function summarize(form, draft) {
    const q = questions(form);
    const fieldRows = form.fields.map((f, i) => {
      const masked = isText(f) && f.type === "password";
      const v = fieldValue(f, i, draft);
      const list = v === undefined ? [] : (Array.isArray(v) ? v : [v]).map(String);
      const shown = isText(f) ? list : list.map(x => Spans.spansText(f.options.find(o => o.value === x)?.label) || x);
      const empty = shown.every(s => s === "");
      return { label: q.get(f) ?? f.name, values: masked ? [] : shown.filter(s => s !== ""), masked: masked && !empty, empty };
    });
    return [...fieldRows, ...Cards.cardSummary(form, draft)];
  }

  /**
   * Turn a user action on a `form` bubble into frames + bubble patch (see ask-answer.js).
   * `{ formDraft }` → submit (null while invalid); `{ cancelled: true }` → cancel.
   * The patch carries the masked summary only — the raw data is sent once, in `frames`.
   */
  function planForm(bubble, payload) {
    if (!bubble || bubble.mode !== "form" || !bubble.form || !payload) return null;
    if (payload.cancelled) {
      return { frames: [{ cancelled: true }], handshake: null, patch: { state: "cancelled", cancelled: true } };
    }
    const draft = payload.formDraft;
    if (!draft || Object.keys(validate(bubble.form, draft)).length > 0) return null;
    return {
      frames: [{ data: buildData(bubble.form, draft) }],
      handshake: null,
      // `pending`, not `answered`: omp rejects a malformed payload with a tool error, and
      // finalize() then turns the bubble cancelled instead of showing a false "answered".
      patch: { state: "pending", summary: summarize(bubble.form, draft) },
    };
  }

  return { defaultDraft, fieldValue, buildData, validate, summarize, questions, planForm };
});
