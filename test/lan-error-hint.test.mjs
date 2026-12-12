import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { LanErrorHint } from './helpers/shim.mjs';

const { shouldHint } = LanErrorHint;
const typo = 'Was there a typo in the url or port?';

describe('LanErrorHint.shouldHint', () => {
  it('hints on the Bun connection failure messages on macOS', () => {
    for (const message of [
      typo,
      'Unable to connect. Is the computer able to access the url?',
      'connect: No route to host',
      'connect EHOSTUNREACH 192.168.50.50:20128',
    ]) {
      assert.equal(shouldHint({ message, isMac: true }), true, message);
    }
  });

  it('matches case-insensitively', () => {
    assert.equal(shouldHint({ message: 'UNABLE TO CONNECT', isMac: true }), true);
    assert.equal(shouldHint({ message: 'ehostunreach', isMac: true }), true);
  });

  it('never hints off macOS', () => {
    assert.equal(shouldHint({ message: typo, isMac: false }), false);
    assert.equal(shouldHint({ message: typo }), false);
  });

  it('does not hint when an HTTP status proves the connection worked', () => {
    assert.equal(shouldHint({ message: typo, httpStatus: 502, isMac: true }), false);
    assert.equal(shouldHint({ message: typo, httpStatus: '401', isMac: true }), false);
  });

  it('ignores unrelated errors', () => {
    for (const message of ['401 Unauthorized', 'Rate limit exceeded', 'Cost cap reached', '']) {
      assert.equal(shouldHint({ message, isMac: true }), false, message);
    }
  });

  it('tolerates missing or non-string input', () => {
    assert.equal(shouldHint(undefined), false);
    assert.equal(shouldHint(null), false);
    assert.equal(shouldHint({ isMac: true }), false);
    assert.equal(shouldHint({ message: 42, isMac: true }), false);
    assert.equal(shouldHint({ message: { text: typo }, isMac: true }), false);
  });
});
