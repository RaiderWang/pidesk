/**
 * test/ask-form-answer.test.mjs
 *
 * AskFormAnswer: draft → validation → `data` for an omp 19.x `ask` form.
 * The data rules mirror omp's `parseFormDialogResponse` (see the module header).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parseHtmlDoc } from './helpers/dom.mjs';

const require = createRequire(import.meta.url);
const P = require('../src/app/ask-form-parse.js');
const A = require('../src/app/ask-form-answer.js');
const M = require('../src/app/ask-model.js');
const AA = require('../src/app/ask-answer.js');
const HERE = dirname(fileURLToPath(import.meta.url));
const FORMS = JSON.parse(readFileSync(join(HERE, 'fixtures/ask-form-19.7.json'), 'utf-8')).forms;

const parse = (html) => P.parse(html, { parseHtml: parseHtmlDoc });
const idx = (form, name) => form.fields.findIndex(f => f.name === name);
const withDraft = (form, mutate) => { const d = A.defaultDraft(form); mutate(d, form); return d; };

describe('defaultDraft', () => {
  it('mirrors omp defaultFormData: preselected options, prefilled text, no hidden', () => {
    const f = parse(FORMS.mixed);
    const d = A.defaultDraft(f);
    assert.equal(d.values[idx(f, 'env')], '', 'placeholder option is the first enabled → selected');
    assert.equal(d.values[idx(f, 'replicas')], '2');
    assert.equal(d.values[idx(f, 'notes')], '');
    assert.deepEqual(A.buildData(f, d), { env: '', replicas: '2', notes: '', token: '' });
    assert.ok(!('ticket' in A.buildData(f, d)), 'hidden is not echoed');
  });

  it('array choice starts with its checked options, single with its checked one or null', () => {
    const cb = parse(FORMS.checkbox);
    assert.deepEqual(A.defaultDraft(cb).values[0], ['cache']);
    const radio = parse('<form><label><input type="radio" name="r" value="a"> A</label><label><input type="radio" name="r" value="b"> B</label></form>');
    assert.equal(A.defaultDraft(radio).values[0], null);
    assert.deepEqual(A.defaultDraft(radio).others[0], { active: false, text: '' });
  });
});

describe('buildData — value shapes', () => {
  it('single choice → string; nothing chosen → key omitted', () => {
    const f = parse(FORMS.radio);
    assert.deepEqual(A.buildData(f, A.defaultDraft(f)), { db: 'pg' });
    assert.deepEqual(A.buildData(f, withDraft(f, d => { d.values[0] = null; })), {});
  });

  it('checkbox group → string[] (empty → [])', () => {
    const f = parse(FORMS.checkbox);
    assert.deepEqual(A.buildData(f, A.defaultDraft(f)), { feat: ['cache'] });
    assert.deepEqual(A.buildData(f, withDraft(f, d => { d.values[0] = []; })), { feat: [] });
  });

  it('a lone checkbox submits a string, not an array', () => {
    const f = parse('<form><label><input type="checkbox" name="agree" value="yes"> OK</label></form>');
    assert.deepEqual(A.buildData(f, withDraft(f, d => { d.values[0] = 'yes'; })), { agree: 'yes' });
    assert.deepEqual(A.buildData(f, A.defaultDraft(f)), {});
  });

  it('select multiple with 2+ options → array; with exactly 1 option → string', () => {
    const two = parse('<form><select name="s" multiple><option>A</option><option>B</option></select></form>');
    assert.deepEqual(A.buildData(two, withDraft(two, d => { d.values[0] = ['A']; })), { s: ['A'] });
    const one = parse('<form><select name="s" multiple><option>A</option></select></form>');
    assert.deepEqual(A.buildData(one, withDraft(one, d => { d.values[0] = 'A'; })), { s: 'A' });
  });

  it('disabled options and values that are not offered are never submitted', () => {
    const f = parse('<form><label><input type="checkbox" name="c" value="a"> A</label><label><input type="checkbox" name="c" value="b" disabled> B</label></form>');
    const d = withDraft(f, x => { x.values[0] = ['a', 'b', 'ghost']; });
    assert.deepEqual(A.buildData(f, d), { c: ['a'] });
  });

  it('text always submits a string (numbers stay strings — omp converts)', () => {
    const f = parse('<form><input type="number" name="n" value="3"></form>');
    assert.deepEqual(A.buildData(f, A.defaultDraft(f)), { n: '3' });
  });

  it('same name across fields: the last defined value wins; hidden never overrides', () => {
    const f = parse('<form><input type="hidden" name="x" value="h"><input name="x"><label><input type="radio" name="x" value="r1"> R1</label><label><input type="radio" name="x" value="r2"> R2</label></form>');
    const d = withDraft(f, (dd, ff) => { dd.values[0] = 'typed'; dd.values[1] = null; });
    assert.deepEqual(A.buildData(f, d), { x: 'typed' });
    const d2 = withDraft(f, (dd) => { dd.values[0] = 'typed'; dd.values[1] = 'r2'; });
    assert.deepEqual(A.buildData(f, d2), { x: 'r2' });
  });
});

describe('buildData — "Other" free text', () => {
  const radio = () => parse(FORMS.radio);

  it('single: active Other replaces the preset with the trimmed text', () => {
    const f = radio();
    const d = withDraft(f, x => { x.values[0] = null; x.others[0] = { active: true, text: '  Oracle  ' }; });
    assert.deepEqual(A.buildData(f, d), { db: 'Oracle' });
  });

  it('single: Other active but blank → unanswered (omitted), required → error', () => {
    const f = radio();
    const d = withDraft(f, x => { x.values[0] = null; x.others[0] = { active: true, text: '   ' }; });
    assert.deepEqual(A.buildData(f, d), {});
    const req = parse('<form><label><input type="radio" name="r" value="a" required> A</label><label><input type="radio" name="r" value="b"> B</label></form>');
    const dr = withDraft(req, x => { x.values[0] = null; x.others[0] = { active: true, text: '' }; });
    assert.deepEqual(A.validate(req, dr), { 0: { code: 'required' } });
  });

  it('array: Other text joins the checked presets; a duplicate is dropped (omp rejects repeats)', () => {
    const f = parse(FORMS.checkbox);
    const d = withDraft(f, x => { x.others[0] = { active: true, text: 'Search' }; });
    assert.deepEqual(A.buildData(f, d), { feat: ['cache', 'Search'] });
    const dup = withDraft(f, x => { x.others[0] = { active: true, text: ' cache ' }; });
    assert.deepEqual(A.buildData(f, dup), { feat: ['cache'] });
    const inactive = withDraft(f, x => { x.others[0] = { active: false, text: 'ignored' }; });
    assert.deepEqual(A.buildData(f, inactive), { feat: ['cache'] });
  });

  it('a group without `other` ignores Other drafts', () => {
    const f = parse('<form><select name="s"><option>A</option><option>B</option></select></form>');
    const d = withDraft(f, x => { x.others[0] = { active: true, text: 'zzz' }; });
    assert.deepEqual(A.buildData(f, d), { s: 'A' });
  });

  it('Other text equal to a disabled option value is a validation error', () => {
    const f = parse('<form><label><input type="radio" name="r" value="a"> A</label><label><input type="radio" name="r" value="dead" disabled> D</label></form>');
    const d = withDraft(f, x => { x.values[0] = null; x.others[0] = { active: true, text: 'dead' }; });
    assert.deepEqual(A.validate(f, d), { 0: { code: 'otherInvalid' } });
  });
});

describe('validate — ports omp fieldError as structured codes', () => {
  const one = (html, set) => { const f = parse(`<form>${html}</form>`); return A.validate(f, withDraft(f, set)); };

  it('required text / choice / array', () => {
    assert.deepEqual(one('<input name="a" required>', () => {}), { 0: { code: 'required' } });
    assert.deepEqual(one('<input name="a" required>', d => { d.values[0] = '  '; }), { 0: { code: 'required' } });
    assert.deepEqual(one('<input name="a" required>', d => { d.values[0] = 'x'; }), {});
    assert.deepEqual(one('<label><input type="radio" name="r" value="a" required> A</label><label><input type="radio" name="r" value="b"> B</label>', () => {}), { 0: { code: 'required' } });
    assert.deepEqual(one('<label><input type="checkbox" name="c" value="a" required> A</label><label><input type="checkbox" name="c" value="b"> B</label>', () => {}), { 0: { code: 'selectOne' } });
  });

  it('a required select left on its empty placeholder is unanswered (client-side HTML rule)', () => {
    const f = parse(FORMS.mixed);
    assert.deepEqual(A.validate(f, A.defaultDraft(f)), { [idx(f, 'env')]: { code: 'required' } });
    const ok = withDraft(f, d => { d.values[idx(f, 'env')] = 'dev'; });
    assert.deepEqual(A.validate(f, ok), {});
  });

  it('number: shape, min, max', () => {
    const html = '<input type="number" name="n" min="1" max="5">';
    assert.deepEqual(one(html, d => { d.values[0] = 'abc'; }), { 0: { code: 'number' } });
    assert.deepEqual(one(html, d => { d.values[0] = '0'; }), { 0: { code: 'min', params: { min: 1 } } });
    assert.deepEqual(one(html, d => { d.values[0] = '6'; }), { 0: { code: 'max', params: { max: 5 } } });
    assert.deepEqual(one(html, d => { d.values[0] = '3'; }), {});
  });

  it('minlength / maxlength / email / url / pattern', () => {
    assert.deepEqual(one('<input name="a" minlength="3">', d => { d.values[0] = 'ab'; }), { 0: { code: 'minLength', params: { n: 3 } } });
    assert.deepEqual(one('<input name="a" maxlength="2">', d => { d.values[0] = 'abc'; }), { 0: { code: 'maxLength', params: { n: 2 } } });
    assert.deepEqual(one('<input type="email" name="a">', d => { d.values[0] = 'nope'; }), { 0: { code: 'email' } });
    assert.deepEqual(one('<input type="email" name="a">', d => { d.values[0] = 'a@b.co'; }), {});
    assert.deepEqual(one('<input type="url" name="a">', d => { d.values[0] = 'not a url'; }), { 0: { code: 'url' } });
    assert.deepEqual(one('<input type="url" name="a">', d => { d.values[0] = 'https://x.dev'; }), {});
    assert.deepEqual(one('<input name="a" pattern="[a-z]+">', d => { d.values[0] = 'ABC'; }), { 0: { code: 'pattern', params: { pattern: '[a-z]+' } } });
    assert.deepEqual(one('<input name="a" pattern="[a-z]+">', d => { d.values[0] = 'abc'; }), {});
  });

  it('pattern is anchored; an invalid pattern is ignored; empty optional text is fine', () => {
    assert.deepEqual(one('<input name="a" pattern="[a-z]+">', d => { d.values[0] = 'abc1'; }), { 0: { code: 'pattern', params: { pattern: '[a-z]+' } } });
    assert.deepEqual(one('<input name="a" pattern="([">', d => { d.values[0] = 'anything'; }), {});
    assert.deepEqual(one('<input type="email" name="a">', () => {}), {});
  });

  it('long patterns are truncated in params', () => {
    const long = 'a'.repeat(60);
    const err = one(`<input name="a" pattern="${long}">`, d => { d.values[0] = 'b'; });
    assert.equal(err[0].params.pattern.length, 40);
  });
});

describe('summarize — structured and masked', () => {
  it('uses option labels, the question from label/section, and flags empties', () => {
    const f = parse(FORMS.mixed);
    const d = withDraft(f, x => { x.values[idx(f, 'env')] = 'prod'; x.values[idx(f, 'notes')] = 'hello'; });
    const s = A.summarize(f, d);
    const by = Object.fromEntries(s.map(e => [e.label, e]));
    assert.deepEqual(by.Environment.values, ['Production']);
    assert.equal(by.Notes.values[0], 'hello');
    assert.equal(by.Replicas.empty, false);
  });

  it('password values never appear in the summary', () => {
    const f = parse(FORMS.mixed);
    const d = withDraft(f, x => { x.values[idx(f, 'token')] = 's3cret!'; });
    const s = A.summarize(f, d);
    const tok = s.find(e => e.masked);
    assert.ok(tok);
    assert.deepEqual(tok.values, []);
    assert.ok(!JSON.stringify(s).includes('s3cret'));
  });

  it('marks unanswered fields empty', () => {
    const f = parse(FORMS.radio);
    const d = withDraft(f, x => { x.values[0] = null; });
    assert.deepEqual(A.summarize(f, d).map(e => e.empty), [true]);
  });
});

describe('planForm / AskAnswer.planAnswer (form mode)', () => {
  const bubbleOf = (form) => M.buildFromForm({ id: 'f1', timeout: 30000 }, form, '10:00');

  it('submit → data frame, pending, masked summary only (no raw data in the patch)', () => {
    const f = parse(FORMS.mixed);
    const b = bubbleOf(f);
    const d = withDraft(f, x => { x.values[idx(f, 'env')] = 'dev'; x.values[idx(f, 'token')] = 's3cret!'; });
    const plan = AA.planAnswer(b, { formDraft: d });
    assert.deepEqual(plan.frames, [{ data: { env: 'dev', replicas: '2', notes: '', token: 's3cret!' } }]);
    assert.equal(plan.handshake, null);
    assert.equal(plan.patch.state, 'pending');
    assert.ok(!JSON.stringify(plan.patch).includes('s3cret'), 'patch holds no plaintext');
    assert.ok(Array.isArray(plan.patch.summary));
  });

  it('refuses an invalid draft (null → nothing is sent)', () => {
    const f = parse(FORMS.mixed);
    assert.equal(AA.planAnswer(bubbleOf(f), { formDraft: A.defaultDraft(f) }), null);
  });

  it('cancel → cancelled frame; non-open bubbles and foreign payloads are ignored', () => {
    const f = parse(FORMS.radio);
    const b = bubbleOf(f);
    assert.deepEqual(AA.planAnswer(b, { cancelled: true }).frames, [{ cancelled: true }]);
    assert.equal(AA.planAnswer({ ...b, state: 'answered' }, { formDraft: A.defaultDraft(f) }), null);
    assert.equal(AA.planAnswer(b, { value: 'pg' }), null);
    assert.equal(AA.planAnswer(b, { text: 'x' }), null);
  });

  it('a cards-only form submits an empty data object (every card skipped)', () => {
    const f = parse(FORMS.deck);
    const plan = AA.planAnswer(bubbleOf(f), { formDraft: A.defaultDraft(f) });
    assert.deepEqual(plan.frames, [{ data: {} }]);
  });
});

describe('<booldeck> cards in the draft', () => {
  const bubbleOf = (form) => M.buildFromForm({ id: 'f1', timeout: 30000 }, form, '10:00');

  it('defaultDraft starts every card skipped; buildData adds the answered ones as booleans', () => {
    const f = parse(FORMS.deck);
    assert.deepEqual(A.defaultDraft(f).cards, { 0: null, 1: null });
    const d = withDraft(f, (x) => { x.cards[0] = true; x.cards[1] = false; });
    assert.deepEqual(A.buildData(f, d), { go1: true, go2: false });
    d.cards[1] = null;
    assert.deepEqual(A.buildData(f, d), { go1: true }, 'skipped → key omitted, never null');
  });

  it('a draft without `cards` (older shape) still builds, validates and summarises', () => {
    const f = parse(FORMS.deckMixed);
    const d = { values: { 0: 'x' }, others: {} };
    assert.deepEqual(A.buildData(f, d), { notes: 'x' });
    assert.deepEqual(A.validate(f, d), {});
    assert.equal(A.summarize(f, d).length, 2);
  });

  it('cards never block a submit; the summary lists fields first, then flagged card rows', () => {
    const f = parse(FORMS.deckMixed);
    const d = withDraft(f, (x) => { x.cards[0] = true; x.values[0] = 'hi'; });
    assert.deepEqual(A.validate(f, d), {});
    const rows = A.summarize(f, d);
    assert.equal(rows[0].card, undefined);
    assert.deepEqual(rows[1], { label: 'Deploy?', values: ['Yes'], masked: false, empty: false, card: true });
  });

  it('planForm sends the verdicts once and keeps them out of nothing but the structured summary', () => {
    const f = parse(FORMS.deck);
    const d = withDraft(f, (x) => { x.cards[0] = true; });
    const plan = AA.planAnswer(bubbleOf(f), { formDraft: d });
    assert.deepEqual(plan.frames, [{ data: { go1: true } }]);
    assert.deepEqual(plan.patch.summary.map(r => [r.label, r.empty]), [['Deploy to staging?', false], ['Run the migration?', true]]);
  });
});
