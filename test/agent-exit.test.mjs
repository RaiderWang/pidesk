/**
 * test/agent-exit.test.mjs
 *
 * app/agent-exit.js: how an `agent://exit` event is judged against a fresh
 * session status read (stale event of a replaced process / respawn in flight /
 * real failure and which reason wins).
 *
 * Run: node --test test/agent-exit.test.mjs
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import './helpers/shim.mjs';

const { judge } = globalThis.AgentExit;

describe('AgentExit.judge', () => {
  it('a running process makes the event stale, whatever it says', () => {
    for (const reason of ['', 'boom']) {
      assert.deepEqual(
        judge({ reason, status: { running: true, starting: false, error: 'old' } }),
        { action: 'ignore', error: '' },
      );
    }
  });

  it('running wins over starting', () => {
    assert.equal(judge({ reason: '', status: { running: true, starting: true } }).action, 'ignore');
  });

  it('a respawn in flight is a wait, not an error', () => {
    assert.deepEqual(
      judge({ reason: 'died', status: { running: false, starting: true, error: null } }),
      { action: 'wait', error: '' },
    );
  });

  it('gone for real: the event reason is used first', () => {
    assert.deepEqual(
      judge({ reason: ' crashed ', status: { running: false, starting: false, error: 'cached' } }),
      { action: 'fail', error: 'crashed' },
    );
  });

  it('gone for real with an empty reason: the cached backend error is next', () => {
    assert.deepEqual(
      judge({ reason: '', status: { running: false, starting: false, error: ' spawn failed ' } }),
      { action: 'fail', error: 'spawn failed' },
    );
  });

  it('nothing known: fail with an empty error so the caller shows its generic text', () => {
    assert.deepEqual(
      judge({ reason: '', status: { running: false, starting: false, error: null } }),
      { action: 'fail', error: '' },
    );
  });

  it('a failed status read (null) is judged as stopped, never as running', () => {
    assert.deepEqual(judge({ reason: 'x', status: null }), { action: 'fail', error: 'x' });
    assert.deepEqual(judge({ status: undefined }), { action: 'fail', error: '' });
    assert.deepEqual(judge(), { action: 'fail', error: '' });
  });

  it('non-string reason / error values are ignored', () => {
    assert.deepEqual(
      judge({ reason: { a: 1 }, status: { running: false, starting: false, error: 42 } }),
      { action: 'fail', error: '' },
    );
  });
});
