'use strict';
// Pure pricing logic: normalize source records and merge them into a stored snapshot.

const PROVIDERS = {
  // pricingUrl: the provider's own price list, to double-check; Meta publishes none, so it links its developer platform.
  openai: { name: 'OpenAI', prefixes: ['openai/'], pricingUrl: 'https://developers.openai.com/api/docs/pricing' },
  anthropic: { name: 'Anthropic', prefixes: ['anthropic/'], pricingUrl: 'https://claude.com/pricing' },
  google: { name: 'Google', prefixes: ['google/'], pricingUrl: 'https://aistudio.google.com/docs/pricing' },
  xai: { name: 'xAI (Grok)', prefixes: ['x-ai/'], pricingUrl: 'https://docs.grok.com/developers/models' },
  meta: { name: 'Meta', prefixes: ['meta/', 'meta-llama/'], pricingUrl: 'https://dev.meta.ai/', noPriceList: true }, // Muse uses meta/, Llama meta-llama/
  // US model makers
  amazon: { name: 'Amazon', prefixes: ['amazon/'], pricingUrl: 'https://aws.amazon.com/bedrock/pricing/' },
  microsoft: { name: 'Microsoft', prefixes: ['microsoft/'], pricingUrl: 'https://azure.microsoft.com/en-us/pricing/details/ai-foundry-models/microsoft/' },
  nvidia: { name: 'NVIDIA', prefixes: ['nvidia/'], pricingUrl: 'https://build.nvidia.com/', noPriceList: true },
  ibm: { name: 'IBM', prefixes: ['ibm-granite/'], pricingUrl: 'https://www.ibm.com/products/watsonx-ai/pricing' },
  perplexity: { name: 'Perplexity', prefixes: ['perplexity/'], pricingUrl: 'https://docs.perplexity.ai/docs/getting-started/pricing' },
};

// AWS Bedrock is a host, not a model maker: its prices come from each model's endpoint list.
const BEDROCK = { name: 'AWS Bedrock', pricingUrl: 'https://aws.amazon.com/bedrock/pricing/' };
const endpointsUrl = (id) => `https://openrouter.ai/api/v1/models/${id}/endpoints`;

// From a model's endpoints payload, the cheapest Amazon Bedrock price (regions can differ), or null if not on Bedrock.
function pickBedrock(payload) {
  const eps = payload && payload.data && Array.isArray(payload.data.endpoints) ? payload.data.endpoints : null;
  if (!eps) throw new Error('Unexpected endpoints payload');
  const prices = eps.filter((e) => e && /bedrock/i.test(`${e.provider_name} ${e.tag}`))
    .map((e) => ({ input: perMillion(e.pricing && e.pricing.prompt), output: perMillion(e.pricing && e.pricing.completion) }))
    .filter((p) => p.input !== null && p.output !== null);
  if (!prices.length) return null;
  prices.sort((a, b) => a.input - b.input || a.output - b.output);
  return { ...prices[0], regions: prices.length };
}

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

// Does a source list contain a value? null when the source gives no list (unknown, not "no").
const hasValue = (list, value) => (Array.isArray(list) ? list.includes(value) : null);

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
      // Price per 1M input tokens read from the prompt cache; null when the source lists none
      // (then cached input is billed as normal input). 0 is a real price, e.g. free cache reads.
      cacheRead: m.pricing && m.pricing.input_cache_read != null ? perMillion(m.pricing.input_cache_read) : null,
      context: Number(m.context_length) || null,
      maxOutput: Number(m.top_provider && m.top_provider.max_completion_tokens) || null, // longest single reply, in tokens
      images: hasValue(m.architecture && m.architecture.input_modalities, 'image'),
      tools: hasValue(m.supported_parameters, 'tools'),
      openWeights: typeof m.is_open_weight === 'boolean' ? m.is_open_weight : null,
      expires: /^\d{4}-\d{2}-\d{2}/.test(m.expiration_date) ? m.expiration_date.slice(0, 10) : null, // last day the source plans to list it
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
  const changes = { added: [], changed: [], unchanged: 0, delisted: [] };
  for (const fr of fresh) {
    const prev = next.models[fr.id];
    // bedrock undefined = lookup failed this time: keep what we knew.
    const r = { ...fr, delistedAt: null, bedrock: fr.bedrock !== undefined ? fr.bedrock : (prev && prev.bedrock !== undefined ? prev.bedrock : null) };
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
      next.models[r.id] = { ...prev, ...r };
      changes.unchanged++;
    }
  }
  // Models the source no longer lists stay, with their last price, but marked with when they went missing.
  const listed = new Set(fresh.map((r) => r.id));
  for (const [id, m] of Object.entries(next.models)) {
    if (listed.has(id) || m.delistedAt) continue;
    next.models[id] = { ...m, delistedAt: now };
    changes.delisted.push(id);
  }
  next.lastRefreshed = now;
  return { snapshot: next, changes };
}

function pctChange(original, current) {
  if (!original) return null;
  return Math.round(((current - original) / original) * 1000) / 10;
}

module.exports = { PROVIDERS, BEDROCK, endpointsUrl, pickBedrock, SOURCE_URL, perMillion, providerOf, normalize, emptySnapshot, merge, pctChange };
