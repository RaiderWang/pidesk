/**
 * test/ask-result-mask.test.mjs — app/ask-result-mask.js (passwords in the ask tool log).
 *
 * Run: node --test test/ask-result-mask.test.mjs
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const M = require('../src/app/ask-result-mask.js');

const pw = (name) => ({ kind: 'text', type: 'password', name });
const bubble = (fields) => ({ kind: 'ask', mode: 'form', form: { fields } });

describe('passwordNames', () => {
  it('reads the password fields of the newest form bubble only', () => {
    const msgs = [
      bubble([pw('old')]),
      { kind: 'ask', mode: 'select' },
      bubble([{ kind: 'text', type: 'text', name: 'user' }, pw('secret'), pw('secret'), pw('')]),
    ];
    assert.deepEqual(M.passwordNames(msgs), ['secret']);
  });

  it('prefers the still-open bubble over a newer-looking closed one, and falls back to the newest', () => {
    const open = { ...bubble([pw('now')]), closed: false };
    const closedOlder = { ...bubble([pw('before')]), closed: true };
    assert.deepEqual(M.passwordNames([closedOlder, open]), ['now']);
    assert.deepEqual(M.passwordNames([open, closedOlder]), ['now'], 'open wins regardless of order');
    assert.deepEqual(M.passwordNames([{ ...bubble([pw('a')]), closed: true }, closedOlder]), ['before'], 'all closed: newest (can only over-mask)');
  });

  it('is empty without a form bubble', () => {
    assert.deepEqual(M.passwordNames([]), []);
    assert.deepEqual(M.passwordNames(undefined), []);
    assert.deepEqual(M.passwordNames([{ kind: 'ask', mode: 'select' }]), []);
  });
});

describe('maskText', () => {
  const echoed = 'User answers:\n{\n  "user": "alice",\n  "secret": "dummy-pw-123"\n}';

  it('masks the value of a password name and nothing else', () => {
    const out = M.maskText(echoed, ['secret']);
    assert.equal(out.includes('dummy-pw-123'), false);
    assert.ok(out.includes(`"secret": "${M.MASK}"`));
    assert.ok(out.includes('"user": "alice"'));
  });

  it('handles escaped quotes, regex metacharacters in names and compact JSON', () => {
    assert.equal(M.maskText('{"pw":"a\\"b\\\\c"}', ['pw']), `{"pw":"${M.MASK}"}`);
    assert.equal(M.maskText('{"p.w(1)":"x","pxw(1)":"y"}', ['p.w(1)']), `{"p.w(1)":"${M.MASK}","pxw(1)":"y"}`);
  });

  it('leaves an empty value (optional password left blank) visible as empty', () => {
    assert.equal(M.maskText('{"secret": ""}', ['secret']), '{"secret": ""}');
  });

  it('masks every occurrence (details echo and result text)', () => {
    const out = M.maskText('{"s":"one"} then {"s":"two"}', ['s']);
    assert.equal(out.includes('one') || out.includes('two'), false);
  });

  it('leaves text alone without names or text', () => {
    assert.equal(M.maskText(echoed, []), echoed);
    assert.equal(M.maskText(echoed, undefined), echoed);
    assert.equal(M.maskText(undefined, ['secret']), undefined);
  });
});
