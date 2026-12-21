'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { fits, isLive, stage, toggle, best, MAX_COMPARE } = require('../public/choose');

test('a model fits only when every must-have is known to be true', () => {
  const m = { images: true, tools: false, context: 200000 };
  assert.equal(fits(m), true);
  assert.equal(fits(m, ['images'], 200000), true);
  assert.equal(fits(m, ['images', 'tools']), false);
  assert.equal(fits(m, ['openWeights']), false, 'unknown is not yes');
  assert.equal(fits(m, [], 1000000), false);
  assert.equal(fits({ context: null }, [], 128000), false);
});

test('the short list adds, removes, and stops at the limit without dropping anything', () => {
  assert.deepEqual(toggle(['a'], 'b'), ['a', 'b']);
  assert.deepEqual(toggle(['a', 'b'], 'a'), ['b']);
  const full = Array.from({ length: MAX_COMPARE }, (_, i) => 'm' + i);
  assert.equal(toggle(full, 'x'), full);
  assert.equal(toggle(full, 'm0').length, MAX_COMPARE - 1);
});

test('best marks the lowest or largest, ties included, and nothing when values are equal or alone', () => {
  assert.deepEqual(best([3, 1, null, 1], 'min'), [1, 3]);
  assert.deepEqual(best([1, 5], 'max'), [1]);
  assert.deepEqual(best([2, 2], 'min'), []);
  assert.deepEqual(best([2, null], 'min'), []);
  const m = (n) => (n / 1e6).toFixed(2) + 'M';
  assert.deepEqual(best([1050000, 1048576, 1000000], 'max', m), [0, 1], 'values that read the same share the mark');
  assert.deepEqual(best([1050000, 1048576], 'max', m), []);
});

test('stage: no longer listed, then end date, then new; the end day itself still counts as offered', () => {
  const t = '2026-12-28', kind = (m) => stage(m, t)?.kind;
  assert.equal(kind({ delistedAt: 't', released: '2026-12-27' }), 'gone');
  assert.equal(kind({ expires: '2026-12-28' }), 'ends');
  assert.equal(kind({ expires: '2026-12-27' }), 'gone');
  assert.equal(isLive({ expires: '2026-12-28' }, t), true);
  assert.equal(kind({ released: '2026-11-28' }), 'new', '30 days ago');
  assert.equal(kind({ released: '2026-11-27' }), undefined, '31 days ago');
  assert.equal(kind({ released: null }), undefined);
});
