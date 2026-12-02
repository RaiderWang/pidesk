import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  isComposingEvent,
  classifyKey,
  clampInputHeight,
  parseMaxHeight,
  hintKeys,
} = require('../src/quick-bar/input-sizing.js');

const key = (extra = {}) => ({ key: 'Enter', ...extra });

describe('isComposingEvent', () => {
  it('detects the native flag on the event itself', () => {
    assert.equal(isComposingEvent({ key: 'Enter', isComposing: true }), true);
  });

  it('detects the flag on a React synthetic event via nativeEvent', () => {
    assert.equal(isComposingEvent({ key: 'Enter', nativeEvent: { isComposing: true } }), true);
  });

  it('treats keyCode 229 and key "Process" as composing', () => {
    assert.equal(isComposingEvent({ key: 'Enter', keyCode: 229 }), true);
    assert.equal(isComposingEvent({ key: 'Process' }), true);
  });

  it('is false for ordinary events and missing input', () => {
    assert.equal(isComposingEvent({ key: 'Enter', keyCode: 13, nativeEvent: { isComposing: false } }), false);
    assert.equal(isComposingEvent({ key: 'Escape' }), false);
    assert.equal(isComposingEvent(null), false);
    assert.equal(isComposingEvent(undefined), false);
  });
});

describe('classifyKey', () => {
  it('maps Enter with exact modifiers', () => {
    assert.equal(classifyKey(key()), 'send');
    assert.equal(classifyKey(key({ shiftKey: true })), 'newline');
    assert.equal(classifyKey(key({ altKey: true })), 'newSession');
    assert.equal(classifyKey(key({ ctrlKey: true })), 'escalate');
    assert.equal(classifyKey(key({ metaKey: true })), 'escalate');
  });

  it('ignores ambiguous modifier combinations', () => {
    assert.equal(classifyKey(key({ ctrlKey: true, shiftKey: true })), 'none');
    assert.equal(classifyKey(key({ altKey: true, shiftKey: true })), 'none');
    assert.equal(classifyKey(key({ ctrlKey: true, altKey: true })), 'none');
    assert.equal(classifyKey(key({ metaKey: true, shiftKey: true })), 'none');
  });

  it('never acts on Enter while composing, even without top-level isComposing', () => {
    assert.equal(classifyKey(key({ nativeEvent: { isComposing: true } })), 'none');
    assert.equal(classifyKey(key({ isComposing: true })), 'none');
    assert.equal(classifyKey(key({ keyCode: 229 })), 'none');
    assert.equal(classifyKey({ key: 'Process' }), 'none');
  });

  it('ignores non-Enter keys and missing events', () => {
    assert.equal(classifyKey({ key: 'a' }), 'none');
    assert.equal(classifyKey({ key: 'Escape' }), 'none');
    assert.equal(classifyKey(null), 'none');
  });
});

describe('clampInputHeight', () => {
  it('keeps heights below the cap and reports no overflow', () => {
    assert.deepEqual(clampInputHeight(80, 160), { height: 80, overflow: false });
  });

  it('does not overflow when the content exactly fills the cap', () => {
    assert.deepEqual(clampInputHeight(160, 160), { height: 160, overflow: false });
  });

  it('clamps to the cap and reports overflow past it', () => {
    assert.deepEqual(clampInputHeight(300, 160), { height: 160, overflow: true });
    assert.deepEqual(clampInputHeight(160.5, 160), { height: 160, overflow: true });
  });

  it('returns null for unusable measurements (hidden element)', () => {
    assert.equal(clampInputHeight(0, 160), null);
    assert.equal(clampInputHeight(-5, 160), null);
    assert.equal(clampInputHeight(NaN, 160), null);
  });

  it('treats a non-numeric cap (computed max-height "none") as unbounded', () => {
    assert.deepEqual(clampInputHeight(500, NaN), { height: 500, overflow: false });
  });
});

describe('parseMaxHeight', () => {
  it('rounds a fractional computed cap up to whole pixels', () => {
    assert.equal(parseMaxHeight('177.756px'), 178);
    assert.equal(parseMaxHeight('160px'), 160);
  });

  it('returns NaN for "none" / empty so the height stays uncapped', () => {
    assert.ok(Number.isNaN(parseMaxHeight('none')));
    assert.ok(Number.isNaN(parseMaxHeight('')));
    assert.ok(Number.isNaN(parseMaxHeight(undefined)));
  });

  it('does not flag a full six-line box as overflowing (integer scrollHeight)', () => {
    // 6 lines at 16.5008px: content 177.756px, scrollHeight reports 178.
    assert.deepEqual(
      clampInputHeight(178, parseMaxHeight('177.756px')),
      { height: 178, overflow: false },
    );
    // A seventh line (~203px) still overflows.
    assert.equal(clampInputHeight(203, parseMaxHeight('177.756px')).overflow, true);
  });
});

describe('hintKeys', () => {
  it('uses short ASCII labels off macOS', () => {
    assert.deepEqual(hintKeys(false), {
      send: 'Enter', newline: 'Shift+↵', newSession: 'Alt+↵', escalate: 'Ctrl+↵',
    });
  });

  it('uses modifier glyphs on macOS', () => {
    assert.deepEqual(hintKeys(true), {
      send: '↵', newline: '⇧↵', newSession: '⌥↵', escalate: '⌘↵',
    });
  });
});
