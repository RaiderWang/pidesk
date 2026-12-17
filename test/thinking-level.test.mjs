import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ThinkingLevel as TL } from './helpers/shim.mjs';

describe('ThinkingLevel.normalizeLevels', () => {
  it('keeps an explicit ["off"] (omp: this model cannot think)', () => {
    assert.deepEqual(TL.normalizeLevels(['off']), ['off']);
  });

  it('returns null for non-arrays and lists with nothing usable', () => {
    for (const bad of [undefined, null, 'low', {}, [], ['auto'], ['auto', 'inherit', '', 3, null]]) {
      assert.equal(TL.normalizeLevels(bad), null, JSON.stringify(bad));
    }
  });

  it('puts "off" first, adding it when omp left it out', () => {
    assert.deepEqual(TL.normalizeLevels(['low', 'high']), ['off', 'low', 'high']);
    assert.deepEqual(TL.normalizeLevels(['low', 'off', 'high']), ['off', 'low', 'high']);
  });

  it('de-duplicates, trims and drops auto/inherit and non-strings', () => {
    assert.deepEqual(
      TL.normalizeLevels(['off', 'auto', ' low ', 'low', 'off', 7, 'inherit', 'xhigh', 'persistent']),
      ['off', 'low', 'xhigh', 'persistent'],
    );
  });

  it('does not mutate its input', () => {
    const input = ['low', 'auto'];
    TL.normalizeLevels(input);
    assert.deepEqual(input, ['low', 'auto']);
  });
});

describe('ThinkingLevel.label', () => {
  it('treats empty values as "off"', () => {
    const t = (key) => key;
    for (const v of [null, undefined, '', '  ']) assert.equal(TL.label(v, t), 'chrome.status.thinking.off');
  });

  it('asks the translator for the level key, with the raw id as fallback', () => {
    const calls = [];
    const t = (key, params, fallback) => { calls.push([key, fallback]); return fallback; };
    assert.equal(TL.label('mystery', t), 'mystery');
    assert.deepEqual(calls, [['chrome.status.thinking.mystery', 'mystery']]);
  });

  it('returns the raw id without a translator', () => {
    assert.equal(TL.label('xhigh', null), 'xhigh');
    assert.equal(TL.label(undefined, null), 'off');
  });
});

describe('ThinkingLevel.pickAvailable', () => {
  const DEFAULT = ['off', 'low', 'medium', 'high'];

  it('non-reasoning model wins over everything (authoritative)', () => {
    assert.deepEqual(
      TL.pickAvailable({ reasoning: false, customEfforts: ['low'], reported: ['off', 'high'], modelEfforts: ['low'] }),
      { levels: ['off'], authoritative: true },
    );
  });

  it('models.yml efforts beat omp-reported levels (authoritative, off normalized)', () => {
    assert.deepEqual(
      TL.pickAvailable({ customEfforts: ['off', 'low', 'high'], reported: ['off', 'low', 'xhigh'], reasoning: true }),
      { levels: ['off', 'low', 'high'], authoritative: true },
    );
  });

  it('omp-reported levels beat the model row efforts, so persistent is not masked', () => {
    assert.deepEqual(
      TL.pickAvailable({ reported: ['off', 'low', 'persistent'], modelEfforts: ['low', 'high'], reasoning: true }),
      { levels: ['off', 'low', 'persistent'], authoritative: true },
    );
  });

  it('a reported ["off"] stays ["off"] and authoritative', () => {
    assert.deepEqual(TL.pickAvailable({ reported: ['off'] }), { levels: ['off'], authoritative: true });
  });

  it('model row efforts are only a non-authoritative hint', () => {
    assert.deepEqual(
      TL.pickAvailable({ modelEfforts: ['low', 'high'], reasoning: true }),
      { levels: ['off', 'low', 'high'], authoritative: false },
    );
  });

  it('falls back to the default ladder, non-authoritative', () => {
    for (const args of [undefined, {}, { reasoning: true }, { modelEfforts: [] }, { reported: ['auto'] }]) {
      assert.deepEqual(TL.pickAvailable(args), { levels: DEFAULT, authoritative: false }, JSON.stringify(args));
    }
  });

  it('returns a fresh array for the default ladder', () => {
    const a = TL.pickAvailable().levels;
    a.push('x');
    assert.deepEqual(TL.pickAvailable().levels, DEFAULT);
  });
});
