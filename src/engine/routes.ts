import type { Trip, Vec } from './types';
import { clamp, lastAtOrBefore, lerp, mercX, mercY, nearX, simplify } from './math';

/** A trip as drawn: parallel arrays, one entry per vertex. */
export interface Route {
  /** World position, continuous across the antimeridian. */
  x: Float64Array;
  y: Float64Array;
  /** Lane offset in main-view pixels, already along the normal. */
  ox: Float32Array;
  oy: Float32Array;
  /** Progress at the vertex, 0..1. */
  f: Float64Array;
  /** Time at the vertex. */
  t: Float64Array;
  /** Vertex ranges sharing one style; neighbours share an end point. */
  pieces: { from: number; to: number; flight: boolean }[];
}

const STEP = 5, TOLERANCE = 3.5, LANE = 7, CELL = 12, WINDOW = 25, MAX_LANE = 5;
const ORDER = [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5];

/** Which lanes earlier trips use, by 12 px cell of the main view. */
export class LaneGrid {
  private cells = new Map<string, { count: Uint8Array; last: Int32Array }>();
  use(cx: number, cy: number, lane: number, trip: number) {
    const k = `${cx},${cy}`;
    let c = this.cells.get(k);
    if (!c) this.cells.set(k, c = { count: new Uint8Array(11), last: new Int32Array(11).fill(-1) });
    if (c.last[lane + MAX_LANE] !== trip) { c.last[lane + MAX_LANE] = trip; c.count[lane + MAX_LANE]++; }
  }
  pick(cx: number, cy: number): number {
    const sum = new Uint16Array(11);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const c = this.cells.get(`${cx + i},${cy + j}`);
      if (c) for (let l = 0; l < 11; l++) sum[l] += c.count[l];
    }
    return ORDER.reduce((a, b) => (sum[b + MAX_LANE] < sum[a + MAX_LANE] ? b : a));
  }
}

function median(v: number[], half: number): number[] {
  return v.map((_, i) => {
    const w = v.slice(Math.max(0, i - half), i + half + 1).sort((a, b) => a - b);
    return w[w.length >> 1];
  });
}
function smooth(v: number[], half: number): number[] {
  const sum = [0];
  for (const x of v) sum.push(sum[sum.length - 1] + x);
  return v.map((_, i) => {
    const a = Math.max(0, i - half), b = Math.min(v.length, i + half + 1);
    return (sum[b] - sum[a]) / (b - a);
  });
}

interface Vertex { x: number; y: number; t: number }

function groundLine(pts: Vertex[], scale: number): Vertex[] {
  const kept = simplify(pts.map((p) => [p.x * scale, p.y * scale]), TOLERANCE).map((i) => pts[i]);
  const out = [kept[0]];
  let carry = 0;
  for (let i = 1; i < kept.length; i++) {
    const a = kept[i - 1], b = kept[i], len = Math.hypot(b.x - a.x, b.y - a.y) * scale;
    let d = STEP - carry;
    for (; d < len; d += STEP) out.push({ x: lerp(a.x, b.x, d / len), y: lerp(a.y, b.y, d / len), t: lerp(a.t, b.t, d / len) });
    carry = len - (d - STEP);
  }
  out.push(kept[kept.length - 1]);
  return out;
}

/** Flights bulge to the left of travel, so there and back form a lens. */
function flightArc(a: Vertex, b: Vertex, index: number): Vertex[] {
  const dx = b.x - a.x, dy = b.y - a.y, bend = 0.26 + 0.07 * (index % 4);
  const cx = (a.x + b.x) / 2 + dy * bend, cy = (a.y + b.y) / 2 - dx * bend, n = 240;
  return Array.from({ length: n + 1 }, (_, i) => {
    const u = i / n, v = 1 - u;
    return { x: v * v * a.x + 2 * u * v * cx + u * u * b.x, y: v * v * a.y + 2 * u * v * cy + u * u * b.y, t: lerp(a.t, b.t, u) };
  });
}

/** World positions of a trip's points, unwrapped starting from home. */
export function unwrap(trip: Trip, homeX: number): Vertex[][] {
  let ref = homeX;
  return trip.pieces.map((p) => p.points.map((q) => {
    ref = nearX(mercX(q.lon), ref);
    return { x: ref, y: mercY(q.lat), t: q.t };
  }));
}

/**
 * @param scaleOf  drawing scale for a piece: tours are drawn finer abroad
 * @param weightOf how long a piece takes to draw relative to its length
 */
export function buildRoute(
  trip: Trip, index: number, homeX: number, mainScale: number, grid: LaneGrid,
  scaleOf: (piece: number) => number, weightOf: (piece: number) => number,
): Route {
  const v: Vertex[] = [], off: Vec[] = [], cum: number[] = [], pieces: Route['pieces'] = [];
  let total = 0;
  unwrap(trip, homeX).forEach((pts, pi) => {
    const flight = trip.pieces[pi].flight;
    const line = flight ? flightArc(pts[0], pts[pts.length - 1], index) : groundLine(pts, scaleOf(pi));
    const lanes = flight ? line.map((): Vec => [0, 0]) : laneOffsets(line, index, mainScale, grid);
    const from = v.length;
    line.forEach((p, i) => {
      if (i) total += Math.hypot(p.x - line[i - 1].x, p.y - line[i - 1].y) * weightOf(pi);
      v.push(p); off.push(lanes[i]); cum.push(total);
    });
    pieces.push({ from, to: v.length - 1, flight });
  });
  return {
    x: Float64Array.from(v, (p) => p.x), y: Float64Array.from(v, (p) => p.y), t: Float64Array.from(v, (p) => p.t),
    ox: Float32Array.from(off, (o) => o[0]), oy: Float32Array.from(off, (o) => o[1]),
    f: Float64Array.from(cum, (c, i) => (total ? c / total : i / Math.max(1, cum.length - 1))),
    pieces,
  };
}

function laneOffsets(line: Vertex[], trip: number, scale: number, grid: LaneGrid): Vec[] {
  const n = line.length, half = WINDOW >> 1;
  const normals = line.map((_, i): Vec => {
    const a = line[Math.max(0, i - 3)], b = line[Math.min(n - 1, i + 3)];
    const dx = b.x - a.x, dy = b.y - a.y, l = Math.hypot(dx, dy) || 1;
    return [-dy / l, dx / l];
  });
  // Lanes are stored independent of travel direction, so that a road driven
  // both ways keeps one line per trip.
  const side = normals.map(([x, y]) => (x > 1e-9 || (Math.abs(x) <= 1e-9 && y > 0) ? 1 : -1));
  const cell = line.map((p): Vec => [Math.floor((p.x * scale) / CELL), Math.floor((p.y * scale) / CELL)]);
  const raw = cell.map(([cx, cy], i) => grid.pick(cx, cy) * side[i]);
  const lane = median(raw, half);
  lane.forEach((l, i) => grid.use(cell[i][0], cell[i][1], clamp(l * side[i], -MAX_LANE, MAX_LANE), trip));
  return smooth(lane, half).map((l, i): Vec => {
    // Come back to the true line at both ends, where routes and flights join.
    const px = l * LANE * Math.min(1, i / 10, (n - 1 - i) / 10);
    return [normals[i][0] * px, normals[i][1] * px];
  });
}

export function pointAt(r: Route, f: number): { x: number; y: number; ox: number; oy: number; i: number; u: number } {
  const i = clamp(lastAtOrBefore(r.f, f, (v) => v), 0, r.f.length - 1), j = Math.min(i + 1, r.f.length - 1);
  const span = r.f[j] - r.f[i], u = span > 0 ? clamp((f - r.f[i]) / span, 0, 1) : 0;
  return { x: lerp(r.x[i], r.x[j], u), y: lerp(r.y[i], r.y[j], u), ox: lerp(r.ox[i], r.ox[j], u), oy: lerp(r.oy[i], r.oy[j], u), i, u };
}
/** Progress at which the route reaches a moment in time. */
export function progressAtTime(r: Route, t: number): number {
  const i = lastAtOrBefore(r.t, t, (v) => v);
  if (i < 0) return 0;
  if (i >= r.t.length - 1) return 1;
  const span = r.t[i + 1] - r.t[i];
  return lerp(r.f[i], r.f[i + 1], span > 0 ? (t - r.t[i]) / span : 0);
}
