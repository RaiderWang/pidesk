import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { tail } = require('../src/app/quickbar-thought.js');

describe('tail', () => {
  it('returns "" for nullish, non-string and blank input', () => {
    assert.equal(tail(undefined), '');
    assert.equal(tail(null), '');
    assert.equal(tail(42), '');
    assert.equal(tail(''), '');
    assert.equal(tail('  \n\n \t '), '');
  });

  it('keeps only the last paragraph and folds its newlines into spaces', () => {
    assert.equal(tail('first idea\n\nsecond line\nthird line'), 'second line third line');
  });

  it('falls back to the previous paragraph while the newest is only scaffolding', () => {
    assert.equal(tail('Checking the host.\n\n```'), 'Checking the host.');
    assert.equal(tail('Checking the host.\n\n- '), 'Checking the host.');
    assert.equal(tail('Checking the host.\n\n---'), 'Checking the host.');
    assert.equal(tail('Checking the host.\n\n```js\n\n'), 'Checking the host.');
  });

  it('hides a marker that is typed but not yet followed by its space', () => {
    for (const bare of ['##', '###', '-', '*', '+', '1.', '2)', '>']) {
      assert.equal(tail(`Checking the host.\n\n${bare}`), 'Checking the host.', bare);
    }
  });

  it('returns "" for a non-positive max instead of the whole line', () => {
    assert.equal(tail('some words', 0), '');
    assert.equal(tail('some words', -5), '');
    assert.equal(tail('some words', NaN), '');
  });

  it('strips markdown markers', () => {
    assert.equal(tail('## **Plan** the `fix`'), 'Plan the fix');
    assert.equal(tail('> quoted words'), 'quoted words');
    assert.equal(tail('1. step one\n2. step two'), 'step one step two');
    assert.equal(tail('see [the docs](https://x.test/a_b) now'), 'see the docs now');
    assert.equal(tail('```js\nlet a = 1;\n```'), 'let a = 1;');
  });

  it('leaves underscores alone so identifiers survive', () => {
    assert.equal(tail('call read_file_chunk next'), 'call read_file_chunk next');
  });

  it('normalizes CRLF paragraph breaks', () => {
    assert.equal(tail('one\r\n\r\ntwo'), 'two');
  });

  it('keeps the END of an overlong line, capped at max code points', () => {
    const long = Array.from({ length: 500 }, (_, i) => String(i % 10)).join('');
    const out = tail(long, 100);
    assert.equal(out.length, 100);
    assert.equal(out, long.slice(-100));
  });

  it('handles a huge unbroken thought by looking only at its tail', () => {
    const huge = 'a'.repeat(200_000) + ' the newest words';
    const out = tail(huge);
    assert.equal(Array.from(out).length, 240);
    assert.ok(out.endsWith('the newest words'));
  });

  it('counts CJK and emoji by code point, never splitting a pair', () => {
    const text = '思'.repeat(300) + '🙂'.repeat(10);
    const out = tail(text, 50);
    assert.equal(Array.from(out).length, 50);
    assert.ok(out.endsWith('🙂'.repeat(10)));
    assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(out));
  });

  it('drops a surrogate half orphaned by the window cut', () => {
    // 1201 UTF-16 units; the 1024-unit window starts at index 177, which is
    // the low half of an emoji (pairs start on even indexes).
    const text = '🙂'.repeat(600) + 'x';
    const out = tail(text, 240);
    assert.equal(Array.from(out).length, 240);
    assert.equal(out, '🙂'.repeat(239) + 'x');
  });
});
