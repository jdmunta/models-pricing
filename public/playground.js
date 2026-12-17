// Builds copy-and-run curl commands for a model: the maker's own API where we know its request shape,
// and OpenRouter (one key, every model on this page) as the universal fallback.
// Works in the browser (window.Playground) and in Node tests (module.exports).
(function (root) {
  const shellQuote = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";

  // Maker APIs. modelId maps the OpenRouter id to the maker's own id; check the maker's docs if a call 404s.
  const NATIVE = {
    openai: {
      label: 'OpenAI API', env: 'OPENAI_API_KEY', keyUrl: 'https://platform.openai.com/api-keys',
      url: 'https://api.openai.com/v1/responses',
      headers: (env) => [`Authorization: Bearer $${env}`],
      body: (model, prompt) => ({ model, input: prompt }),
      modelId: (id) => id.replace(/^openai\//, ''),
    },
    anthropic: {
      label: 'Claude API', env: 'ANTHROPIC_API_KEY', keyUrl: 'https://platform.claude.com/settings/keys',
      url: 'https://api.anthropic.com/v1/messages',
      headers: (env) => [`x-api-key: $${env}`, 'anthropic-version: 2026-10-21'],
      body: (model, prompt) => ({ model, max_tokens: 1024, messages: [{ role: 'user', content: prompt }] }),
      modelId: (id) => id.replace(/^anthropic\//, '').replace(/\./g, '-'),
    },
    google: {
      label: 'Gemini API', env: 'GEMINI_API_KEY', keyUrl: 'https://aistudio.google.com/apikey',
      url: (model) => `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      headers: (env) => [`x-goog-api-key: $${env}`],
      body: (model, prompt) => ({ contents: [{ parts: [{ text: prompt }] }] }),
      modelId: (id) => id.replace(/^google\//, ''),
    },
    xai: {
      label: 'xAI API', env: 'XAI_API_KEY', keyUrl: 'https://console.x.ai',
      url: 'https://api.x.ai/v1/chat/completions',
      headers: (env) => [`Authorization: Bearer $${env}`],
      body: (model, prompt) => ({ model, messages: [{ role: 'user', content: prompt }] }),
      modelId: (id) => id.replace(/^x-ai\//, ''),
    },
    perplexity: {
      label: 'Perplexity API', env: 'PERPLEXITY_API_KEY', keyUrl: 'https://www.perplexity.ai/account/api/keys',
      url: 'https://api.perplexity.ai/chat/completions',
      headers: (env) => [`Authorization: Bearer $${env}`],
      body: (model, prompt) => ({ model, messages: [{ role: 'user', content: prompt }] }),
      modelId: (id) => id.replace(/^perplexity\//, ''),
    },
  };

  const OPENROUTER = {
    label: 'OpenRouter', env: 'OPENROUTER_API_KEY', keyUrl: 'https://openrouter.ai/keys',
    url: 'https://openrouter.ai/api/v1/chat/completions',
    headers: (env) => [`Authorization: Bearer $${env}`],
    body: (model, prompt) => ({ model, messages: [{ role: 'user', content: prompt }] }),
    modelId: (id) => id,
  };

  const hasNative = (provider) => Object.prototype.hasOwnProperty.call(NATIVE, provider);

  // via: 'native' | 'openrouter'. Returns { command, env, keyUrl, label, model }.
  function buildCurl(model, prompt, via) {
    if (!model || typeof model.id !== 'string') throw new TypeError('model with an id is required');
    const api = via === 'native' && hasNative(model.provider) ? NATIVE[model.provider] : OPENROUTER;
    const text = String(prompt ?? '').trim() || 'Say hello in one sentence.';
    const id = api.modelId(model.id);
    const url = typeof api.url === 'function' ? api.url(id) : api.url;
    const lines = [`curl ${url}`, ...api.headers(api.env).map((h) => `-H "${h}"`), '-H "Content-Type: application/json"',
      `-d ${shellQuote(JSON.stringify(api.body(id, text), null, 2))}`];
    return { command: lines.join(' \\\n  '), env: api.env, keyUrl: api.keyUrl, label: api.label, model: id };
  }

  const api = { buildCurl, hasNative, shellQuote, NATIVE, OPENROUTER };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.Playground = api;
})(typeof window !== 'undefined' ? window : globalThis);
