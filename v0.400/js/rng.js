// Deterministic pseudo-random utilities. Every stack seeds its own stream,
// so a stack's musical identity stays stable while it levels up.

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const rand = (r, a, b) => a + r() * (b - a);
export const randInt = (r, a, b) => Math.floor(rand(r, a, b + 1));
export const pick = (r, arr) => arr[Math.min(arr.length - 1, Math.floor(r() * arr.length))];

export function weighted(r, entries) {
  const total = entries.reduce((s, e) => s + Math.max(0, e[1]), 0) || 1;
  let x = r() * total;
  for (const [value, weight] of entries) {
    x -= Math.max(0, weight);
    if (x < 0) return value;
  }
  return entries[entries.length - 1][0];
}

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;

export function shuffle(r, arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Stable hash for per-bar structural variation.
export function hash(a, b) {
  let h = (a ^ 0x9e3779b9) + Math.imul(b ^ 0x85ebca6b, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
