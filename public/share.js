// Turns the page's current view into a link and back, so a colleague opens the same comparison.
// Only settings that differ from the defaults are written, and everything read back is validated:
// links get hand-edited, truncated and kept for a long time.
// Works in the browser (window.Share) and in Node tests (module.exports).
(function (root) {
  const DEFAULTS = Object.freeze({ inM: 50, outM: 10, cache: 0, view: 'cheap', hl: '', providers: [], bedrock: false, changed: false, q: '', sort: 'input', dir: 'asc' });
  const VIEWS = ['cheap', 'top', 'overall'];
  const CACHE = [0, 25, 50, 75, 90, 95]; // the choices in the page's dropdown, in percent
  const SORTS = ['provider', 'name', 'input', 'output', 'cacheRead', 'context', 'maxOutput', 'originalInput', 'originalOutput', 'change', 'bedrockInput', 'bedrockOutput', 'released'];
  const KEYS = ['in', 'out', 'cache', 'view', 'hl', 'p', 'bedrock', 'changed', 'q', 'sort', 'dir'];
  const MAX_TOKENS = 1e9; // millions per month
  const isKey = (s) => /^[a-z]{1,20}$/.test(s);

  // View -> query string without the "?" ("" when everything is at its default).
  function encode(v) {
    const s = { ...DEFAULTS, ...v }, u = new URLSearchParams();
    if (s.inM !== DEFAULTS.inM) u.set('in', s.inM);
    if (s.outM !== DEFAULTS.outM) u.set('out', s.outM);
    if (s.cache) u.set('cache', s.cache);
    if (s.view !== DEFAULTS.view) u.set('view', s.view);
    if (s.hl) u.set('hl', s.hl);
    if (s.providers.length) u.set('p', [...s.providers].sort().join('.'));
    if (s.bedrock) u.set('bedrock', '1');
    if (s.changed) u.set('changed', '1');
    if (s.q.trim()) u.set('q', s.q.trim().slice(0, 100));
    if (s.sort !== DEFAULTS.sort || s.dir !== DEFAULTS.dir) { u.set('sort', s.sort); u.set('dir', s.dir); }
    return u.toString();
  }

  // Query string -> full view, or null when it carries none of our settings. Anything invalid falls back to its default.
  function decode(search) {
    const u = new URLSearchParams(search);
    if (!KEYS.some((k) => u.has(k))) return null;
    const num = (k, d) => { const t = u.get(k), n = Number(t); return t && Number.isFinite(n) && n >= 0 && n <= MAX_TOKENS ? n : d; };
    const one = (k, list, d) => (list.includes(u.get(k)) ? u.get(k) : d);
    const cache = Number(u.get('cache'));
    return {
      inM: num('in', DEFAULTS.inM),
      outM: num('out', DEFAULTS.outM),
      cache: CACHE.includes(cache) ? cache : 0,
      view: one('view', VIEWS, DEFAULTS.view),
      hl: isKey(u.get('hl') || '') ? u.get('hl') : '',
      providers: [...new Set((u.get('p') || '').split('.').filter(isKey))],
      bedrock: u.get('bedrock') === '1',
      changed: u.get('changed') === '1',
      q: (u.get('q') || '').slice(0, 100),
      sort: one('sort', SORTS, DEFAULTS.sort),
      dir: one('dir', ['asc', 'desc'], DEFAULTS.dir),
    };
  }

  const api = { encode, decode, DEFAULTS, SORTS, CACHE, VIEWS };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.Share = api;
})(typeof window !== 'undefined' ? window : globalThis);
