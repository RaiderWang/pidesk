import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { lastAssistantError, failedBeforeStream } = require('../src/app/quickbar-failure.js');

const asst = (extra = {}) => ({ kind: 'assistant', blocks: [], ...extra });
const user = () => ({ kind: 'user', text: 'hi' });

describe('lastAssistantError', () => {
  it('returns null for missing or empty messages', () => {
    assert.equal(lastAssistantError(undefined), null);
    assert.equal(lastAssistantError([]), null);
  });

  it('returns the newest assistant bubble error', () => {
    const err = { message: 'boom' };
    assert.equal(lastAssistantError([asst({ error: { message: 'old' } }), user(), asst({ error: err })]), err);
  });

  it('skips notice bubbles and non-assistant rows', () => {
    const err = { message: 'real' };
    const msgs = [asst({ error: err }), asst({ notice: true, error: { message: 'n' } }), user()];
    assert.equal(lastAssistantError(msgs), err);
  });

  it('returns null when the newest assistant has no error', () => {
    assert.equal(lastAssistantError([asst({ error: { message: 'old' } }), asst()]), null);
  });
});

describe('failedBeforeStream', () => {
  it('never reports failure while streaming', () => {
    assert.equal(failedBeforeStream({ isStreaming: true, agentError: 'x', messages: [] }, null), false);
  });

  it('reports an agent error', () => {
    assert.equal(failedBeforeStream({ isStreaming: false, agentError: 'omp not found', messages: [] }, null), true);
  });

  it('reports a new assistant error that differs from the baseline', () => {
    const msgs = [asst({ error: { message: 'boom' } })];
    assert.equal(failedBeforeStream({ isStreaming: false, messages: msgs }, null), true);
  });

  it('ignores the same error object that was already present at baseline', () => {
    const old = { message: 'old failure' };
    assert.equal(failedBeforeStream({ isStreaming: false, messages: [asst({ error: old })] }, old), false);
  });

  it('detects a fresh error attached to the same bubble as an older one', () => {
    const old = { message: 'old' };
    const bubble = asst({ error: old });
    bubble.error = { message: 'new' };
    assert.equal(failedBeforeStream({ isStreaming: false, messages: [bubble] }, old), true);
  });

  it('is false for a healthy idle snapshot', () => {
    assert.equal(failedBeforeStream({ isStreaming: false, agentError: null, messages: [asst()] }, null), false);
  });

  it('is false without a snapshot', () => {
    assert.equal(failedBeforeStream(null, null), false);
  });
});
