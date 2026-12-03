import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { latest, MAX_TARGET } = require('../src/app/quickbar-tool.js');

const META = { bash: { label: 'bash' }, search: { label: 'find' } };

describe('latest', () => {
  it('returns null for nullish, non-array and empty input', () => {
    assert.equal(latest(undefined, META), null);
    assert.equal(latest(null, META), null);
    assert.equal(latest('bash', META), null);
    assert.equal(latest({}, META), null);
    assert.equal(latest([], META), null);
  });

  it('returns null when the newest entry is not an object', () => {
    assert.equal(latest([{ tool: 'bash' }, null], META), null);
    assert.equal(latest(['bash'], META), null);
    assert.equal(latest([['bash', 'ls']], META), null);
  });

  it('trims a TOOL_META label', () => {
    assert.equal(latest([{ tool: 'bash' }], { bash: { label: '  shell ' } }).label, 'shell');
  });

  it('picks the last (newest) running tool', () => {
    const r = latest([
      { id: 'a', tool: 'bash', target: 'ls' },
      { id: 'b', tool: 'search', target: 'foo' },
    ], META);
    assert.deepEqual(r, { label: 'find', target: 'foo' });
  });

  it('uses the TOOL_META label when known, else the tool name', () => {
    assert.equal(latest([{ tool: 'search' }], META).label, 'find');
    assert.equal(latest([{ tool: 'web_fetch' }], META).label, 'web_fetch');
  });

  it('falls back to "tool" for empty, blank or non-string names', () => {
    for (const tool of ['', '   ', undefined, null, 5]) {
      assert.equal(latest([{ tool }], META).label, 'tool');
    }
  });

  it('tolerates a missing or non-object meta', () => {
    assert.equal(latest([{ tool: 'bash' }]).label, 'bash');
    assert.equal(latest([{ tool: 'bash' }], null).label, 'bash');
    assert.equal(latest([{ tool: 'bash' }], 'x').label, 'bash');
  });

  it('ignores prototype-chain keys in meta', () => {
    assert.equal(latest([{ tool: 'constructor' }], META).label, 'constructor');
    assert.equal(latest([{ tool: 'toString' }], META).label, 'toString');
  });

  it('ignores a meta label that is not a non-empty string', () => {
    assert.equal(latest([{ tool: 'bash' }], { bash: { label: '' } }).label, 'bash');
    assert.equal(latest([{ tool: 'bash' }], { bash: { label: 3 } }).label, 'bash');
    assert.equal(latest([{ tool: 'bash' }], { bash: null }).label, 'bash');
  });

  it('gives an empty target for missing or non-string targets', () => {
    assert.equal(latest([{ tool: 'bash' }], META).target, '');
    assert.equal(latest([{ tool: 'bash', target: 7 }], META).target, '');
  });

  it('folds whitespace in the target', () => {
    assert.equal(latest([{ tool: 'bash', target: '  ls   -la\n\tsrc ' }], META).target, 'ls -la src');
  });

  it('caps a long target at MAX_TARGET code points', () => {
    const t = latest([{ tool: 'bash', target: 'x'.repeat(MAX_TARGET + 50) }], META).target;
    assert.equal(Array.from(t).length, MAX_TARGET);
    assert.ok(t.endsWith('…'));
  });

  it('does not split surrogate pairs when capping', () => {
    const t = latest([{ tool: 'bash', target: '😀'.repeat(MAX_TARGET + 10) }], META).target;
    assert.equal(Array.from(t).length, MAX_TARGET);
    assert.equal(t, `${'😀'.repeat(MAX_TARGET - 1)}…`);
  });

  it('keeps a target of exactly MAX_TARGET code points untouched', () => {
    const s = '😀'.repeat(MAX_TARGET);
    assert.equal(latest([{ tool: 'bash', target: s }], META).target, s);
  });
});
