/**
 * test/shortcut-util.test.mjs
 *
 * Unit tests for src/design/tweaks/shortcut-util.js:
 *   - normalizeKey: modifiers, single chars, special keys, digits
 *   - parseKeyCombo: KeyboardEvent simulation -> canonical string
 *   - formatDisplayShortcut: visual display string
 *   - matchesShortcut: matching logic with modifiers
 *
 * Run: node --test test/shortcut-util.test.mjs
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = join(__dirname, '../src');

// Load real i18n and shortcut-util in global scope
globalThis.window = globalThis;
const i18nCode = readFileSync(join(SRC, 'i18n.js'), 'utf-8');
new Function(i18nCode)();
const code = readFileSync(join(SRC, 'design/tweaks/shortcut-util.js'), 'utf-8');
new Function(code)();

const {
  parseKeyCombo, formatDisplayShortcut, matchesShortcut, normalizeKey,
  defaultQuickBarShortcut, formatShortcutError,
} = globalThis.ShortcutUtil;

describe('formatShortcutError', () => {
  it('interpolates conflict, duplicate, and invalid keys via real i18n (en & zh)', () => {
    const prev = globalThis.I18N.getLocale();
    try {
      globalThis.I18N.setLocale('en');
      const enConflict = formatShortcutError('shortcut_conflict:Alt+S', globalThis.t);
      assert.ok(!enConflict.includes('{') && !enConflict.includes('}'), `stray braces in: ${enConflict}`);
      assert.ok(enConflict.includes('S') && enConflict.includes('already in use'));
      assert.equal(formatShortcutError('shortcut_duplicate', globalThis.t), 'Already assigned to the other shortcut');
      assert.equal(formatShortcutError('Couldn\'t recognize "ContextMenu" (https://github.com/tauri-apps/muda)', globalThis.t), 'Unsupported shortcut');
      assert.equal(formatShortcutError(null, globalThis.t), 'Unsupported shortcut');

      globalThis.I18N.setLocale('zh-CN');
      const zhConflict = formatShortcutError('shortcut_conflict:Alt+S', globalThis.t);
      assert.ok(!zhConflict.includes('{') && !zhConflict.includes('}'), `stray braces in: ${zhConflict}`);
      assert.ok(zhConflict.includes('S') && zhConflict.includes('已被其他应用占用'));
      assert.equal(formatShortcutError('shortcut_duplicate', globalThis.t), '已被另一功能占用');
      assert.equal(formatShortcutError('unsupported key', globalThis.t), '不支持的快捷键');
      assert.equal(formatShortcutError(new Error('boom'), globalThis.t), '不支持的快捷键');
    } finally {
      globalThis.I18N.setLocale(prev);
    }
  });
});

describe('defaultQuickBarShortcut', () => {
  it('uses Ctrl+Alt+Space on Linux', () => {
    assert.equal(defaultQuickBarShortcut('Linux aarch64'), 'CmdOrCtrl+Alt+Space');
  });

  it('keeps Ctrl+Shift+Space elsewhere', () => {
    for (const platform of ['Win32', 'MacIntel', '', undefined]) {
      assert.equal(defaultQuickBarShortcut(platform), 'CmdOrCtrl+Shift+Space');
    }
  });
});

describe('normalizeKey', () => {
  it('returns empty string for modifier keys', () => {
    assert.equal(normalizeKey('Control'), '');
    assert.equal(normalizeKey('Shift'), '');
    assert.equal(normalizeKey('Alt'), '');
    assert.equal(normalizeKey('Meta'), '');
  });

  it('normalizes space and special keys', () => {
    assert.equal(normalizeKey(' '), 'Space');
    assert.equal(normalizeKey('Escape'), 'Esc');
    assert.equal(normalizeKey('ArrowUp'), 'Up');
  });

  it('normalizes letter codes', () => {
    assert.equal(normalizeKey('s', 'KeyS'), 'S');
    assert.equal(normalizeKey('a', 'KeyA'), 'A');
  });

  it('normalizes function keys', () => {
    assert.equal(normalizeKey('F1'), 'F1');
    assert.equal(normalizeKey('f12'), 'F12');
  });

  it('normalizes shifted punctuation by physical key code', () => {
    assert.equal(normalizeKey('+', 'Equal'), '=');
    assert.equal(normalizeKey('?', 'Slash'), '/');
    assert.equal(normalizeKey('_', 'Minus'), '-');
    assert.equal(normalizeKey('{', 'BracketLeft'), '[');
    assert.equal(normalizeKey('~', 'Backquote'), '`');
  });
});

describe('parseKeyCombo', () => {
  it('parses Ctrl+Shift+= using physical Equal code', () => {
    const e = { key: '+', code: 'Equal', ctrlKey: true, altKey: false, shiftKey: true, metaKey: false };
    assert.equal(parseKeyCombo(e), 'CmdOrCtrl+Shift+=');
  });
  it('parses single non-modifier key', () => {
    const e = { key: 's', code: 'KeyS', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false };
    assert.equal(parseKeyCombo(e), 'S');
  });

  it('parses Alt+S', () => {
    const e = { key: 's', code: 'KeyS', ctrlKey: false, altKey: true, shiftKey: false, metaKey: false };
    assert.equal(parseKeyCombo(e), 'Alt+S');
  });

  it('parses Ctrl+Shift+Space', () => {
    const e = { key: ' ', code: 'Space', ctrlKey: true, altKey: false, shiftKey: true, metaKey: false };
    assert.equal(parseKeyCombo(e), 'CmdOrCtrl+Shift+Space');
  });

  it('parses Meta+Shift+A as CmdOrCtrl+Shift+A', () => {
    const e = { key: 'a', code: 'KeyA', ctrlKey: false, altKey: false, shiftKey: true, metaKey: true };
    assert.equal(parseKeyCombo(e), 'CmdOrCtrl+Shift+A');
  });

  it('returns null when only modifier key is pressed', () => {
    const e = { key: 'Control', code: 'ControlLeft', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false };
    assert.equal(parseKeyCombo(e), null);
  });
});

describe('formatDisplayShortcut', () => {
  it('formats Alt+S with spaces', () => {
    const res = formatDisplayShortcut('Alt+S');
    assert.ok(res === 'Alt + S' || res === '⌥ + S');
  });

  it('formats CmdOrCtrl+Shift+Space', () => {
    const res = formatDisplayShortcut('CmdOrCtrl+Shift+Space');
    assert.ok(res.includes('Space'));
    assert.ok(res.includes('Ctrl') || res.includes('⌘'));
    assert.ok(res.includes('Shift') || res.includes('⇧'));
  });
});

describe('matchesShortcut', () => {
  it('matches exact Alt+S', () => {
    const e = { key: 's', code: 'KeyS', ctrlKey: false, altKey: true, shiftKey: false, metaKey: false };
    assert.equal(matchesShortcut(e, 'Alt+S'), true);
    assert.equal(matchesShortcut(e, 'Alt+A'), false);
    assert.equal(matchesShortcut(e, 'Ctrl+S'), false);
  });

  it('matches CmdOrCtrl with ctrlKey or metaKey', () => {
    const eCtrl = { key: ' ', code: 'Space', ctrlKey: true, altKey: false, shiftKey: true, metaKey: false };
    assert.equal(matchesShortcut(eCtrl, 'CmdOrCtrl+Shift+Space'), true);

    const eMeta = { key: ' ', code: 'Space', ctrlKey: false, altKey: false, shiftKey: true, metaKey: true };
    assert.equal(matchesShortcut(eMeta, 'CmdOrCtrl+Shift+Space'), true);
  });
});
