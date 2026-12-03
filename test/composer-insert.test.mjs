import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ComposerInsert = require('../src/app/composer-insert.js');

// Mimics React's controlled-input trap: the instance owns a tracked `value`
// property, while the prototype holds the native setter.
class FakeTextarea {
  constructor(initial = '') {
    this._native = initial;
    this._tracked = initial;
    this.events = [];
    this.focused = false;
    Object.defineProperty(this, 'value', {
      configurable: true,
      get: () => this._native,
      set: (v) => {
        this._tracked = v; // React tracker swallows the change
        this._native = v;
      },
    });
  }
  dispatchEvent(ev) {
    // onChange only fires if the tracker still differs from the DOM value.
    this.events.push({ type: ev.type, changed: this._tracked !== this._native });
    this._tracked = this._native;
    return true;
  }
  focus() {
    this.focused = true;
  }
}
Object.defineProperty(FakeTextarea.prototype, 'value', {
  configurable: true,
  get() {
    return this._native;
  },
  set(v) {
    this._native = v; // bypasses the tracker
  },
});

describe('ComposerInsert', () => {
  it('joins with a blank line only when the composer already has text', () => {
    assert.equal(ComposerInsert.joinText('', 'a'), 'a');
    assert.equal(ComposerInsert.joinText('x', 'a'), 'x\n\na');
  });

  it('writes through the prototype setter so React sees a real change', () => {
    const el = new FakeTextarea('draft');
    assert.equal(ComposerInsert.appendToElement(el, 'review prompt'), true);
    assert.equal(el.value, 'draft\n\nreview prompt');
    assert.deepEqual(el.events, [{ type: 'input', changed: true }]);
    assert.equal(el.focused, true);
  });

  it('falls back to plain assignment when there is no prototype setter', () => {
    const el = { value: 'a', dispatchEvent() {}, focus() {} };
    ComposerInsert.setNativeValue(el, 'b');
    assert.equal(el.value, 'b');
  });

  it('reports failure when the textarea is missing or the text is empty', () => {
    assert.equal(ComposerInsert.appendToElement(null, 'x'), false);
    assert.equal(ComposerInsert.appendToElement(new FakeTextarea(), ''), false);
    assert.equal(ComposerInsert.appendToComposer('x'), false); // no document in node
  });
});

describe('ComposerInsert.fitHeight', () => {
  const box = (scrollHeight, height = '120px') => ({ scrollHeight, style: { height } });

  it('sizes the element to its content height', () => {
    const el = box(90);
    assert.equal(ComposerInsert.fitHeight(el), true);
    assert.equal(el.style.height, '90px');
  });

  it('caps the height at the maximum', () => {
    const el = box(900);
    assert.equal(ComposerInsert.fitHeight(el), true);
    assert.equal(el.style.height, '320px');
    ComposerInsert.fitHeight(el, 200);
    assert.equal(el.style.height, '200px');
  });

  it('leaves the previous height alone when nothing is laid out yet', () => {
    const el = box(0, '88px');
    assert.equal(ComposerInsert.fitHeight(el), false);
    assert.equal(el.style.height, '88px');
  });

  it('tolerates a missing element', () => {
    assert.equal(ComposerInsert.fitHeight(null), false);
    assert.equal(ComposerInsert.fitHeight({}), false);
  });
});

describe('ComposerInsert.canTakeFocus', () => {
  const composer = { tagName: 'TEXTAREA' };
  const el = (tagName, extra = {}) => ({ tagName, closest: () => null, ...extra });

  it('allows focus when nothing else holds it', () => {
    assert.equal(ComposerInsert.canTakeFocus({ modalCount: 0, active: null, composer }), true);
    assert.equal(ComposerInsert.canTakeFocus({ active: el('BODY'), composer }), true);
    assert.equal(ComposerInsert.canTakeFocus({ active: composer, composer }), true);
    assert.equal(ComposerInsert.canTakeFocus(), true);
  });

  it('allows focus when a non-editable control (button) is focused', () => {
    assert.equal(ComposerInsert.canTakeFocus({ active: el('BUTTON'), composer }), true);
  });

  it('refuses while a stacked modal is open', () => {
    assert.equal(ComposerInsert.canTakeFocus({ modalCount: 1, active: null, composer }), false);
  });

  it('refuses when focus is inside a dialog', () => {
    const inDialog = el('BUTTON', { closest: (sel) => (sel === '[role="dialog"]' ? {} : null) });
    assert.equal(ComposerInsert.canTakeFocus({ active: inDialog, composer }), false);
  });

  it('refuses when another editable control holds focus (e.g. palette input)', () => {
    assert.equal(ComposerInsert.canTakeFocus({ active: el('INPUT'), composer }), false);
    assert.equal(ComposerInsert.canTakeFocus({ active: el('TEXTAREA'), composer }), false);
    assert.equal(ComposerInsert.canTakeFocus({ active: el('DIV', { isContentEditable: true }), composer }), false);
  });
});
