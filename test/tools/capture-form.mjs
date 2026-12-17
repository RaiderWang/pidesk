/**
 * test/tools/capture-form.mjs — answer policy for the `form` frames (omp >= 19.1)
 * that test/tools/capture-ask.mjs records.
 *
 * The form is parsed with the app's own AskFormParse (linkedom DOMParser) only to
 * find out WHICH fields/cards exist; the recorded inbound `html` and omp's own
 * verdict (`tool_execution_end.isError`, `details`) stay the ground truth — the
 * replay test re-derives the draft from the recorded `data` and compares.
 *
 * Tokens (consumed from the scenario `answers`, addressed by index, never by name,
 * because the model's `name`/`value` spelling is not under our control):
 *   form:cancel                 reply { cancelled: true }
 *   form:timeout                send nothing (omp's `ask.timeout` has to expire)
 *   field:N=opt:K[,K...]        choose option(s) K of field N (single → first K)
 *   field:N=other:TEXT          type TEXT into the field's automatic "Other"
 *   field:N=text:VALUE          text/textarea value
 *   deck:N=yes|no|skip          verdict of card N
 * Anything not overridden follows the auto policy (see autoDraft).
 */

import { createRequire } from "node:module";
import { parseHtmlDoc } from "../helpers/dom.mjs";

const require = createRequire(import.meta.url);
const Parse = require("../../src/app/ask-form-parse.js");
const Answer = require("../../src/app/ask-form-answer.js");
const F = require("../../src/app/ask-form-fields.js");

export const FAKE_PASSWORD = "dummy-pw-123";
export const isFormToken = (t) => typeof t === "string" && /^(form:|field:\d+=|deck:\d+=)/.test(t);

const TEXT_SAMPLES = { password: FAKE_PASSWORD, email: "dummy@example.com", url: "https://example.com", date: "2026-01-01" };

function autoText(f) {
  if (f.value) return f.value;
  if (f.type === "number" || f.type === "range") return String(f.min ?? 1);
  return TEXT_SAMPLES[f.type] ?? "sample";
}

/** The draft the auto policy builds: first option / two options / placeholder text / alternating cards. */
function autoDraft(form) {
  const draft = Answer.defaultDraft(form);
  form.fields.forEach((f, i) => {
    if (f.kind === "text") { draft.values[i] = autoText(f); return; }
    const on = f.options.filter(o => !o.disabled).map(o => o.value);
    if (F.isArrayChoice(f)) draft.values[i] = draft.values[i].length > 0 ? draft.values[i] : on.slice(0, 2);
    else draft.values[i] = draft.values[i] ?? on[0] ?? null;
  });
  Object.keys(draft.cards).forEach((k, n) => { draft.cards[k] = n % 2 === 0; });
  return draft;
}

function applyOverride(form, draft, token, notes) {
  const m = /^(field|deck):(\d+)=([\s\S]*)$/.exec(token);
  if (!m) return;
  const [, kind, idx, rest] = m;
  const i = Number(idx);
  if (kind === "deck") {
    if (!form.cards[i]) { notes.push(`no card ${i} for ${token}`); return; }
    draft.cards[i] = rest === "yes" ? true : rest === "no" ? false : null;
    return;
  }
  const f = form.fields[i];
  if (!f) { notes.push(`no field ${i} for ${token}`); return; }
  if (rest.startsWith("text:")) { draft.values[i] = rest.slice(5); return; }
  if (rest.startsWith("other:")) {
    draft.others[i] = { active: true, text: rest.slice(6) };
    return;
  }
  if (rest.startsWith("opt:")) {
    const values = f.options.filter(o => !o.disabled).map(o => o.value);
    const picked = rest.slice(4).split(",").map(k => values[Number(k)]).filter(v => v !== undefined);
    draft.values[i] = F.isArrayChoice(f) ? picked : (picked[0] ?? null);
    return;
  }
  notes.push(`unknown override ${token}`);
}

/** Structural summary of a form frame for the capture report. */
export function describeForm(ev) {
  const html = String(ev.html ?? "");
  const tags = {};
  for (const m of html.matchAll(/<([a-z][a-z0-9-]*)/gi)) tags[m[1].toLowerCase()] = (tags[m[1].toLowerCase()] ?? 0) + 1;
  return { htmlLength: html.length, timeout: ev.timeout, booldeck: tags.booldeck > 0, tags };
}

/**
 * Decide the reply to one `form` frame.
 * @returns {{ body: object | null, notes: string[] }} body null = send nothing (timeout scenario)
 */
export function planFormReply(ev, tokens = []) {
  const notes = [];
  if (tokens.includes("form:cancel")) return { body: { cancelled: true }, notes };
  if (tokens.includes("form:timeout")) return { body: null, notes: ["no reply sent (waiting for omp's ask.timeout)"] };
  let form;
  try {
    form = Parse.parse(String(ev.html ?? ""), { parseHtml: parseHtmlDoc });
  } catch (e) {
    return { body: { cancelled: true }, notes: [`PARSE FAILED (${e.message}) — cancelled`] };
  }
  if (!Parse.isAnswerable(form)) return { body: { cancelled: true }, notes: ["form has nothing to answer — cancelled"] };
  const draft = autoDraft(form);
  for (const t of tokens) applyOverride(form, draft, t, notes);
  const errors = Answer.validate(form, draft);
  if (Object.keys(errors).length > 0) notes.push(`client validation would block: ${JSON.stringify(errors)} (sent anyway)`);
  return { body: { data: Answer.buildData(form, draft) }, notes };
}
