import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { projectLastAssistant, renderMarkdown } = require('../src/app/quickbar-projection.js');

const user = (text = 'hi') => ({ kind: 'user', text });
const asst = (extra = {}) => ({ kind: 'assistant', blocks: [{ type: 'text', text: '' }], ...extra });
const text = (t) => ({ type: 'text', text: t });

describe('projectLastAssistant', () => {
  it('returns an empty projection for missing or empty messages', () => {
    const empty = { html: '', markdown: '', thought: '' };
    assert.deepEqual(projectLastAssistant(undefined), empty);
    assert.deepEqual(projectLastAssistant([]), empty);
  });

  it('projects the newest assistant text and drops the thought', () => {
    const out = projectLastAssistant(
      [user(), asst({ thought: 'pondering', blocks: [text('Hello'), text('World')] })],
      0,
    );
    assert.equal(out.markdown, 'Hello\n\nWorld');
    assert.match(out.html, /Hello/);
    assert.equal(out.thought, '');
  });

  it('ignores messages before baselineLen (older turns)', () => {
    const msgs = [user(), asst({ thought: 'old thinking', blocks: [text('old reply')] }), user('next')];
    assert.deepEqual(projectLastAssistant(msgs, msgs.length), { html: '', markdown: '', thought: '' });
  });

  it('shows the thought while only thinking has streamed', () => {
    const msgs = [user(), asst({ thought: 'Looking at the file layout' })];
    const out = projectLastAssistant(msgs, 0);
    assert.equal(out.html, '');
    assert.equal(out.markdown, '');
    assert.equal(out.thought, 'Looking at the file layout');
  });

  it('keeps the thought when blocks is an empty array', () => {
    const out = projectLastAssistant([asst({ blocks: [], thought: 'still thinking' })], 0);
    assert.equal(out.thought, 'still thinking');
  });

  it('tolerates a missing blocks field', () => {
    const out = projectLastAssistant([{ kind: 'assistant', thought: 'no blocks' }], 0);
    assert.equal(out.thought, 'no blocks');
  });

  it('falls back to the latest thought of this turn when the newest bubble has none', () => {
    const msgs = [user(), asst({ thought: 'first round thinking' }), asst()];
    assert.equal(projectLastAssistant(msgs, 0).thought, 'first round thinking');
  });

  it('never falls back to a thought from before baselineLen', () => {
    const msgs = [user(), asst({ thought: 'previous turn' }), user('again'), asst()];
    assert.equal(projectLastAssistant(msgs, 3).thought, '');
  });

  it('prefers the newest thought over an older one', () => {
    const msgs = [asst({ thought: 'older' }), asst({ thought: 'newer' })];
    assert.equal(projectLastAssistant(msgs, 0).thought, 'newer');
  });

  it('treats a whitespace-only text chunk as "reply not started yet"', () => {
    for (const ws of ['\n', '\n\n', ' \t\n']) {
      const out = projectLastAssistant(
        [user(), asst({ thought: 'still reasoning', blocks: [text(ws)] })],
        0,
      );
      assert.equal(out.markdown, '', 'no phantom text (would light up the copy button)');
      assert.equal(out.html, '');
      assert.equal(out.thought, 'still reasoning');
    }
  });

  it('does not resurface the thought of a bubble that already replied', () => {
    const msgs = [
      user(),
      asst({ thought: 'planning the answer', blocks: [text('Let me check that.')] }),
      asst(), // new tool-call bubble, nothing streamed yet
    ];
    const out = projectLastAssistant(msgs, 0);
    assert.equal(out.thought, '');
    assert.equal(out.markdown, '');
  });

  it('skips notice bubbles', () => {
    const msgs = [asst({ thought: 'real thinking' }), asst({ notice: true, thought: 'notice' })];
    assert.equal(projectLastAssistant(msgs, 0).thought, 'real thinking');
  });

  it('reduces a long thought to its readable tail', () => {
    const out = projectLastAssistant([asst({ thought: '**Plan**\n\nRead the config then patch it' })], 0);
    assert.equal(out.thought, 'Read the config then patch it');
  });
});

describe('renderMarkdown', () => {
  it('returns "" for empty input', () => {
    assert.equal(renderMarkdown(''), '');
  });

  it('escapes HTML when no marked is available', () => {
    assert.equal(renderMarkdown('<b>a & b</b>\nx'), '&lt;b&gt;a &amp; b&lt;/b&gt;<br>x');
  });
});
