import type { Vec } from './types';
import { FPS, H, W, clamp, rng } from './math';

export const FLOOR = H - 44;
const GRAVITY = 3200, SUBSTEPS = 12, PASSES = 3, RESTITUTION = 0.3, GAP = 12, MAX_PUSH = 3, GHOST = 0.45;

/** A convex map outline on screen. `pad` widens it all round. */
export interface Collider { hull: Vec[]; pad: number }
export interface Spawn { frame: number; x: number; y: number }

/** Ball diameter such that the whole pile fits under the map. */
export function ballSize(count: number, mapBottom: number): { d: number; crowded: boolean } {
  const ideal = Math.sqrt((0.75 * W * (FLOOR - mapBottom)) / (0.785 * Math.max(1, count)));
  // Below 90 px faces are hard to see, but an overfull pile would be squeezed
  // back over the map, so fitting wins.
  return { d: clamp(ideal, 48, 160), crowded: ideal < 90 };
}

/** How far and which way to move a ball to clear the map, or null. */
export function clearance(p: Vec, c: Collider, radius: number): { nx: number; ny: number; depth: number } | null {
  const h = c.hull, dist = radius + GAP + c.pad;
  if (h.length < 3) return null;
  let inside = true, exit = -Infinity, nx = 0, ny = 0, near = Infinity, qx = 0, qy = 0;
  for (let i = 0; i < h.length; i++) {
    const a = h[i], b = h[(i + 1) % h.length];
    const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    const ex = dy / len, ey = -dx / len, sd = (p[0] - a[0]) * ex + (p[1] - a[1]) * ey;
    if (sd > 0) inside = false;
    if (ey > -0.2 && sd > exit) { exit = sd; nx = ex; ny = ey; }
    const u = clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (len * len), 0, 1);
    const cx = a[0] + dx * u, cy = a[1] + dy * u, d = Math.hypot(p[0] - cx, p[1] - cy);
    if (d < near) { near = d; qx = cx; qy = cy; }
  }
  if (inside) return exit === -Infinity ? null : { nx, ny, depth: dist - exit };
  if (near >= dist) return null;
  nx = (p[0] - qx) / (near || 1); ny = (p[1] - qy) / (near || 1);
  return ny > -0.2 ? { nx, ny, depth: dist - near } : null;
}

export interface Simulation {
  count: number;
  diameter: number;
  /** x, y, angle per ball per frame; meaningless before the ball's spawn. */
  data: Float32Array;
  spawns: Spawn[];
}

/** Runs the whole pile up front. `spawns` must be sorted by frame. */
export function simulate(spawns: Spawn[], diameter: number, frames: number, colliders: (frame: number) => Collider[]): Simulation {
  const n = spawns.length, r = diameter / 2, data = new Float32Array(frames * n * 3), rand = rng(n * 7919 + 17);
  const x = new Float64Array(n), y = new Float64Array(n), vx = new Float64Array(n), vy = new Float64Array(n);
  const angle = new Float64Array(n), aim: Vec[] = [], dt = 1 / (FPS * SUBSTEPS);
  const order: number[] = [];
  let live = 0;

  const drop = (i: number, frame: number) => {
    x[i] = clamp(spawns[i].x, r, W - r); y[i] = Math.min(spawns[i].y, FLOOR - r);
    angle[i] = (rand() - 0.5) * 0.3;
    // Lowest gap: the column where a new ball would come to rest deepest.
    let best = -Infinity, tx = x[i], ty = FLOOR - r;
    for (let cx = r; cx <= W - r; cx += 12) {
      let top = FLOOR - r;
      for (let k = 0; k < i; k++) {
        const falling = frame - spawns[k].frame < FPS * 1.2;
        const bx = falling ? aim[k][0] : x[k], by = falling ? aim[k][1] : y[k], dx = Math.abs(bx - cx);
        if (dx < diameter) top = Math.min(top, by - Math.sqrt(diameter * diameter - dx * dx));
      }
      const score = top - Math.abs(cx - x[i]) * 0.03 + rand() * r * 0.4;
      if (score > best) { best = score; tx = cx; ty = top; }
    }
    aim[i] = [tx, ty];
    vy[i] = -520;
    const T = (520 + Math.sqrt(520 * 520 + 2 * GRAVITY * Math.max(0, ty - y[i]))) / GRAVITY;
    vx[i] = clamp((tx - x[i]) / T, -1100, 1100);
    order.push(i);
  };
  const walls = (i: number) => {
    if (x[i] < r) { x[i] = r; if (vx[i] < 0) vx[i] *= -RESTITUTION; }
    if (x[i] > W - r) { x[i] = W - r; if (vx[i] > 0) vx[i] *= -RESTITUTION; }
    if (y[i] > FLOOR - r) { y[i] = FLOOR - r; if (vy[i] > 0) vy[i] = vy[i] > 160 ? -vy[i] * RESTITUTION : 0; vx[i] *= 0.985; }
  };

  for (let f = 0; f < frames; f++) {
    while (live < n && spawns[live].frame <= f) drop(live++, f);
    const maps = live ? colliders(f) : [];
    for (let s = 0; s < SUBSTEPS && live; s++) {
      for (let i = 0; i < live; i++) {
        vy[i] += GRAVITY * dt;
        const damp = 1 - (Math.hypot(vx[i], vy[i]) < 90 ? 7 : 0.5) * dt;
        vx[i] *= damp; vy[i] *= damp;
        x[i] += vx[i] * dt; y[i] += vy[i] * dt;
      }
      for (let pass = 0; pass < PASSES; pass++) {
        // Sweep along x; insertion sort is near linear as order barely changes.
        for (let a = 1; a < live; a++) {
          const v = order[a];
          let b = a - 1;
          for (; b >= 0 && x[order[b]] > x[v]; b--) order[b + 1] = order[b];
          order[b + 1] = v;
        }
        for (let a = 0; a < live; a++) for (let b = a + 1; b < live; b++) {
          const i = order[a], j = order[b];
          const dx = x[j] - x[i];
          if (dx >= diameter) break;
          const dy = y[j] - y[i], d2 = dx * dx + dy * dy;
          if (d2 >= diameter * diameter) continue;
          const d = Math.sqrt(d2) || 1e-3, ux = d2 ? dx / d : 0, uy = d2 ? dy / d : 1;
          const fix = Math.max(0, diameter - d - 0.2) * 0.45;
          x[i] -= ux * fix; y[i] -= uy * fix; x[j] += ux * fix; y[j] += uy * fix;
          const vn = (vx[j] - vx[i]) * ux + (vy[j] - vy[i]) * uy;
          if (vn < 0) {
            const k = (-(1 + (vn < -160 ? RESTITUTION : 0)) * vn) / 2;
            vx[i] -= ux * k; vy[i] -= uy * k; vx[j] += ux * k; vy[j] += uy * k;
          }
        }
        for (let i = 0; i < live; i++) walls(i);
      }
      // Last, so that the map wins over the pile.
      for (const c of maps) for (let i = 0; i < live; i++) {
        if ((f - spawns[i].frame) / FPS < GHOST) continue;
        const hit = clearance([x[i], y[i]], c, r);
        if (!hit || hit.depth <= 0) continue;
        const push = Math.min(hit.depth, MAX_PUSH), vn = vx[i] * hit.nx + vy[i] * hit.ny;
        x[i] += hit.nx * push; y[i] += hit.ny * push;
        if (vn < 0) { vx[i] -= vn * hit.nx; vy[i] -= vn * hit.ny; }
        walls(i);
      }
    }
    for (let i = 0; i < live; i++) {
      angle[i] = clamp(angle[i] + (vx[i] / FPS / r) * 0.25, -0.35, 0.35);
      data.set([x[i], y[i], angle[i]], (f * n + i) * 3);
    }
  }
  return { count: n, diameter, data, spawns };
}
