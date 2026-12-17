'use strict';
// Pure pricing logic: normalize source records and merge them into a stored snapshot.

const PROVIDERS = {
  // pricingUrl: the provider's own price list, to double-check; Meta publishes none, so it links its developer platform.
  openai: { name: 'OpenAI', prefixes: ['openai/'], pricingUrl: 'https://developers.openai.com/api/docs/pricing' },
  anthropic: { name: 'Anthropic', prefixes: ['anthropic/'], pricingUrl: 'https://claude.com/pricing' },
  google: { name: 'Google', prefixes: ['google/'], pricingUrl: 'https://aistudio.google.com/docs/pricing' },
  xai: { name: 'xAI (Grok)', prefixes: ['x-ai/'], pricingUrl: 'https://docs.grok.com/developers/models' },
  meta: { name: 'Meta', prefixes: ['meta/', 'meta-llama/'], pricingUrl: 'https://dev.meta.ai/', noPriceList: true }, // Muse uses meta/, Llama meta-llama/
};

const SOURCE_URL = 'https://openrouter.ai/api/v1/models';

// Round a $/1M-token value to strip float noise (0.09999999 -> 0.1).
function perMillion(perToken) {
  const n = Number(perToken);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 1e6 * 1e4) / 1e4;
}

function providerOf(id) {
  for (const [key, p] of Object.entries(PROVIDERS)) if (p.prefixes.some((x) => id.startsWith(x))) return key;
  return null;
}

// Turn the source API payload into a list of comparable text models.
// Skips routing variants (":batch", ":free", ...) and models with no token price (image/audio/music).
function normalize(payload) {
  const list = payload && Array.isArray(payload.data) ? payload.data : null;
  if (!list) throw new Error('Unexpected source payload: missing data[]');
  const out = [];
  for (const m of list) {
    if (!m || typeof m.id !== 'string' || m.id.includes(':')) continue;
    const provider = providerOf(m.id);
    if (!provider) continue;
    const input = perMillion(m.pricing && m.pricing.prompt);
    const output = perMillion(m.pricing && m.pricing.completion);
    if (input === null || output === null || (input === 0 && output === 0)) continue;
    out.push({
      id: m.id,
      provider,
      name: String(m.name || m.id).replace(/^[^:]+:\s*/, ''),
      input,
      output,
      context: Number(m.context_length) || null,
      released: m.created ? new Date(m.created * 1000).toISOString().slice(0, 10) : null,
    });
  }
  return out;
}

function emptySnapshot() {
  return { source: SOURCE_URL, lastRefreshed: null, models: {} };
}

// Merge fresh records into the snapshot. The first price ever recorded for a model
// is kept as its original price; every price change is appended to history.
function merge(snapshot, fresh, now = new Date().toISOString()) {
  const next = { ...emptySnapshot(), ...snapshot, models: { ...(snapshot && snapshot.models) } };
  const changes = { added: [], changed: [], unchanged: 0 };
  for (const r of fresh) {
    const prev = next.models[r.id];
    if (!prev) {
      next.models[r.id] = {
        ...r,
        originalInput: r.input,
        originalOutput: r.output,
        firstSeen: now,
        lastChanged: null,
        history: [{ at: now, input: r.input, output: r.output }],
      };
      changes.added.push(r.id);
    } else if (prev.input !== r.input || prev.output !== r.output) {
      next.models[r.id] = {
        ...prev,
        ...r,
        lastChanged: now,
        history: [...(prev.history || []), { at: now, input: r.input, output: r.output }],
      };
      changes.changed.push({ id: r.id, from: { input: prev.input, output: prev.output }, to: { input: r.input, output: r.output } });
    } else {
      next.models[r.id] = { ...prev, name: r.name, context: r.context, released: r.released };
      changes.unchanged++;
    }
  }
  next.lastRefreshed = now;
  return { snapshot: next, changes };
}

function pctChange(original, current) {
  if (!original) return null;
  return Math.round(((current - original) / original) * 1000) / 10;
}

module.exports = { PROVIDERS, SOURCE_URL, perMillion, providerOf, normalize, emptySnapshot, merge, pctChange };
