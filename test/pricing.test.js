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

test('pickBedrock takes the cheapest Bedrock region, null when not hosted, throws on bad payload', () => {
  const { pickBedrock } = require('../lib/pricing');
  const ep = (provider_name, tag, p, c) => ({ provider_name, tag, pricing: { prompt: String(p), completion: String(c) } });
  assert.deepEqual(pickBedrock({ data: { endpoints: [
    ep('Azure', 'azure', 0.0000005, 0.000001),
    ep('Amazon Bedrock', 'amazon-bedrock/eu-west-1', 0.00000018, 0.0000007),
    ep('Amazon Bedrock', 'amazon-bedrock', 0.00000015, 0.0000006),
  ] } }), { input: 0.15, output: 0.6, regions: 2 });
  assert.equal(pickBedrock({ data: { endpoints: [ep('Anthropic', 'anthropic', 1, 1)] } }), null);
  assert.throws(() => pickBedrock({}), /Unexpected/);
});

test('merge keeps the last known Bedrock price when a lookup failed, and updates it otherwise', () => {
  const base = { id: 'amazon/nova', provider: 'amazon', name: 'Nova', input: 1, output: 2, context: 1, released: null };
  const r1 = merge(emptySnapshot(), [{ ...base, bedrock: { input: 1, output: 2, regions: 1 } }], 't1');
  const r2 = merge(r1.snapshot, [{ ...base }], 't2'); // lookup failed -> undefined
  assert.deepEqual(r2.snapshot.models['amazon/nova'].bedrock, { input: 1, output: 2, regions: 1 });
  const r3 = merge(r2.snapshot, [{ ...base, bedrock: null }], 't3'); // no longer on Bedrock
  assert.equal(r3.snapshot.models['amazon/nova'].bedrock, null);
});

test('normalize maps the US providers and drops negative (dynamic) prices', () => {
  const out = normalize(src([m('amazon/nova-pro-v1', 0.0000008, 0.0000032), m('microsoft/phi-4', 0.00000007, 0.00000014),
    m('nvidia/nemotron', 0.00000006, 0.00000024), m('ibm-granite/granite', 0.00000006, 0.00000015), m('perplexity/sonar', 0.000001, 0.000001),
    m('nvidia/switchyard', -1, -1)]));
  assert.deepEqual(out.map((r) => r.provider), ['amazon', 'microsoft', 'nvidia', 'ibm', 'perplexity']);
});

test('cached-input price: kept when listed (including 0), null when absent or invalid, and updated on merge', () => {
  const rec = (pricing) => normalize({ data: [{ id: 'anthropic/claude-x', name: 'Anthropic: Claude X', pricing: { prompt: '0.000005', completion: '0.000025', ...pricing } }] })[0];
  assert.equal(rec({ input_cache_read: '0.0000005' }).cacheRead, 0.5);
  assert.equal(rec({ input_cache_read: '0' }).cacheRead, 0);
  assert.equal(rec({}).cacheRead, null);
  assert.equal(rec({ input_cache_read: '-1' }).cacheRead, null);
  const first = merge(emptySnapshot(), [rec({})], 't1').snapshot;
  const second = merge(first, [rec({ input_cache_read: '0.0000005' })], 't2').snapshot; // price unchanged, cache price appears
  assert.equal(second.models['anthropic/claude-x'].cacheRead, 0.5);
});

test('max output: read from the source, null when absent, and updated on merge when prices are unchanged', () => {
  const rec = (extra) => normalize(src([m('openai/gpt-x', 0.000002, 0.00001, extra)]))[0];
  assert.equal(rec({ top_provider: { max_completion_tokens: 128000 } }).maxOutput, 128000);
  assert.equal(rec({ top_provider: { max_completion_tokens: null } }).maxOutput, null);
  assert.equal(rec({}).maxOutput, null);
  const first = merge(emptySnapshot(), [rec({})], 't1').snapshot;
  const second = merge(first, [rec({ top_provider: { max_completion_tokens: 128000 } })], 't2').snapshot;
  assert.equal(second.models['openai/gpt-x'].maxOutput, 128000);
});

test('capabilities: true or false from the source, null when it does not say, and updated on merge', () => {
  const rec = (extra) => normalize(src([m('openai/gpt-x', 0.000002, 0.00001, extra)]))[0];
  const pick = ({ images, tools, openWeights }) => ({ images, tools, openWeights });
  const full = rec({ architecture: { input_modalities: ['text', 'image'] }, supported_parameters: ['max_tokens'], is_open_weight: false });
  assert.deepEqual(pick(full), { images: true, tools: false, openWeights: false });
  assert.deepEqual(pick(rec({})), { images: null, tools: null, openWeights: null });
  const s = merge(merge(emptySnapshot(), [rec({})], 't1').snapshot, [full], 't2').snapshot.models['openai/gpt-x'];
  assert.deepEqual(pick(s), { images: true, tools: false, openWeights: false });
  assert.equal(s.firstSeen, 't1'); assert.equal(s.originalInput, 2); assert.equal(s.history.length, 1);
});

test('a model the source stops listing is kept and marked once, and unmarked if it returns', () => {
  const both = normalize(src([m('openai/a', 0.000002, 0.00001), m('openai/b', 0.000001, 0.000002)]));
  const r1 = merge(emptySnapshot(), both, 't1');
  const r2 = merge(r1.snapshot, both.slice(0, 1), 't2');
  assert.deepEqual(r2.changes.delisted, ['openai/b']);
  assert.equal(r2.snapshot.models['openai/b'].delistedAt, 't2');
  assert.equal(r2.snapshot.models['openai/b'].input, 1);
  const r3 = merge(r2.snapshot, both.slice(0, 1), 't3');
  assert.deepEqual(r3.changes.delisted, []);
  assert.equal(r3.snapshot.models['openai/b'].delistedAt, 't2', 'keeps the date it first went missing');
  assert.equal(merge(r3.snapshot, both, 't4').snapshot.models['openai/b'].delistedAt, null);
  assert.equal(r1.snapshot.models['openai/b'].delistedAt, null, 'merge must not mutate the old snapshot');
});

test('end date: kept as a day, null when absent or malformed', () => {
  const e = (expiration_date) => normalize(src([m('openai/a', 0.000002, 0.00001, { expiration_date })]))[0].expires;
  assert.equal(e('2026-12-28'), '2026-12-28'); assert.equal(e('2026-12-28T10:00:00Z'), '2026-12-28');
  assert.equal(e(null), null); assert.equal(e('soon'), null); assert.equal(e(undefined), null);
});
