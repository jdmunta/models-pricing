'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalize, merge, emptySnapshot, perMillion, pctChange } = require('../lib/pricing');

const src = (models) => ({ data: models });
const m = (id, prompt, completion, extra = {}) => ({ id, name: 'X: ' + id, pricing: { prompt: String(prompt), completion: String(completion) }, context_length: 1000, created: 1700000000, ...extra });

test('perMillion converts per-token USD and strips float noise', () => {
  assert.equal(perMillion('0.0000001'), 0.1);
  assert.equal(perMillion(0.09999999999999999 / 1e6), 0.1);
  assert.equal(perMillion('-1'), null);
  assert.equal(perMillion('abc'), null);
});

test('normalize keeps the 5 providers, drops variants, other vendors and unpriced models', () => {
  const out = normalize(src([
    m('openai/gpt-x', 0.000002, 0.00001), m('anthropic/claude-y', 0.000003, 0.000015),
    m('google/gemini-z', 0.000001, 0.000004), m('x-ai/grok-q', 0.000002, 0.000006),
    m('meta-llama/llama-w', 0.0000001, 0.0000003),
    m('meta/muse-v', 0.0000001, 0.0000005),
    m('openai/gpt-x:batch', 0.000001, 0.000005), m('mistralai/m', 0.000001, 0.000001),
    m('google/lyria', 0, 0), { id: 'openai/broken' }, m('~openai/gpt-latest', 0.000001, 0.000001), m('metaphor/x', 0.000001, 0.000001),
  ]));
  assert.deepEqual(out.map((r) => r.provider), ['openai', 'anthropic', 'google', 'xai', 'meta', 'meta']);
  assert.equal(out[0].input, 2); assert.equal(out[0].output, 10);
  assert.equal(out[0].name, 'openai/gpt-x');
  assert.equal(out[0].released, '2023-11-14');
});

test('normalize rejects an unexpected payload', () => {
  assert.throws(() => normalize({}), /missing data/);
  assert.throws(() => normalize(null), /missing data/);
});

test('merge records the first price as original and keeps it across price changes', () => {
  const a = normalize(src([m('openai/gpt-x', 0.000002, 0.00001)]));
  const r1 = merge(emptySnapshot(), a, 't1');
  assert.deepEqual(r1.changes.added, ['openai/gpt-x']);
  const rec1 = r1.snapshot.models['openai/gpt-x'];
  assert.equal(rec1.originalInput, 2); assert.equal(rec1.originalOutput, 10);

  const b = normalize(src([m('openai/gpt-x', 0.000001, 0.000008)]));
  const r2 = merge(r1.snapshot, b, 't2');
  const rec2 = r2.snapshot.models['openai/gpt-x'];
  assert.equal(rec2.input, 1); assert.equal(rec2.output, 8);
  assert.equal(rec2.originalInput, 2); assert.equal(rec2.originalOutput, 10);
  assert.equal(rec2.firstSeen, 't1'); assert.equal(rec2.lastChanged, 't2');
  assert.equal(rec2.history.length, 2);
  assert.deepEqual(r2.changes.changed, [{ id: 'openai/gpt-x', from: { input: 2, output: 10 }, to: { input: 1, output: 8 } }]);
  assert.equal(r2.snapshot.lastRefreshed, 't2');
  assert.equal(r1.snapshot.models['openai/gpt-x'].input, 2, 'merge must not mutate the old snapshot');
});

test('merge with unchanged prices reports no changes and keeps models missing from the source', () => {
  const a = normalize(src([m('openai/gpt-x', 0.000002, 0.00001), m('google/g', 0.000001, 0.000001)]));
  const r1 = merge(emptySnapshot(), a, 't1');
  const r2 = merge(r1.snapshot, a.slice(0, 1), 't2');
  assert.equal(r2.changes.unchanged, 1);
  assert.equal(r2.changes.changed.length, 0);
  assert.ok(r2.snapshot.models['google/g'], 'model dropped by the source is kept');
});

test('pctChange', () => {
  assert.equal(pctChange(10, 5), -50);
  assert.equal(pctChange(0, 5), null);
});

test('every provider has an https pricing link and at least one id prefix', () => {
  const { PROVIDERS } = require('../lib/pricing');
  for (const p of Object.values(PROVIDERS)) {
    assert.match(p.pricingUrl, /^https:\/\//);
    assert.ok(p.prefixes.length > 0);
  }
});
