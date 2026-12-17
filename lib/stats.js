'use strict';
// Privacy-friendly usage counter: daily totals only. A visitor is a hash of IP + browser + a random
// salt that is replaced every UTC day, so visitors can be counted per day but never identified or
// followed across days. No cookies. Only today's hashes are kept, and only to avoid double counting.
const fs = require('node:fs');
const crypto = require('node:crypto');

const KINDS = ['visits', 'questions', 'tries'];
const BOT = /bot|crawl|spider|slurp|preview|facebookexternalhit|headless|curl|wget|python|node-fetch|go-http/i;
const KEEP_DAYS = 400;

const day = (t) => new Date(t).toISOString().slice(0, 10);

function createStats({ file, now = Date.now, saveDelayMs = 5000 } = {}) {
  let data = { days: {}, today: { date: '', salt: '', seen: [] } };
  try { data = { ...data, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch { /* first run */ }
  let seen = new Set(data.today.seen);
  let timer = null;

  const save = () => {
    timer = null;
    if (!file) return;
    data.today.seen = [...seen];
    const tmp = file + '.tmp';
    try { fs.writeFileSync(tmp, JSON.stringify(data)); fs.renameSync(tmp, file); }
    catch (e) { console.error('[stats] save failed:', e.message); }
  };
  const later = () => { if (!timer) { timer = setTimeout(save, saveDelayMs); timer.unref?.(); } };

  // New UTC day: new salt, forget yesterday's hashes, drop days past KEEP_DAYS.
  const roll = () => {
    const d = day(now());
    if (data.today.date === d) return d;
    data.today = { date: d, salt: crypto.randomBytes(16).toString('hex'), seen: [] };
    seen = new Set();
    const cut = day(now() - KEEP_DAYS * 86400e3);
    for (const k of Object.keys(data.days)) if (k < cut) delete data.days[k];
    return d;
  };

  // kind: 'visits' | 'questions' | 'tries'. Returns false when ignored (bot or unknown kind).
  function hit(kind, { ip = '', ua = '' } = {}) {
    if (!KINDS.includes(kind) || !ua || BOT.test(ua)) return false;
    const d = roll();
    const row = (data.days[d] ||= { visits: 0, visitors: 0, questions: 0, tries: 0 });
    row[kind]++;
    if (kind === 'visits') {
      const id = crypto.createHash('sha256').update(data.today.salt + '|' + ip + '|' + ua).digest('hex').slice(0, 16);
      if (!seen.has(id)) { seen.add(id); row.visitors++; }
    }
    later();
    return true;
  }

  function summary() {
    roll();
    const days = Object.entries(data.days).sort(([a], [b]) => a.localeCompare(b)).map(([date, r]) => ({ date, ...r }));
    const sum = (n) => {
      const cut = n ? day(now() - (n - 1) * 86400e3) : '';
      return days.filter((r) => r.date >= cut).reduce((t, r) => ({ visits: t.visits + r.visits, visitors: t.visitors + r.visitors, questions: t.questions + r.questions, tries: t.tries + r.tries }), { visits: 0, visitors: 0, questions: 0, tries: 0 });
    };
    return { since: days[0]?.date || null, today: sum(1), last7: sum(7), last30: sum(30), all: sum(0), days };
  }

  return { hit, summary, flush: () => { if (timer) clearTimeout(timer); save(); } };
}

module.exports = { createStats, KINDS };
