// "Help me choose": which models meet the visitor's must-haves, and the short list being compared.
// Works in the browser (window.Choose) and in Node tests (module.exports).
(function (root) {
  // key = field on a model; only an explicit true counts, so "unknown" never passes as "yes".
  const NEEDS = { images: 'Reads images', tools: 'Uses tools', openWeights: 'Open weights' };
  const CONTEXTS = [0, 128000, 200000, 1000000]; // minimum context window, in tokens
  const MAX_COMPARE = 4;

  const fits = (m, needs = [], minCtx = 0) => needs.every((k) => m[k] === true) && (!minCtx || (m.context || 0) >= minCtx);

  // Still offered: the source lists it and its end date, if any, has not passed. `today` is YYYY-MM-DD.
  const isLive = (m, today) => !m.delistedAt && !(m.expires && m.expires < today);

  // Where a model is in its life: 'gone', 'ends' (with a date), 'new' (released in the last 30 days), or null.
  function stage(m, today) {
    if (!isLive(m, today)) return { kind: 'gone', text: 'No longer listed' };
    if (m.expires) return { kind: 'ends', text: 'Ends ' + m.expires };
    const age = (Date.parse(today) - Date.parse(m.released)) / 864e5;
    return age <= 30 ? { kind: 'new', text: 'New' } : null; // no release date gives NaN, which is never <= 30
  }

  // Add or remove a model from the short list. Returns the same list when it is already full.
  function toggle(list, id) {
    if (list.includes(id)) return list.filter((x) => x !== id);
    return list.length >= MAX_COMPARE ? list : [...list, id];
  }

  // Indexes holding the best value, or [] when there is nothing to single out (fewer than two values, or all equal).
  // Values that read the same on the page (`show`) count as equal, so 1.05M never beats another 1.05M.
  function best(values, dir, show = String) {
    const known = values.filter((v) => v != null);
    if (known.length < 2) return [];
    const top = show(dir === 'max' ? Math.max(...known) : Math.min(...known));
    if (known.every((v) => show(v) === top)) return [];
    return values.flatMap((v, i) => (v != null && show(v) === top ? [i] : []));
  }

  const api = { NEEDS, CONTEXTS, MAX_COMPARE, fits, isLive, stage, toggle, best };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.Choose = api;
})(typeof window !== 'undefined' ? window : globalThis);
