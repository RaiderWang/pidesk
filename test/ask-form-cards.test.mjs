/**
 * test/ask-form-cards.test.mjs
 *
 * AskFormCards: the `<booldeck>` part of an ask form's draft → data → summary. A card answers
 * `true`/`false` under its name; a skipped card is omitted (omp rejects `null`).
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
const C = require('../src/app/ask-form-cards.js');
const HERE = dirname(fileURLToPath(import.meta.url));
const FORMS = JSON.parse(readFileSync(join(HERE, 'fixtures/ask-form-19.7.json'), 'utf-8')).forms;

const parse = (html) => P.parse(html, { parseHtml: parseHtmlDoc });
const draft = (cards) => ({ values: {}, others: {}, cards });

describe('AskFormCards.cardQuestion', () => {
  it('first non-empty text block', () => {
    assert.equal(C.cardQuestion(parse(FORMS.deck).cards[0]), 'Deploy to staging?');
  });

  it('no text → first image alt that is not empty (an empty-alt picture never short-circuits)', () => {
    assert.equal(C.cardQuestion(parse(FORMS.deckAlt).cards[0]), 'Ship the new logo');
  });

  it('a whitespace-only alt is no question either (AST not built from a DOM)', () => {
    const card = { name: 'c', yes: 'Yes', no: 'No', blocks: [{ kind: 'image', src: 'x', alt: '   ' }, { kind: 'svg', alt: ' Real\n question ' }] };
    assert.equal(C.cardQuestion(card), 'Real question');
    assert.equal(C.cardQuestion({ ...card, blocks: [{ kind: 'image', src: 'x', alt: '  ' }] }), 'c');
  });

  it('nothing to ask with → the card name', () => {
    const card = parse('<form><booldeck><card name="bare"></card></booldeck></form>').cards[0];
    assert.equal(C.cardQuestion(card), 'bare');
  });
});

describe('AskFormCards — draft, data and summary', () => {
  it('defaultCards: every named card starts skipped; unnamed cards are not part of the draft', () => {
    const f = parse('<form><booldeck><card name="a">A?</card><card>no name</card><card name="b">B?</card></booldeck></form>');
    assert.deepEqual(C.defaultCards(f), { 0: null, 2: null });
    assert.deepEqual(C.named(f).map(x => x.i), [0, 2]);
  });

  it('cardData: true/false under the card name, a skipped card is omitted (never null)', () => {
    const f = parse(FORMS.deck);
    assert.deepEqual(C.cardData(f, draft({ 0: true, 1: false })), { go1: true, go2: false });
    assert.deepEqual(C.cardData(f, draft({ 0: true, 1: null })), { go1: true });
    const none = C.cardData(f, draft({ 0: null, 1: null }));
    assert.deepEqual(none, {});
    assert.ok(!Object.values(C.cardData(f, draft({ 0: false, 1: null }))).includes(null));
  });

  it('cardData tolerates a draft without `cards` and ignores unnamed cards and junk values', () => {
    const f = parse('<form><booldeck><card name="a">A?</card><card>no name</card></booldeck></form>');
    assert.deepEqual(C.cardData(f, { values: {}, others: {} }), {});
    assert.deepEqual(C.cardData(f, undefined), {});
    assert.deepEqual(C.cardData(f, draft({ 0: 'yes', 1: true })), {}, 'non-boolean skipped; unnamed never sent');
  });

  it('allSkipped looks at named cards only', () => {
    const f = parse(FORMS.deck);
    assert.equal(C.allSkipped(f, draft({ 0: null, 1: null })), true);
    assert.equal(C.allSkipped(f, draft({ 0: null, 1: false })), false);
    assert.equal(C.allSkipped(f, { values: {}, others: {} }), true);
  });

  it('cardSummary: a flagged row per named card with the side label picked, structured and unlocalised', () => {
    const f = parse(FORMS.deck);
    assert.deepEqual(C.cardSummary(f, draft({ 0: true, 1: null })), [
      { label: 'Deploy to staging?', values: ['Ship it'], masked: false, empty: false, card: true },
      { label: 'Run the migration?', values: [], masked: false, empty: true, card: true },
    ]);
    assert.deepEqual(C.cardSummary(f, draft({ 0: false, 1: false })).map(r => r.values), [['Hold'], ['Hold']]);
  });

  it('cardSummary skips unnamed cards', () => {
    const f = parse('<form><booldeck><card>no name</card><card name="a">A?</card></booldeck></form>');
    assert.deepEqual(C.cardSummary(f, draft({ 1: true })).map(r => r.label), ['A?']);
  });
});
