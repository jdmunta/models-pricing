'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { buildCurl, hasNative, shellQuote } = require('../public/playground');

const body = (cmd) => JSON.parse(execFileSync('sh', ['-c', `printf '%s' ${cmd.slice(cmd.indexOf("-d '") + 3)}`]).toString());

test('maker API commands use the maker endpoint, key variable and model id', () => {
  const a = buildCurl({ id: 'anthropic/claude-opus-4.5', provider: 'anthropic' }, 'Hi', 'native');
  assert.match(a.command, /^curl https:\/\/api\.anthropic\.com\/v1\/messages/);
  assert.match(a.command, /x-api-key: \$ANTHROPIC_API_KEY/);
  assert.equal(a.model, 'claude-opus-4-5');
  assert.deepEqual(body(a.command), { model: 'claude-opus-4-5', max_tokens: 1024, messages: [{ role: 'user', content: 'Hi' }] });

  const g = buildCurl({ id: 'google/gemini-3.5-flash', provider: 'google' }, 'Hi', 'native');
  assert.match(g.command, /models\/gemini-3\.5-flash:generateContent/);
  assert.equal(g.env, 'GEMINI_API_KEY');

  const o = buildCurl({ id: 'openai/gpt-5.4', provider: 'openai' }, 'Hi', 'native');
  assert.deepEqual(body(o.command), { model: 'gpt-5.4', input: 'Hi' });
  assert.equal(buildCurl({ id: 'x-ai/grok-4.3', provider: 'xai' }, 'Hi', 'native').model, 'grok-4.3');
});

test('makers without a known API, and the openrouter choice, use OpenRouter with the full id', () => {
  assert.equal(hasNative('amazon'), false);
  const n = buildCurl({ id: 'amazon/nova-pro-v1', provider: 'amazon' }, 'Hi', 'native');
  assert.match(n.command, /openrouter\.ai\/api\/v1\/chat\/completions/);
  assert.equal(n.model, 'amazon/nova-pro-v1');
  assert.equal(buildCurl({ id: 'openai/gpt-5.4', provider: 'openai' }, 'Hi', 'openrouter').env, 'OPENROUTER_API_KEY');
});

test('prompts with quotes and shell characters survive the shell unchanged', () => {
  const p = `It's "quoted" $HOME \`whoami\` \\ end`;
  const c = buildCurl({ id: 'x-ai/grok-4.3', provider: 'xai' }, p, 'native');
  assert.equal(body(c.command).messages[0].content, p);
  assert.equal(shellQuote("a'b"), `'a'\\''b'`);
});

test('an empty prompt gets a default; a missing model throws', () => {
  assert.equal(body(buildCurl({ id: 'x-ai/grok-4.3', provider: 'xai' }, '   ', 'native').command).messages[0].content, 'Say hello in one sentence.');
  assert.throws(() => buildCurl(null, 'Hi', 'native'), TypeError);
});
