'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server');

const payload = (input) => ({ data: [
  { id: 'openai/gpt-x', name: 'OpenAI: GPT X', pricing: { prompt: String(input / 1e6), completion: '0.00001' }, context_length: 1000, created: 1700000000 },
  { id: 'meta-llama/llama-w', name: 'Meta: Llama W', pricing: { prompt: '0.0000001', completion: '0.0000003' }, context_length: 1000, created: 1700000000 },
] });

// Fake upstream: models list for the source URL, an endpoints list (GPT X on Bedrock) for per-model lookups.
const withEndpoints = (models) => async (url) => {
  if (String(url).endsWith('/endpoints')) {
    const onBedrock = String(url).includes('openai/gpt-x');
    return { ok: true, json: async () => ({ data: { endpoints: onBedrock ? [{ provider_name: 'Amazon Bedrock', tag: 'amazon-bedrock', pricing: { prompt: '0.0000018', completion: '0.000009' } }] : [] } }) };
  }
  return models(url);
};

async function start(fetchImpl) {
  fetchImpl = withEndpoints(fetchImpl);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-'));
  const dataFile = path.join(dir, 'prices.json');
  const server = createServer({ dataFile, fetchImpl, env: { REFRESH_COOLDOWN_MIN: '0' } });
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, dataFile, close: () => new Promise((r) => server.close(r)) };
}

test('refresh fetches, saves and later reports price changes against the original', async () => {
  let price = 2;
  const s = await start(async () => ({ ok: true, json: async () => payload(price) }));
  try {
    let r = await fetch(s.base + '/api/prices').then((x) => x.json());
    assert.equal(r.models.length, 0);
    r = await fetch(s.base + '/api/refresh', { method: 'POST' }).then((x) => x.json());
    assert.equal(r.changes.added.length, 2);
    price = 1.5;
    r = await fetch(s.base + '/api/refresh', { method: 'POST' }).then((x) => x.json());
    assert.equal(r.changes.changed.length, 1);
    const g = (await fetch(s.base + '/api/prices').then((x) => x.json())).models.find((m) => m.id === 'openai/gpt-x');
    assert.equal(g.input, 1.5); assert.equal(g.originalInput, 2);
    assert.deepEqual(g.bedrock, { input: 1.8, output: 9, regions: 1 });
    const l = (await fetch(s.base + '/api/prices').then((x) => x.json())).models.find((m) => m.id === 'meta-llama/llama-w');
    assert.equal(l.bedrock, null);
  } finally { await s.close(); }
});

test('failed refresh returns 502 and leaves saved prices untouched', async () => {
  let fail = false;
  const s = await start(async () => { if (fail) throw new Error('network down'); return { ok: true, json: async () => payload(2) }; });
  try {
    await fetch(s.base + '/api/refresh', { method: 'POST' });
    const before = fs.readFileSync(s.dataFile, 'utf8');
    fail = true;
    const res = await fetch(s.base + '/api/refresh', { method: 'POST' });
    assert.equal(res.status, 502);
    assert.match((await res.json()).error, /network down/);
    assert.equal(fs.readFileSync(s.dataFile, 'utf8'), before);
  } finally { await s.close(); }
});

test('upstream HTTP error and empty result are reported as failures', async () => {
  const s1 = await start(async () => ({ ok: false, status: 503 }));
  const s2 = await start(async () => ({ ok: true, json: async () => ({ data: [] }) }));
  try {
    assert.equal((await fetch(s1.base + '/api/refresh', { method: 'POST' })).status, 502);
    const r = await fetch(s2.base + '/api/refresh', { method: 'POST' });
    assert.equal(r.status, 502);
    assert.match((await r.json()).error, /no models/);
  } finally { await s1.close(); await s2.close(); }
});

test('static files are served and path traversal is refused', async () => {
  const s = await start(async () => ({ ok: true, json: async () => payload(2) }));
  try {
    const r = await fetch(s.base + '/');
    assert.equal(r.status, 200);
    assert.match(await r.text(), /Refresh prices/);
    assert.equal((await fetch(s.base + '/..%2fserver.js')).status, 404);
  } finally { await s.close(); }
});

test('resolveDataFile seeds a new DATA_FILE from the bundled snapshot and never overwrites it', () => {
  const { resolveDataFile } = require('../server');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mp-')), 'vol', 'prices.json');
  assert.equal(resolveDataFile({ DATA_FILE: file }), file);
  assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).models);
  fs.writeFileSync(file, '{"models":{}}');
  resolveDataFile({ DATA_FILE: file });
  assert.equal(fs.readFileSync(file, 'utf8'), '{"models":{}}');
});

test('buddy endpoint: grounded proxy call, fallback without config, validation', async () => {
  const { createServer: cs } = require('../server');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-'));
  const dataFile = path.join(dir, 'prices.json');
  let seen;
  const aiFetch = async (u, opts) => { seen = { u, opts, body: JSON.parse(opts.body) }; return { ok: true, json: async () => ({ choices: [{ message: { content: 'GPT X is cheapest.' } }] }) }; };
  const env = { AI_PROXY_URL: 'https://proxy.example/', AI_PROXY_KEY: 'k' };
  const on = cs({ dataFile, fetchImpl: async () => ({ ok: true, json: async () => payload(2) }), env, aiFetch });
  const off = cs({ dataFile, env: {} });
  await Promise.all([on, off].map((s) => new Promise((r) => s.listen(0, r))));
  const b = (s) => `http://127.0.0.1:${s.address().port}`;
  const post = (s, p, body) => fetch(b(s) + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  try {
    await post(on, '/api/refresh');
    assert.equal((await fetch(b(on) + '/api/prices').then((x) => x.json())).buddy, true);
    const r = await post(on, '/api/buddy', JSON.stringify({ message: 'cheapest?' })).then((x) => x.json());
    assert.deepEqual(r, { source: 'ai', reply: 'GPT X is cheapest.' });
    assert.equal(seen.u, 'https://proxy.example/v1/chat/completions');
    assert.equal(seen.opts.headers.authorization, 'Bearer k');
    assert.match(seen.body.messages[0].content, /openai\/gpt-x,2,10,2,10/);
    assert.equal((await post(off, '/api/buddy', JSON.stringify({ message: 'hi' })).then((x) => x.json())).source, 'fallback');
    assert.equal((await post(on, '/api/buddy', JSON.stringify({ message: '  ' }))).status, 400);
    assert.equal((await post(on, '/api/buddy', '{bad')).status, 400);
    assert.equal((await post(on, '/api/buddy', JSON.stringify({ message: 'x'.repeat(40000) }))).status, 413);
  } finally { await Promise.all([on, off].map((s) => new Promise((r) => s.close(r)))); }
});

test('buddy falls back when the proxy fails', async () => {
  const { buddyReply } = require('../lib/buddy');
  const r = await buddyReply({ message: 'hi' }, { snapshot: { models: {} }, providers: {}, env: { AI_PROXY_URL: 'u', AI_PROXY_KEY: 'k' }, fetchImpl: async () => ({ ok: false, status: 500 }) });
  assert.equal(r.source, 'fallback'); assert.match(r.reply, /HTTP 500/);
});

test('refresh within the cooldown returns saved prices without calling upstream', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-'));
  const dataFile = path.join(dir, 'prices.json');
  let calls = 0, t = Date.parse('2026-12-17T00:00:00Z');
  const fetchImpl = withEndpoints(async () => { calls++; return { ok: true, json: async () => payload(2) }; });
  const s = createServer({ dataFile, fetchImpl, env: { REFRESH_COOLDOWN_MIN: '10' }, now: () => t });
  await new Promise((r) => s.listen(0, r));
  const post = () => fetch(`http://127.0.0.1:${s.address().port}/api/refresh`, { method: 'POST' }).then((x) => x.json());
  try {
    await post(); assert.equal(calls, 1);
    t = Date.now() + 3 * 60e3; // saved lastRefreshed is real time; 3 minutes later
    const r = await post();
    assert.equal(calls, 1); assert.equal(r.recentMinutes, 3); assert.equal(r.models.length, 2);
    t = Date.now() + 11 * 60e3;
    await post(); assert.equal(calls, 2);
  } finally { await new Promise((r) => s.close(r)); }
});

test('buddy is capped per visitor and per day without calling the proxy', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-'));
  let proxied = 0;
  const aiFetch = async () => { proxied++; return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) }; };
  const env = { AI_PROXY_URL: 'https://proxy.example', AI_PROXY_KEY: 'k', BUDDY_PER_IP_PER_HOUR: '2', BUDDY_DAILY_LIMIT: '3' };
  const s = createServer({ dataFile: path.join(dir, 'prices.json'), env, aiFetch });
  await new Promise((r) => s.listen(0, r));
  const ask = (ip) => fetch(`http://127.0.0.1:${s.address().port}/api/buddy`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-real-ip': ip }, body: JSON.stringify({ message: 'hi' }) }).then((x) => x.json());
  try {
    assert.equal((await ask('1.1.1.1')).source, 'ai');
    assert.equal((await ask('1.1.1.1')).source, 'ai');
    assert.equal((await ask('1.1.1.1')).source, 'limit'); // third from the same visitor
    assert.equal((await ask('2.2.2.2')).source, 'ai');   // daily total now 3
    assert.equal((await ask('3.3.3.3')).source, 'limit'); // daily cap
    assert.equal(proxied, 3);
  } finally { await new Promise((r) => s.close(r)); }
});

test('site-wide per-visitor cap returns 429 and uses the real address, not X-Forwarded-For', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-'));
  const s = createServer({ dataFile: path.join(dir, 'prices.json'), env: { REQ_PER_IP_PER_MIN: '3' } });
  await new Promise((r) => s.listen(0, r));
  const get = (h) => fetch(`http://127.0.0.1:${s.address().port}/api/prices`, { headers: h });
  try {
    for (let i = 0; i < 3; i++) assert.equal((await get({ 'x-real-ip': '7.7.7.7', 'x-forwarded-for': `10.0.0.${i}` })).status, 200);
    const r = await get({ 'x-real-ip': '7.7.7.7', 'x-forwarded-for': '10.0.0.99' }); // faking X-Forwarded-For doesn't help
    assert.equal(r.status, 429); assert.equal(r.headers.get('retry-after'), '60');
    assert.equal((await get({ 'x-real-ip': '8.8.8.8' })).status, 200); // other visitors unaffected
  } finally { await new Promise((r) => s.close(r)); }
});
