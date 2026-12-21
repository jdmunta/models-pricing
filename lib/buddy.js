'use strict';
// AI buddy: answers pricing questions through the AI proxy (OpenAI chat-completions dialect,
// AI_PROXY_URL / AI_PROXY_KEY, any OpenAI-compatible endpoint), grounded in the saved price table.

const cfg = (env) => ({ url: (env.AI_PROXY_URL || '').replace(/\/+$/, ''), key: env.AI_PROXY_KEY || '', model: env.AI_MODEL || '' });
const aiEnabled = (env = process.env) => { const c = cfg(env); return !!(c.url && c.key); };

const yn = (v) => (v === true ? 'y' : v === false ? 'n' : '');

// Compact CSV of the price table so the model can compare and compute costs.
function pricingContext(snapshot, providers) {
  const rows = Object.values((snapshot && snapshot.models) || {})
    .sort((a, b) => a.provider.localeCompare(b.provider) || a.input - b.input)
    .map((m) => [providers[m.provider] ? providers[m.provider].name : m.provider, m.name, m.id, m.input, m.output, m.originalInput, m.originalOutput, m.bedrock ? m.bedrock.input : '', m.bedrock ? m.bedrock.output : '', m.context || '', m.released || '', m.cacheRead ?? '', m.maxOutput || '', yn(m.images), yn(m.tools), yn(m.openWeights), m.expires || '', m.delistedAt ? 'y' : ''].join(','));
  return `Prices last refreshed: ${snapshot && snapshot.lastRefreshed}. USD per 1M tokens.\n` +
    'provider,model,id,input,output,original_input,original_output,bedrock_input,bedrock_output,context_tokens,released,cached_input,max_output_tokens,reads_images,uses_tools,open_weights,end_date,no_longer_listed\n' + rows.join('\n');
}

const SYSTEM = 'You are the AI buddy inside a dashboard that compares LLM model prices across OpenAI, Anthropic, Google, xAI (Grok), Meta and US providers Amazon, Microsoft, NVIDIA, IBM and Perplexity. ' +
  'bedrock_input/bedrock_output are the prices on AWS Bedrock (empty = not on Bedrock). ' +
  'cached_input is the price per 1M input tokens read from the prompt cache (empty = no cache price listed, so cached input costs the normal input price); with a cached share c of input, input cost = tokens x ((1 - c) x input + c x cached_input). Cache-write surcharges are not in the table. context_tokens is the context window and max_output_tokens the longest single reply. reads_images, uses_tools and open_weights are y or n (empty = unknown). end_date is the last day the source plans to list the model: mention it when recommending that model. Do not recommend models with no_longer_listed = y. ' +
  'Answer only from the price table provided; say so when the table does not contain the answer. Be concise and concrete: name exact models and prices, ' +
  'and show the arithmetic when estimating cost (cost = tokens / 1,000,000 x price). "Original" prices are the first prices this dashboard recorded. ' +
  'Prices come from OpenRouter and may differ from a provider\'s direct list price.';

async function chat(messages, { env = process.env, fetchImpl = fetch, timeoutMs = 45000, maxTokens = 900 } = {}) {
  const { url, key, model } = cfg(env);
  const payload = { messages, max_tokens: maxTokens };
  if (model) payload.model = model;
  const r = await fetchImpl(`${url}/v1/chat/completions`, {
    method: 'POST',
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}`, 'x-api-key': key },
    body: JSON.stringify(payload),
  });
  if (!r.ok) throw new Error(`proxy returned HTTP ${r.status}`);
  const j = await r.json();
  const text = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
  if (!text) throw new Error('proxy returned no text');
  return text;
}

async function buddyReply({ message, history = [] } = {}, { snapshot, providers, env = process.env, fetchImpl = fetch } = {}) {
  const msg = String(message == null ? '' : message).trim().slice(0, 2000);
  if (!msg) { const e = new Error('message is required'); e.status = 400; throw e; }
  if (!aiEnabled(env)) {
    return { source: 'fallback', reply: 'The AI buddy is not configured on this server. Set AI_PROXY_URL and AI_PROXY_KEY to enable it.' };
  }
  const messages = [
    { role: 'system', content: SYSTEM + '\n\nPrice table (CSV):\n' + pricingContext(snapshot, providers || {}) },
    ...(Array.isArray(history) ? history : []).slice(-8)
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant'))
      .map((m) => ({ role: m.role, content: String(m.content).slice(0, 2000) })),
    { role: 'user', content: msg },
  ];
  try {
    return { source: 'ai', reply: await chat(messages, { env, fetchImpl }) };
  } catch (e) {
    console.error('[buddy] proxy call failed:', e.message);
    return { source: 'fallback', reply: `The AI buddy cannot reach the AI proxy right now (${e.message}). Try again shortly.` };
  }
}

module.exports = { aiEnabled, pricingContext, buddyReply };
