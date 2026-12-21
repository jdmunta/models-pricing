'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { encode, decode, DEFAULTS, SORTS, CACHE, VIEWS } = require('../public/share');

test('a view survives the round trip through a link', () => {
  const v = { inM: 200, outM: 0.5, cache: 90, view: 'top', hl: 'google', providers: ['anthropic', 'openai'], bedrock: true, changed: true, q: 'opus & "5.5" #é', sort: 'context', dir: 'desc' };
  assert.deepEqual(decode('?' + encode(v)), v);
  assert.equal(decode('?' + encode({ inM: 0 })).inM, 0, 'zero is a real volume, not "missing"');
});

test('defaults are left out of the link, and a plain address is not a shared view', () => {
  assert.equal(encode({}), '');
  assert.equal(encode({ cache: 90 }), 'cache=90');
  assert.equal(decode(''), null);
  assert.equal(decode('?utm_source=slack'), null);
  assert.deepEqual(decode('?cache=90'), { ...DEFAULTS, cache: 90 }, 'missing settings are the defaults, not the visitor\'s own');
});

test('invalid settings fall back to defaults instead of reaching the page', () => {
  const v = decode('?in=-5&out=abc&cache=33&view=x&hl=<b>&p=openai.<script>..openai&sort=__proto__&dir=up&bedrock=yes');
  assert.deepEqual(v, { ...DEFAULTS, providers: ['openai'] });
  assert.equal(decode('?in=Infinity').inM, DEFAULTS.inM);
  assert.equal(decode('?in=').inM, DEFAULTS.inM);
  assert.equal(decode('?q=' + 'a'.repeat(5000)).q.length, 100);
});

test('allowed values match what the page offers', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const options = (id) => [...html.match(new RegExp(`<select id="${id}">([\\s\\S]*?)</select>`))[1].matchAll(/value="([^"]*)"/g)].map((x) => x[1]);
  assert.deepEqual(options('wcache').map(Number), CACHE);
  assert.deepEqual(options('view'), VIEWS);
  const cols = [...html.match(/const COLS = \[([\s\S]*?)\n\];/)[1].matchAll(/\['(\w+)'/g)].map((x) => x[1]);
  assert.deepEqual([...cols].sort(), [...SORTS].sort());
});
