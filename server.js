'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { PROVIDERS, BEDROCK, SOURCE_URL, endpointsUrl, pickBedrock, normalize, emptySnapshot, merge } = require('./lib/pricing');
const { aiEnabled, buddyReply } = require('./lib/buddy');
const { createStats } = require('./lib/stats');

const PUBLIC_DIR = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

function loadSnapshot(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return emptySnapshot();
  }
}

function saveSnapshot(file, snap) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(snap, null, 2));
  fs.renameSync(tmp, file); // atomic: a failed write never leaves a half file
}

function readJson(req, limit = 32 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size <= limit) chunks.push(c); // keep draining past the limit so the client still gets a 413
    });
    req.on('end', () => {
      if (size > limit) { const e = new Error('Request too large'); e.status = 413; return reject(e); }
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { const e = new Error('Invalid JSON'); e.status = 400; reject(e); }
    });
    req.on('error', reject);
  });
}

async function fetchSource(fetchImpl, url) {
  const res = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`Source returned HTTP ${res.status}`);
  const records = normalize(await res.json());
  if (records.length === 0) throw new Error('Source returned no models for the tracked providers');
  await addBedrock(fetchImpl, records);
  return records;
}

// Look up each model's hosts (8 at a time) and attach its AWS Bedrock price. A failed lookup leaves
// bedrock undefined so merge keeps the last known value instead of erasing it.
async function addBedrock(fetchImpl, records, concurrency = 8) {
  let i = 0, failed = 0;
  const worker = async () => {
    while (i < records.length) {
      const r = records[i++];
      try {
        const res = await fetchImpl(endpointsUrl(r.id), { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        r.bedrock = pickBedrock(await res.json());
      } catch { failed++; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, records.length) }, worker));
  if (failed) console.error(`[refresh] Bedrock lookup failed for ${failed} of ${records.length} models; kept previous values`);
}

// Fixed-window counter: allow(key) is false once `max` hits land within `windowMs`.
function limiter(max, windowMs, now = Date.now) {
  const hits = new Map();
  return (key) => {
    const t = now(), h = hits.get(key);
    if (!h || t - h.start >= windowMs) {
      if (hits.size >= 20000) for (const [k, v] of hits) if (t - v.start >= windowMs) hits.delete(k); // bound memory
      if (hits.size >= 20000) hits.clear();
      hits.set(key, { start: t, n: 1 }); return true;
    }
    return ++h.n <= max;
  };
}

// Railway's edge sets X-Real-IP to the caller's address. X-Forwarded-For is not used: its first entry
// comes from the client and could be faked to slip past per-visitor limits.
const clientIp = (req) => String(req.headers['x-real-ip'] || '').trim() || req.socket.remoteAddress || '?';

function createServer({ dataFile = path.join(__dirname, 'data', 'prices.json'), fetchImpl = fetch, sourceUrl = SOURCE_URL, env = process.env, aiFetch = fetch, now = Date.now, stats = createStats({ file: path.join(path.dirname(dataFile), 'stats.json'), now }) } = {}) {
  let refreshing = null;
  // Public page: a refresh within the cooldown returns the saved prices instead of hitting OpenRouter again,
  // and the buddy (which spends the AI proxy key) is capped per visitor and per day.
  const cooldownMs = Number(env.REFRESH_COOLDOWN_MIN ?? 10) * 60e3;
  const buddyPerIp = limiter(Number(env.BUDDY_PER_IP_PER_HOUR ?? 20), 3600e3, now);
  const buddyDaily = limiter(Number(env.BUDDY_DAILY_LIMIT ?? 500), 86400e3, now);
  const hitsPerIp = limiter(300, 3600e3, now); // stops one client inflating the usage counts
  // Site-wide cap per visitor: a normal page load makes about 4 requests, so this only stops floods.
  const reqPerIp = limiter(Number(env.REQ_PER_IP_PER_MIN ?? 240), 60e3, now);

  // Under load, don't re-read and re-serialise files on every request: reuse them until they change on disk.
  const cache = new Map();
  const cached = (file, build) => {
    const m = fs.statSync(file).mtimeMs, c = cache.get(file);
    if (c && c.m === m) return c.v;
    const v = build(); cache.set(file, { m, v }); return v;
  };
  const pricesJson = () => {
    try { return cached(dataFile, () => JSON.stringify(payload(loadSnapshot(dataFile)))); }
    catch { return JSON.stringify(payload(loadSnapshot(dataFile))); } // no file yet
  };
  const who = (req) => ({ ip: clientIp(req), ua: String(req.headers['user-agent'] || '') });

  const refreshNow = () => (refreshing = refreshing || (async () => {
    const fresh = await fetchSource(fetchImpl, sourceUrl);
    const { snapshot, changes } = merge(loadSnapshot(dataFile), fresh);
    saveSnapshot(dataFile, snapshot);
    return { snapshot, changes };
  })().finally(() => { refreshing = null; }));

  const send = (res, code, body) => {
    res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  const payload = (snap, extra = {}) => ({ buddy: aiEnabled(env), providers: PROVIDERS, bedrock: BEDROCK, source: snap.source, lastRefreshed: snap.lastRefreshed, models: Object.values(snap.models), ...extra });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (!reqPerIp(clientIp(req))) {
      res.writeHead(429, { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '60', 'cache-control': 'no-store' });
      return res.end('Too many requests. Please wait a minute and try again.');
    }
    try {
      if (url.pathname === '/api/prices' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        return res.end(pricesJson());
      }
      if (url.pathname === '/api/refresh' && req.method === 'POST') {
        const saved = loadSnapshot(dataFile), age = now() - Date.parse(saved.lastRefreshed || 0);
        if (!refreshing && age < cooldownMs) {
          return send(res, 200, payload(saved, { recentMinutes: Math.floor(age / 60e3), changes: { added: [], changed: [], unchanged: Object.keys(saved.models).length } }));
        }
        try {
          const { snapshot, changes } = await refreshNow(); // concurrent clicks share one upstream fetch
          return send(res, 200, payload(snapshot, { changes }));
        } catch (err) {
          console.error('[refresh] failed:', err.message);
          return send(res, 502, { error: `Refresh failed: ${err.message}. Showing last saved prices.` });
        }
      }
      if (url.pathname === '/api/hit' && req.method === 'POST') {
        const { kind } = await readJson(req, 1024);
        if ((kind === 'visits' || kind === 'tries') && hitsPerIp(clientIp(req))) stats.hit(kind, who(req));
        res.writeHead(204, { 'cache-control': 'no-store' }); return res.end();
      }
      if (url.pathname === '/api/stats' && req.method === 'GET') {
        return send(res, 200, stats.summary());
      }
      if (url.pathname === '/api/buddy' && req.method === 'POST') {
        const body = await readJson(req);
        if (aiEnabled(env) && !(buddyPerIp(clientIp(req)) && buddyDaily('all'))) {
          return send(res, 200, { source: 'limit', reply: 'The pricing buddy has answered a lot of questions recently and is taking a short break. Please try again later; the tables and charts above have the same prices.' });
        }
        stats.hit('questions', who(req));
        const out = await buddyReply(body, { snapshot: loadSnapshot(dataFile), providers: PROVIDERS, env, fetchImpl: aiFetch });
        return send(res, 200, out);
      }
      if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
      const rel = url.pathname === '/' ? 'index.html' : url.pathname === '/stats' ? 'stats.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
      const file = path.join(PUBLIC_DIR, rel);
      if (!file.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        return send(res, 404, { error: 'Not found' });
      }
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin', 'cache-control': 'no-cache' });
      res.end(cached(file, () => fs.readFileSync(file)));
    } catch (err) {
      if (!res.headersSent) send(res, err.status || 500, { error: err.message });
    }
  });
  // Slow-client protection: drop connections that dribble their headers or body.
  server.headersTimeout = 10e3;
  server.requestTimeout = 20e3;
  server.refreshNow = refreshNow;
  server.stats = stats;
  return server;
}

const SEED_FILE = path.join(__dirname, 'data', 'prices.json');

// DATA_FILE lets a host keep the snapshot on a persistent volume; it starts from the bundled seed.
function resolveDataFile(env = process.env) {
  const file = env.DATA_FILE ? path.resolve(env.DATA_FILE) : SEED_FILE;
  if (file !== SEED_FILE && !fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.copyFileSync(SEED_FILE, file);
  }
  return file;
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 21300;
  const dataFile = resolveDataFile();
  const server = createServer({ dataFile });
  server.listen(port, () => console.log(`Models pricing dashboard on http://localhost:${port}`));
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { server.stats.flush(); process.exit(0); }); // keep the last counts on redeploy
  // Keep prices fresh without anyone clicking Refresh: check hourly, refresh when older than AUTO_REFRESH_HOURS (0 = off).
  const maxAgeH = Number(process.env.AUTO_REFRESH_HOURS ?? 24);
  if (maxAgeH > 0) {
    const tick = () => {
      const last = Date.parse(loadSnapshot(dataFile).lastRefreshed || 0);
      if (Date.now() - last < maxAgeH * 3600e3) return;
      server.refreshNow().then(({ changes: c }) => console.log(`[auto-refresh] ${c.added.length} added, ${c.changed.length} changed`),
        (e) => console.error('[auto-refresh] failed:', e.message));
    };
    setTimeout(tick, 30e3).unref(); setInterval(tick, 3600e3).unref();
  }
}

module.exports = { createServer, fetchSource, resolveDataFile, limiter };
