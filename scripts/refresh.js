'use strict';
// CLI refresh: node scripts/refresh.js  -> updates data/prices.json from the live source.
const fs = require('node:fs');
const { SOURCE_URL, merge, emptySnapshot } = require('../lib/pricing');
const { fetchSource, resolveDataFile } = require('../server');

const file = resolveDataFile();
(async () => {
  const fresh = await fetchSource(fetch, SOURCE_URL);
  let snap;
  try { snap = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { snap = emptySnapshot(); }
  const { snapshot, changes } = merge(snap, fresh);
  fs.writeFileSync(file + '.tmp', JSON.stringify(snapshot, null, 2));
  fs.renameSync(file + '.tmp', file);
  console.log(`Refreshed ${fresh.length} models: ${changes.added.length} new, ${changes.changed.length} price changes, ${changes.unchanged} unchanged.`);
  for (const c of changes.changed) console.log(`  ${c.id}: $${c.from.input}/$${c.from.output} -> $${c.to.input}/$${c.to.output}`);
})().catch((e) => { console.error('Refresh failed:', e.message); process.exit(1); });
