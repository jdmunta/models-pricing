'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { PROVIDERS, BEDROCK, SOURCE_URL, endpointsUrl, pickBedrock, normalize, emptySnapshot, merge } = require('./lib/pricing');
const { aiEnabled, buddyReply } = require('./lib/buddy');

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

function createServer({ dataFile = path.join(__dirname, 'data', 'prices.json'), fetchImpl = fetch, sourceUrl = SOURCE_URL, env = process.env, aiFetch = fetch } = {}) {
  let refreshing = null;

  const send = (res, code, body) => {
    res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  const payload = (snap, extra = {}) => ({ buddy: aiEnabled(env), providers: PROVIDERS, bedrock: BEDROCK, source: snap.source, lastRefreshed: snap.lastRefreshed, models: Object.values(snap.models), ...extra });

  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    try {
      if (url.pathname === '/api/prices' && req.method === 'GET') {
        return send(res, 200, payload(loadSnapshot(dataFile)));
      }
      if (url.pathname === '/api/refresh' && req.method === 'POST') {
        // Coalesce concurrent clicks into one upstream fetch.
        refreshing = refreshing || (async () => {
          const fresh = await fetchSource(fetchImpl, sourceUrl);
          const { snapshot, changes } = merge(loadSnapshot(dataFile), fresh);
          saveSnapshot(dataFile, snapshot);
          return { snapshot, changes };
        })().finally(() => { refreshing = null; });
        try {
          const { snapshot, changes } = await refreshing;
          return send(res, 200, payload(snapshot, { changes }));
        } catch (err) {
          console.error('[refresh] failed:', err.message);
          return send(res, 502, { error: `Refresh failed: ${err.message}. Showing last saved prices.` });
        }
      }
      if (url.pathname === '/api/buddy' && req.method === 'POST') {
        const body = await readJson(req);
        const out = await buddyReply(body, { snapshot: loadSnapshot(dataFile), providers: PROVIDERS, env, fetchImpl: aiFetch });
        return send(res, 200, out);
      }
      if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
      const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
      const file = path.join(PUBLIC_DIR, rel);
      if (!file.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        return send(res, 404, { error: 'Not found' });
      }
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    } catch (err) {
      if (!res.headersSent) send(res, err.status || 500, { error: err.message });
    }
  });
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
  createServer({ dataFile: resolveDataFile() }).listen(port, () => console.log(`Models pricing dashboard on http://localhost:${port}`));
}

module.exports = { createServer, fetchSource, resolveDataFile };
