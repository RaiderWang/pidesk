/**
 * test/form-draft.test.mjs — the data → draft reverse used by the captured replay
 * (test/helpers/form-draft.mjs) must round-trip through AskFormAnswer.buildData.
 *
 * Run: node --test test/form-draft.test.mjs
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { parseHtmlDoc } from './helpers/dom.mjs';
import { draftFromData } from './helpers/form-draft.mjs';

const require = createRequire(import.meta.url);
const Parse = require('../src/app/ask-form-parse.js');
const Answer = require('../src/app/ask-form-answer.js');

const parse = (html) => Parse.parse(html, { parseHtml: parseHtmlDoc });
const roundTrip = (form, data) => Answer.buildData(form, draftFromData(form, data));

const RADIO = '<form><fieldset><legend>Colour</legend>'
  + '<label><input type="radio" name="c" value="Red"> Red</label>'
  + '<label><input type="radio" name="c" value="Green"> Green</label></fieldset></form>';
const CHECK = '<form><fieldset><legend>Features</legend>'
  + '<label><input type="checkbox" name="f" value="Auth"> Auth</label>'
  + '<label><input type="checkbox" name="f" value="Billing"> Billing</label></fieldset></form>';
const MIXED = '<form><label>Name <input type="text" name="n"></label>'
  + '<label>Port <input type="number" name="p" value="8080"></label>'
  + '<label>Pw <input type="password" name="pw"></label></form>';
const DECK = '<form><booldeck><card name="a"><p>A?</p></card><card name="b"><p>B?</p></card><card name="c"><p>C?</p></card></booldeck></form>';

describe('draftFromData', () => {
  it('round-trips a single choice, an unanswered one and an "Other" text', () => {
    const form = parse(RADIO);
    assert.deepEqual(roundTrip(form, { c: 'Green' }), { c: 'Green' });
    assert.deepEqual(roundTrip(form, {}), {});
    assert.deepEqual(roundTrip(form, { c: 'Teal' }), { c: 'Teal' });
  });

  it('round-trips a checkbox group with options and an Other entry', () => {
    const form = parse(CHECK);
    assert.deepEqual(roundTrip(form, { f: ['Auth'] }), { f: ['Auth'] });
    assert.deepEqual(roundTrip(form, { f: ['Auth', 'Custom'] }), { f: ['Auth', 'Custom'] });
    assert.deepEqual(roundTrip(form, { f: [] }), { f: [] });
  });

  it('round-trips text fields (numbers come back as the string that was typed)', () => {
    const form = parse(MIXED);
    assert.deepEqual(roundTrip(form, { n: 'demo', p: '3000', pw: 'dummy-pw-123' }), { n: 'demo', p: '3000', pw: 'dummy-pw-123' });
  });

  it('round-trips <booldeck> verdicts; a missing card is skipped (not false)', () => {
    const form = parse(DECK);
    assert.deepEqual(roundTrip(form, { a: true, b: false }), { a: true, b: false });
    assert.deepEqual(roundTrip(form, {}), {});
  });

  it('rejects data the form could never have produced', () => {
    assert.throws(() => draftFromData(parse(RADIO), { nope: 'x' }), /not a field or card/);
    assert.throws(() => draftFromData(parse(CHECK), { f: ['x', 'y'] }), /not options/);
    assert.throws(() => draftFromData(parse(DECK), { a: 'yes' }), /not a boolean/);
  });
});
