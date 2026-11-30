/**
 * test/model-probe.test.mjs
 *
 * ModelProbe turns the raw GET /models body into models.yml-shaped entries
 * (defaults: 200000 context) and owns the probe dialog's list/merge rules.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { ModelProbe, YamlUtil } from './helpers/shim.mjs';

const { parseResponse, classify, visibleModels, addableIds, toConfigModel, mergeById } = ModelProbe;
const parse = (obj) => parseResponse(JSON.stringify(obj));

describe('ModelProbe.parseResponse — shapes', () => {
  it('reads the OpenAI standard list with defaults', () => {
    const r = parse({ object: 'list', data: [{ id: 'gpt-x', object: 'model', owned_by: 'o' }] });
    assert.equal(r.ok, true);
    assert.deepEqual(r.models, [
      { id: 'gpt-x', name: 'gpt-x', contextWindow: 200000, maxTokens: 8192, reasoning: false, input: ['text'] },
    ]);
  });

  it('accepts {models:[]}, a bare array and bare strings', () => {
    assert.deepEqual(parse({ models: [{ id: 'a' }] }).models.map((m) => m.id), ['a']);
    assert.deepEqual(parse([{ id: 'b' }]).models.map((m) => m.id), ['b']);
    assert.deepEqual(parse({ data: ['c', 'd'] }).models.map((m) => m.id), ['c', 'd']);
  });

  it('keeps ids verbatim (no models/ prefix stripping) and trims them', () => {
    const r = parse({ data: [{ id: ' models/Qwen3-32B ' }] });
    assert.equal(r.models[0].id, 'models/Qwen3-32B');
  });

  it('dedupes by id and drops unusable entries', () => {
    const r = parse({ data: [{ id: 'a' }, { id: 'a' }, { id: '' }, { id: 5 }, { id: true }, null, 7, ['x'], { id: 'b' }] });
    assert.deepEqual(r.models.map((m) => m.id), ['a', 'b']);
  });

  it('empty list is ok and empty', () => {
    assert.deepEqual(parse({ data: [] }), { ok: true, models: [] });
  });
});

describe('ModelProbe.parseResponse — errors are not "no models"', () => {
  it('flags empty, non-JSON and unknown structures', () => {
    assert.deepEqual(parseResponse(''), { ok: false, error: 'empty', models: [] });
    assert.deepEqual(parseResponse('<html>login</html>'), { ok: false, error: 'not_json', models: [] });
    assert.deepEqual(parse({ error: { message: 'x' } }), { ok: false, error: 'unrecognized', models: [] });
    assert.deepEqual(parse({ data: 'nope' }), { ok: false, error: 'unrecognized', models: [] });
  });

  it('a non-empty list without any usable id is unrecognized', () => {
    assert.equal(parse({ data: [{ foo: 1 }, 3] }).error, 'unrecognized');
  });
});

describe('ModelProbe.parseResponse — names', () => {
  it('prefers name, then display_name, then id; ignores non-string/blank', () => {
    const r = parse({ data: [
      { id: 'a', name: 'A', display_name: 'ignored' },
      { id: 'b', display_name: 'Claude B' },
      { id: 'c', name: '  ', display_name: 3 },
      { id: 'd', name: 9 },
    ] });
    assert.deepEqual(r.models.map((m) => m.name), ['A', 'Claude B', 'c', 'd']);
  });
});

describe('ModelProbe.parseResponse — context and output limits', () => {
  it('uses the first valid positive integer among known fields', () => {
    assert.equal(parse({ data: [{ id: 'a', context_length: 131072 }] }).models[0].contextWindow, 131072);
    assert.equal(parse({ data: [{ id: 'a', max_model_len: 32768 }] }).models[0].contextWindow, 32768);
    assert.equal(parse({ data: [{ id: 'a', inputTokenLimit: 1048576 }] }).models[0].contextWindow, 1048576);
    assert.equal(parse({ data: [{ id: 'a', top_provider: { context_length: 64000 } }] }).models[0].contextWindow, 64000);
  });

  it('skips invalid values and falls through to the next field or the default', () => {
    for (const bad of [0, -5, 1.5, NaN, null, true, '1000', {}]) {
      assert.equal(parse({ data: [{ id: 'a', context_length: bad }] }).models[0].contextWindow, 200000, String(bad));
    }
    assert.equal(parse({ data: [{ id: 'a', context_length: 0, context_window: 4096 }] }).models[0].contextWindow, 4096);
  });

  it('clamps max tokens to the context window (context computed first)', () => {
    const m = parse({ data: [{ id: 'a', context_length: 4096, max_output_tokens: 100000 }] }).models[0];
    assert.equal(m.maxTokens, 4096);
    const d = parse({ data: [{ id: 'b', context_length: 4096 }] }).models[0];
    assert.equal(d.maxTokens, 4096); // default 8192 clamped
    const o = parse({ data: [{ id: 'c', top_provider: { max_completion_tokens: 16384 } }] }).models[0];
    assert.equal(o.maxTokens, 16384);
  });
});

describe('ModelProbe.parseResponse — reasoning and thinking levels', () => {
  const one = (extra) => parse({ data: [{ id: 'm', ...extra }] }).models[0];

  it('detects reasoning from flags and supported_parameters', () => {
    assert.equal(one({ reasoning: true }).reasoning, true);
    assert.equal(one({ supports_reasoning: true }).reasoning, true);
    assert.equal(one({ thinking: true }).reasoning, true);
    assert.equal(one({ capabilities: { reasoning: true } }).reasoning, true);
    assert.equal(one({ capabilities: { thinking: true } }).reasoning, true);
    assert.equal(one({ supported_parameters: ['temperature', 'reasoning'] }).reasoning, true);
    assert.equal(one({ supported_parameters: ['temperature'] }).reasoning, false);
    assert.equal(one({ reasoning: 'yes' }).reasoning, false);
  });

  it('reasoning without level info gets no thinking field (no invented levels)', () => {
    const m = one({ reasoning: true });
    assert.equal(m.reasoning, true);
    assert.equal('thinking' in m, false);
  });

  it('normalizes levels: lowercase, deduped, filtered; implies reasoning', () => {
    const m = one({ reasoning_efforts: ['Low', 'HIGH', 'high', 'turbo', 7, 'xhigh'] });
    assert.equal(m.reasoning, true);
    assert.deepEqual(m.thinking, { mode: 'effort', efforts: ['low', 'high', 'xhigh'] });
  });

  it('levels that all filter out leave no thinking field', () => {
    const m = one({ reasoning: true, reasoning_efforts: ['turbo', 'auto'] });
    assert.equal(m.reasoning, true);
    assert.equal('thinking' in m, false);
  });
});

describe('ModelProbe.parseResponse — vision', () => {
  const input = (extra) => parse({ data: [{ id: 'm', ...extra }] }).models[0].input;

  it('detects image input across gateway shapes', () => {
    assert.deepEqual(input({ architecture: { input_modalities: ['text', 'image'] } }), ['text', 'image']);
    assert.deepEqual(input({ modalities: ['text', 'image'] }), ['text', 'image']);
    assert.deepEqual(input({ modalities: { input: ['image'] } }), ['text', 'image']);
    assert.deepEqual(input({ architecture: { modality: 'text+image->text' } }), ['text', 'image']);
    assert.deepEqual(input({ capabilities: { vision: true } }), ['text', 'image']);
    assert.deepEqual(input({ supports_vision: true }), ['text', 'image']);
    assert.deepEqual(input({ vision: true }), ['text', 'image']);
  });

  it('image only on the output side does not count', () => {
    assert.deepEqual(input({ architecture: { modality: 'text->image' } }), ['text']);
    assert.deepEqual(input({ vision: 'true' }), ['text']);
  });
});

describe('ModelProbe list rules', () => {
  const models = parse({ data: [{ id: 'gpt-a', name: 'Alpha' }, { id: 'gpt-b' }, { id: 'claude' }] }).models;

  it('classify marks models already configured', () => {
    const c = classify(models, ['gpt-b']);
    assert.deepEqual(c.map((m) => m.exists), [false, true, false]);
    assert.deepEqual(addableIds(c), ['gpt-a', 'claude']);
    assert.equal(classify(models, new Set(['claude']))[2].exists, true);
  });

  it('visibleModels filters by id or name, case-insensitively', () => {
    assert.deepEqual(visibleModels(models, 'GPT').map((m) => m.id), ['gpt-a', 'gpt-b']);
    assert.deepEqual(visibleModels(models, 'alpha').map((m) => m.id), ['gpt-a']);
    assert.equal(visibleModels(models, '  ').length, 3);
  });

  it('toConfigModel drops UI-only fields and copies arrays', () => {
    const c = classify(parse({ data: [{ id: 'r', reasoning_efforts: ['low'] }] }).models, [])[0];
    const out = toConfigModel(c);
    assert.equal('exists' in out, false);
    assert.deepEqual(out.thinking, { mode: 'effort', efforts: ['low'] });
    out.input.push('x');
    assert.deepEqual(c.input, ['text']);
  });

  it('mergeById keeps existing models and appends only new ids', () => {
    const existing = [{ id: 'a', name: 'custom name' }];
    const merged = mergeById(existing, [{ id: 'a', name: 'dup' }, { id: 'b' }, { id: 'b' }]);
    assert.deepEqual(merged, [{ id: 'a', name: 'custom name' }, { id: 'b' }]);
    assert.deepEqual(mergeById(undefined, [{ id: 'z' }]), [{ id: 'z' }]);
  });
});

describe('ModelProbe.requestFor', () => {
  const { requestFor } = ModelProbe;

  it('returns trimmed request parameters for a probeable provider', () => {
    assert.deepEqual(
      requestFor({ baseUrl: ' http://x/v1 ', apiKey: ' sk-1 ', api: 'anthropic-messages' }),
      { blocked: null, baseUrl: 'http://x/v1', apiKey: 'sk-1', api: 'anthropic-messages' },
    );
  });

  it('defaults the protocol to openai-completions', () => {
    assert.equal(requestFor({ baseUrl: 'http://x/v1' }).api, 'openai-completions');
    assert.equal(requestFor({ baseUrl: 'http://x/v1', api: '  ' }).api, 'openai-completions');
  });

  it('blocks gemini before a missing URL (the protocol is the unfixable part)', () => {
    assert.equal(requestFor({ api: 'gemini' }).blocked, 'gemini');
    assert.equal(requestFor({ api: 'gemini', baseUrl: 'http://x' }).blocked, 'gemini');
  });

  it('blocks a missing or blank URL', () => {
    assert.equal(requestFor({}).blocked, 'noUrl');
    assert.equal(requestFor({ baseUrl: '   ' }).blocked, 'noUrl');
  });

  it('only sends the key in API-key auth mode', () => {
    assert.equal(requestFor({ baseUrl: 'http://x', apiKey: 'K', auth: 'oauth' }).apiKey, '');
    assert.equal(requestFor({ baseUrl: 'http://x', apiKey: 'K', auth: 'none' }).apiKey, '');
    assert.equal(requestFor({ baseUrl: 'http://x', apiKey: 'K', auth: 'apiKey' }).apiKey, 'K');
    assert.equal(requestFor({ baseUrl: 'http://x', apiKey: 'K' }).apiKey, 'K');
  });

  it('blocks command keys, but not when auth ignores the key', () => {
    assert.equal(requestFor({ baseUrl: 'http://x', apiKey: '!pass show k' }).blocked, 'commandKey');
    assert.equal(requestFor({ baseUrl: 'http://x', apiKey: '!pass show k', auth: 'oauth' }).blocked, null);
  });

  it('never throws on hand-edited / malformed providers', () => {
    for (const bad of [undefined, null, 5, 'x', [], {}]) {
      assert.doesNotThrow(() => requestFor(bad));
      assert.equal(requestFor(bad).blocked, 'noUrl');
    }
    const r = requestFor({ baseUrl: null, apiKey: 123, auth: {}, api: 7 });
    assert.deepEqual(r, { blocked: 'noUrl', baseUrl: '', apiKey: '', api: 'openai-completions' });
    assert.equal(requestFor({ baseUrl: 'http://x', apiKey: 123 }).apiKey, '');
  });
});

describe('ModelProbe output survives models.yml serialization', () => {
  it('default context lands in the YAML and round-trips', () => {
    const { models } = parse({ data: [{ id: 'm1' }, { id: 'r1', reasoning_efforts: ['low', 'high'] }] });
    const yaml = YamlUtil.dumpModelsYaml({
      providers: { p: { baseUrl: 'http://x/v1', apiKey: '', api: 'openai-completions', models: models.map(toConfigModel) } },
    });
    assert.match(yaml, /contextWindow: 200000/);
    const back = YamlUtil.parseModelsYaml(yaml).providers.p.models;
    assert.equal(back.length, 2);
    assert.equal(back[0].contextWindow, 200000);
  });
});
