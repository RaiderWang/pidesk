/**
 * test/live-custom-models.test.mjs
 *
 * live/custom-models.js — model entry building, models.yml reading and merging
 * custom models into omp's list.
 * Run: node --test test/live-custom-models.test.mjs
 */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { join, dirname } from 'path';
import './helpers/shim.mjs';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '../src');
new Function(readFileSync(join(SRC, 'live/custom-models.js'), 'utf-8'))();

const { buildModelEntry, loadFromConfig, mergeModels } = globalThis._Live.CustomModels;

const YML = [
  'providers:',
  '  arkcode:',
  '    baseUrl: http://x/v1',
  '    api: openai-completions',
  '    models:',
  '      - id: m-a',
  '        name: Model A',
  '        contextWindow: 1000',
  '        reasoning: true',
  '      - id: m-b',
  '',
].join('\n');

function mockTauri(handler) {
  globalThis.window.__TAURI__ = { core: { invoke: async (name, args) => handler(name, args) } };
}

describe('buildModelEntry', () => {
  it('maps an RPC model and marks it current', () => {
    const e = buildModelEntry({ id: 'x', name: 'X', provider: 'p', reasoning: true, input: ['text'] });
    assert.equal(e.id, 'x');
    assert.equal(e.name, 'X');
    assert.equal(e.provider, 'p');
    assert.equal(e.note, 'p');
    assert.equal(e.current, true);
    assert.equal(e.reasoning, true);
    assert.deepEqual(e.input, ['text']);
  });

  it('derives a display name when the RPC model has none', () => {
    const e = buildModelEntry({ id: 'claude-sonnet-4-5', provider: 'p' });
    assert.equal(typeof e.name, 'string');
    assert.ok(e.name.length > 0);
  });
});

describe('loadFromConfig', () => {
  afterEach(() => { delete globalThis.window.__TAURI__; });

  it('returns empty data without a Tauri runtime', async () => {
    delete globalThis.window.__TAURI__;
    const r = await loadFromConfig();
    assert.deepEqual(r.customModels, []);
    assert.equal(r.customProviders.size, 0);
  });

  it('parses providers and models from models.yml', async () => {
    mockTauri((name) => (name === 'read_models_config' ? { content: YML } : null));
    const { customModels, customProviders } = await loadFromConfig();
    assert.deepEqual([...customProviders], ['arkcode']);
    assert.deepEqual(customModels.map((m) => m.id), ['m-a', 'm-b']);
    const a = customModels[0];
    assert.equal(a.provider, 'arkcode');
    assert.equal(a.name, 'Model A');
    assert.equal(a.contextWindow, 1000);
    assert.equal(a.reasoning, true);
    assert.deepEqual(customModels[1].input, ['text']);
    assert.equal(customModels[1].name, 'm-b');
  });

  it('marks customEfforts only for models.yml entries that list thinking efforts', async () => {
    const yml = [
      'providers:',
      '  p:',
      '    models:',
      '      - id: with-efforts',
      '        reasoning: true',
      '        thinking:',
      '          mode: effort',
      '          efforts: [low, high]',
      '      - id: no-thinking',
      '        reasoning: true',
      '      - id: empty-efforts',
      '        reasoning: true',
      '        thinking:',
      '          mode: effort',
      '          efforts: []',
      '',
    ].join('\n');
    mockTauri((name) => (name === 'read_models_config' ? { content: yml } : null));
    const { customModels } = await loadFromConfig();
    assert.deepEqual(
      customModels.map((m) => [m.id, m.customEfforts]),
      [['with-efforts', true], ['no-thinking', false], ['empty-efforts', false]],
    );
  });

  it('evaluates isCurrent after the file read, not at call time', async () => {
    let active = 'other';
    let release;
    const gate = new Promise((r) => { release = r; });
    mockTauri(async () => { await gate; return { content: YML }; });
    const pending = loadFromConfig((id) => id === active);
    active = 'm-b'; // model switch lands while the read is in flight
    release();
    const { customModels } = await pending;
    assert.deepEqual(customModels.map((m) => [m.id, m.current]), [['m-a', false], ['m-b', true]]);
  });

  it('returns empty data when the read fails', async () => {
    const warn = console.warn;
    console.warn = () => {};
    try {
      mockTauri(() => { throw new Error('boom'); });
      const r = await loadFromConfig();
      assert.deepEqual(r.customModels, []);
      assert.equal(r.customProviders.size, 0);
    } finally {
      console.warn = warn;
    }
  });

  it('returns empty data when models.yml is empty', async () => {
    mockTauri(() => ({ content: '' }));
    const r = await loadFromConfig();
    assert.deepEqual(r.customModels, []);
  });
});

describe('mergeModels', () => {
  const custom = (id, provider, extra = {}) => ({ id, provider, name: `${id}-custom`, ...extra });

  it('enriches a base model that matches provider/id and keeps base order', () => {
    const base = [{ id: 'a', provider: 'p', name: 'A' }, { id: 'b', provider: 'q', name: 'B' }];
    const out = mergeModels(base, { customModels: [custom('b', 'q', { contextWindow: 5 })] });
    assert.deepEqual(out.map((m) => m.id), ['a', 'b']);
    assert.equal(out[1].name, 'b-custom');
    assert.equal(out[1].contextWindow, 5);
    assert.equal(out[0].name, 'A');
  });

  it('same id under different providers: both kept, no cross-provider merge', () => {
    const out = mergeModels([{ id: 'a', provider: 'p', name: 'A' }], { customModels: [custom('a', 'other')] });
    assert.equal(out.length, 2, 'base and custom both present');
    assert.equal(out[0].provider, 'p', 'base entry untouched');
    assert.equal(out[0].name, 'A');
    assert.equal(out[1].provider, 'other', 'custom appended');
    assert.equal(out[1].name, 'a-custom');
  });

  it('appends custom models absent from the base list', () => {
    const out = mergeModels([{ id: 'a', provider: 'p' }], { customModels: [custom('z', 'zp')] });
    assert.deepEqual(out.map((m) => m.id), ['a', 'z']);
  });

  it('tolerates missing lists', () => {
    assert.deepEqual(mergeModels(undefined, { customModels: undefined }), []);
    assert.deepEqual(mergeModels(undefined), []);
    assert.deepEqual(mergeModels([{ id: 'a' }]), [{ id: 'a' }]);
    assert.deepEqual(mergeModels([{ id: 'a' }], { customModels: [] }), [{ id: 'a' }]);
  });

  it('screenshot scenario: auth + cliproxyapi same id, auth stays intact, cliproxyapi enriched', () => {
    const base = [
      { id: 'deepseek-flash', provider: 'authprov', name: 'DeepSeek-Flash (auth)', reasoning: true },
      { id: 'agnes-3.0-flash', provider: 'cliproxyapi', name: 'agnes' },
      { id: 'deepseek-flash', provider: 'cliproxyapi', name: 'DeepSeek-Flash' },
    ];
    const customModels = [
      { id: 'agnes-3.0-flash', provider: 'cliproxyapi', name: 'agnes-3.0-flash', contextWindow: 128000 },
      { id: 'deepseek-flash', provider: 'cliproxyapi', name: 'deepseek-flash', contextWindow: 64000 },
    ];
    const out = mergeModels(base, { customModels });
    assert.equal(out.length, 3, 'no duplicates introduced');
    const keys = out.map((m) => `${m.provider}/${m.id}`);
    assert.deepEqual(keys, ['authprov/deepseek-flash', 'cliproxyapi/agnes-3.0-flash', 'cliproxyapi/deepseek-flash']);
    // auth entry untouched
    assert.equal(out[0].name, 'DeepSeek-Flash (auth)');
    assert.equal(out[0].reasoning, true);
    assert.equal(out[0].contextWindow, undefined);
    // cliproxyapi entries enriched with custom config
    assert.equal(out[1].name, 'agnes-3.0-flash');
    assert.equal(out[1].contextWindow, 128000);
    assert.equal(out[2].name, 'deepseek-flash');
    assert.equal(out[2].contextWindow, 64000);
  });

  it('two custom providers with the same model id: both appended', () => {
    const customModels = [custom('m', 'provA'), custom('m', 'provB')];
    const out = mergeModels([], { customModels });
    assert.equal(out.length, 2);
    assert.deepEqual(out.map((m) => m.provider), ['provA', 'provB']);
  });

  it('idempotent: merging an already-merged list again produces the same result', () => {
    const base = [
      { id: 'deepseek-flash', provider: 'authprov', name: 'Auth Flash' },
      { id: 'deepseek-flash', provider: 'cliproxyapi', name: 'Proxy Flash' },
    ];
    const customData = { customModels: [custom('deepseek-flash', 'cliproxyapi', { contextWindow: 64000 })] };
    const first = mergeModels(base, customData);
    const second = mergeModels(first, customData);
    assert.deepEqual(second, first, 're-merge must not change the list');
  });
});
