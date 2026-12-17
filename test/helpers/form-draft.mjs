/**
 * test/helpers/form-draft.mjs
 *
 * Reverse of AskFormAnswer.buildData for the captured-session replay: rebuild the
 * draft a user would have produced from the `data` recorded in an
 * `extension_ui_response`, so the replay can drive the real UI path
 * (`answerAsk(id, { formDraft })` → validate → buildData → frame) and compare the
 * frame with the recording.
 *
 *   draftFromData(form, data) → draft
 *
 * Throws when `data` cannot be produced by any draft of `form` (an unknown name, a
 * value that is neither an option nor a typed "Other") — that is a parser/answer
 * mismatch worth failing the replay for.
 */

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Answer = require('../../src/app/ask-form-answer.js');
const F = require('../../src/app/ask-form-fields.js');

export function draftFromData(form, data) {
  const known = new Set([...form.fields.map(f => f.name), ...form.cards.filter(c => c.name).map(c => c.name)]);
  for (const key of Object.keys(data)) {
    if (!known.has(key)) throw new Error(`recorded data key "${key}" is not a field or card of the parsed form`);
  }
  const draft = Answer.defaultDraft(form);
  form.fields.forEach((f, i) => {
    const has = Object.prototype.hasOwnProperty.call(data, f.name);
    if (f.kind === 'text') { draft.values[i] = has ? String(data[f.name]) : ''; return; }
    const array = F.isArrayChoice(f);
    const given = has ? (Array.isArray(data[f.name]) ? data[f.name] : [data[f.name]]).map(String) : [];
    const options = new Set(f.options.map(o => o.value));
    const picked = given.filter(v => options.has(v));
    const typed = given.filter(v => !options.has(v));
    if (typed.length > 1 || (typed.length === 1 && !f.other)) {
      throw new Error(`recorded value(s) ${JSON.stringify(typed)} of "${f.name}" are not options and the field has no "Other"`);
    }
    draft.values[i] = array ? picked : (picked[0] ?? null);
    if (f.other) draft.others[i] = typed.length === 1 ? { active: true, text: typed[0] } : { active: false, text: '' };
  });
  form.cards.forEach((c, i) => {
    if (!c.name) return;
    if (!Object.prototype.hasOwnProperty.call(data, c.name)) { draft.cards[i] = null; return; }
    if (typeof data[c.name] !== 'boolean') throw new Error(`recorded verdict of card "${c.name}" is not a boolean`);
    draft.cards[i] = data[c.name];
  });
  return draft;
}
