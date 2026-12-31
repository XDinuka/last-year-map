import type { Camera, LatLon, Vec } from './types';

export const W = 1080;
export const H = 1920;
export const FPS = 30;
/** Screen position of the camera centre: the middle of the main view's box. */
export const ANCHOR: Vec = [540, 775];

export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
export const unit = (v: number, a: number, b: number) => clamp((v - a) / (b - a), 0, 1);
export const quintic = (u: number) => u * u * u * (u * (6 * u - 15) + 10);
export const ramp = (v: number, a: number, b: number) => quintic(unit(v, a, b));

const RAD = Math.PI / 180;
export function km(a: LatLon, b: LatLon): number {
  const dLat = (b.lat - a.lat) * RAD, dLon = (b.lon - a.lon) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Web Mercator with the world spanning 0..1. */
export const mercX = (lon: number) => (lon + 180) / 360;
export function mercY(lat: number): number {
  const s = Math.sin(clamp(lat, -85.05, 85.05) * RAD);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
}
export const unmercX = (x: number) => (((x % 1) + 1) % 1) * 360 - 180;
export const unmercY = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) / RAD);
/** `x` moved by whole worlds to be nearest to `ref`, for antimeridian crossings. */
export const nearX = (x: number, ref: number) => x - Math.round(x - ref);
/** World units per kilometre at mercator `y`. */
export const perKm = (y: number) => 1 / (40075 * Math.cos(unmercY(y) * RAD));

export const toScreen = (c: Camera, x: number, y: number): Vec =>
  [(x - c.x) * c.s + ANCHOR[0], (y - c.y) * c.s + ANCHOR[1]];

/** Moves between cameras: scale is logarithmic and the pan follows inverse
 *  scale, so the target does not swing across the frame. */
export function mixCamera(a: Camera, b: Camera, u: number): Camera {
  if (u <= 0) return a;
  if (u >= 1) return b;
  const d = Math.log(b.s / a.s);
  const w = Math.abs(d) < 1e-6 ? u : Math.expm1(-u * d) / Math.expm1(-d);
  return { s: a.s * Math.exp(d * u), x: lerp(a.x, b.x, w), y: lerp(a.y, b.y, w) };
}

export interface Box { x0: number; y0: number; x1: number; y1: number }
export function bounds(pts: Vec[]): Box {
  const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const [x, y] of pts) {
    if (x < b.x0) b.x0 = x;
    if (x > b.x1) b.x1 = x;
    if (y < b.y0) b.y0 = y;
    if (y > b.y1) b.y1 = y;
  }
  return b;
}
/** Camera that fits world points into a screen box, showing at least `minKm`. */
export function fit(pts: Vec[], box: Box, minKm: number): Camera {
  const b = bounds(pts), x = (b.x0 + b.x1) / 2, y = (b.y0 + b.y1) / 2;
  const min = minKm * perKm(y);
  const s = Math.min((box.x1 - box.x0) / Math.max(b.x1 - b.x0, min), (box.y1 - box.y0) / Math.max(b.y1 - b.y0, min));
  return { s, x: x - ((box.x0 + box.x1) / 2 - ANCHOR[0]) / s, y: y - ((box.y0 + box.y1) / 2 - ANCHOR[1]) / s };
}

/** Convex hull, clockwise on screen (y down). */
export function hull(points: Vec[]): Vec[] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: Vec, a: Vec, b: Vec) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: Vec[]) => {
    const h: Vec[] = [];
    for (const q of list) {
      while (h.length > 1 && cross(h[h.length - 2], h[h.length - 1], q) <= 0) h.pop();
      h.push(q);
    }
    h.pop();
    return h;
  };
  return [...half(p), ...half(p.reverse())];
}

/** Douglas-Peucker; returns the indices kept. */
export function simplify(p: Vec[], tol: number): number[] {
  const n = p.length;
  if (n < 3) return p.map((_, i) => i);
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: Vec[] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const dx = p[b][0] - p[a][0], dy = p[b][1] - p[a][1], len = dx * dx + dy * dy;
    let best = tol, at = -1;
    for (let i = a + 1; i < b; i++) {
      const px = p[i][0] - p[a][0], py = p[i][1] - p[a][1];
      const u = len ? clamp((px * dx + py * dy) / len, 0, 1) : 0;
      const d = Math.hypot(px - u * dx, py - u * dy);
      if (d > best) { best = d; at = i; }
    }
    if (at >= 0) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
  return out;
}

/** Small seeded generator (mulberry32): frames must be reproducible. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Index of the last item with key <= v, or -1. */
export function lastAtOrBefore<T>(list: ArrayLike<T>, v: number, key: (x: T) => number): number {
  let lo = 0, hi = list.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (key(list[m]) <= v) lo = m + 1; else hi = m;
  }
  return lo - 1;
}
