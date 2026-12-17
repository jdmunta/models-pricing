'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStats } = require('../lib/stats');
const { createServer } = require('../server');

const UA = 'Mozilla/5.0 (Macintosh) Safari/605';
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mp-st-')), 'stats.json');

test('counts visits, unique visitors per day, questions and tries; ignores bots and unknown kinds', () => {
  let t = Date.parse('2026-12-17T10:00:00Z');
  const s = createStats({ file: tmp(), now: () => t });
  s.hit('visits', { ip: '1.1.1.1', ua: UA }); s.hit('visits', { ip: '1.1.1.1', ua: UA }); s.hit('visits', { ip: '2.2.2.2', ua: UA });
  s.hit('questions', { ip: '1.1.1.1', ua: UA }); s.hit('tries', { ip: '2.2.2.2', ua: UA });
  assert.equal(s.hit('visits', { ip: '3.3.3.3', ua: 'Googlebot/2.1' }), false);
  assert.equal(s.hit('visits', { ip: '3.3.3.3', ua: '' }), false);
  assert.equal(s.hit('admin', { ip: '3.3.3.3', ua: UA }), false);
  assert.deepEqual(s.summary().today, { visits: 3, visitors: 2, questions: 1, tries: 1 });
  t += 86400e3; // next day: the same person counts again as a visitor of that day
  s.hit('visits', { ip: '1.1.1.1', ua: UA });
  const sum = s.summary();
  assert.deepEqual(sum.today, { visits: 1, visitors: 1, questions: 0, tries: 0 });
  assert.equal(sum.last7.visitors, 3); assert.equal(sum.all.visits, 4); assert.equal(sum.since, '2026-12-17');
});

test('saved counts survive a restart and same-day visitors are not double counted; no IPs stored', () => {
  const file = tmp(), t = Date.parse('2026-12-17T10:00:00Z');
  const a = createStats({ file, now: () => t });
  a.hit('visits', { ip: '9.9.9.9', ua: UA }); a.flush();
  const raw = fs.readFileSync(file, 'utf8');
  assert.ok(!raw.includes('9.9.9.9') && !raw.includes('Safari'));
  const b = createStats({ file, now: () => t });
  b.hit('visits', { ip: '9.9.9.9', ua: UA });
  assert.deepEqual(b.summary().today, { visits: 2, visitors: 1, questions: 0, tries: 0 });
});

test('hit, stats and /stats endpoints', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-'));
  const server = createServer({ dataFile: path.join(dir, 'prices.json'), env: {} });
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const hit = (kind, ua = UA) => fetch(base + '/api/hit', { method: 'POST', headers: { 'user-agent': ua }, body: JSON.stringify({ kind }) });
  try {
    assert.equal((await hit('visits')).status, 204);
    await hit('tries'); await hit('questions'); // questions only count server-side from the assistant
    await fetch(base + '/api/buddy', { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': UA }, body: JSON.stringify({ message: 'hi' }) });
    const s = await fetch(base + '/api/stats').then((r) => r.json());
    assert.deepEqual(s.today, { visits: 1, visitors: 1, questions: 1, tries: 1 });
    assert.equal((await fetch(base + '/api/hit', { method: 'POST', body: 'x'.repeat(5000) })).status, 413);
    const page = await fetch(base + '/stats');
    assert.equal(page.status, 200); assert.match(await page.text(), /<h1>Usage stats<\/h1>/);
  } finally { server.stats.flush(); await new Promise((r) => server.close(r)); }
});
