import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { resolveTarget } = require('../src/app/quickbar-escalate.js');

const base = { fromTurn: true, sessionId: 'a', activeId: 'b', openIds: ['a', 'b'] };

describe('resolveTarget', () => {
  it('returns the turn session when another tab is active', () => {
    assert.equal(resolveTarget(base), 'a');
  });

  it('returns null for a freshly opened bar (no turn)', () => {
    assert.equal(resolveTarget({ ...base, fromTurn: false }), null);
    assert.equal(resolveTarget({ ...base, fromTurn: undefined }), null);
  });

  it('returns null when no session was recorded (new tab still opening)', () => {
    assert.equal(resolveTarget({ ...base, sessionId: null }), null);
  });

  it('returns null when the turn session is already active', () => {
    assert.equal(resolveTarget({ ...base, activeId: 'a' }), null);
  });

  it('returns null when the turn session tab was closed', () => {
    assert.equal(resolveTarget({ ...base, openIds: ['b'] }), null);
  });

  it('tolerates missing arguments', () => {
    assert.equal(resolveTarget(), null);
    assert.equal(resolveTarget({ fromTurn: true, sessionId: 'a' }), null);
  });
});
