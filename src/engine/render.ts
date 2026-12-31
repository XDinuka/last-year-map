import type { Camera } from './types';
import type { Pack } from './mapdata';
import type { Route } from './routes';
import { FPS, H, W, ANCHOR, clamp, mercX, mercY, ramp, toScreen, unit, unmercY } from './math';
import { type LabelSet, type Scene, cameraAt, progressAt } from './scene';
import { pointAt } from './routes';

type Ctx = OffscreenCanvasRenderingContext2D;
const SEA = '#02050d', LAND = '#0b1326', COAST = '#26365c', LAKE = '#060b18', ROAD = '#1c2947', BORDER = '#1d2a4a';
const TILE = 10, UNIT = TILE / 360;
/** Pixels per degree from which the 1:10m tiles replace the 1:50m world. */
const DETAIL = 45;
export const font = (weight: number, px: number) => `${weight} ${px}px Poppins, system-ui, sans-serif`;
const whole = (v: number) => Math.round(v).toLocaleString('en-US');

interface Shapes { land: Path2D; coast: Path2D; lakes: Path2D; borders: Path2D; roads: Path2D | null }

/** Draws the basemap for any camera. Paths are kept relative to their tile so
 *  that they stay precise at high zoom. */
export class MapPainter {
  private world!: Shapes;
  private tiles = new Map<string, Shapes>();
  constructor(private readonly base: Pack, private readonly detail: Pack) {}

  private async shapes(pack: Pack, key: string, ox: number, oy: number, scale: number): Promise<Shapes> {
    const path = async (layer: string, close: boolean) => {
      const p = new Path2D();
      for (const l of await pack.lines(layer, key)) {
        for (let i = 0; i < l.length; i += 2) {
          const x = (mercX(l[i]) - ox) * scale, y = (mercY(l[i + 1]) - oy) * scale;
          if (i) p.lineTo(x, y); else p.moveTo(x, y);
        }
        if (close) p.closePath();
      }
      return p;
    };
    const [land, coast, lakes, borders, roads] = await Promise.all([
      path('land', true), path('coast', false), path('lakes', true), path('borders', false), pack.has('roads', key) ? path('roads', false) : null,
    ]);
    return { land, coast, lakes, borders, roads };
  }
  async init() { this.world = await this.shapes(this.base, 'all', 0, 0, 1); }

  private visible(c: Camera): { key: string; ox: number; oy: number }[] {
    if (c.s / 360 < DETAIL) return [];
    const x0 = c.x - (ANCHOR[0] + 10) / c.s, x1 = c.x + (W - ANCHOR[0] + 10) / c.s;
    const y0 = c.y - (ANCHOR[1] + 10) / c.s, y1 = c.y + (H - ANCHOR[1] + 10) / c.s, out = [];
    for (let tx = Math.floor(x0 / UNIT); tx <= Math.floor(x1 / UNIT); tx++) {
      for (let ty = Math.floor(unmercY(y1) / TILE); ty <= Math.floor(unmercY(y0) / TILE); ty++) {
        out.push({ key: `${((tx % 36) + 36) % 36 - 18},${ty}`, ox: tx * UNIT, oy: mercY((ty + 1) * TILE) });
      }
    }
    return out;
  }
  /** Loads the tiles that these cameras need; drawing is then synchronous. */
  async prepare(cameras: Iterable<Camera>) {
    const need = new Set<string>();
    for (const c of cameras) for (const t of this.visible(c)) if (!this.tiles.has(t.key)) need.add(t.key);
    await Promise.all([...need].map(async (key) => {
      const [tx, ty] = key.split(',').map(Number);
      this.tiles.set(key, await this.shapes(this.detail, key, (tx + 18) * UNIT, mercY((ty + 1) * TILE), 1 / UNIT));
    }));
  }

  /** `k` is output pixels per layout pixel. */
  draw(ctx: Ctx, c: Camera, k: number) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = SEA;
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.lineJoin = ctx.lineCap = 'round';
    const parts: { s: Shapes; ox: number; oy: number; u: number }[] = [];
    if (c.s / 360 < DETAIL) {
      for (let n = Math.floor(c.x - ANCHOR[0] / c.s); n <= Math.floor(c.x + (W - ANCHOR[0]) / c.s); n++) parts.push({ s: this.world, ox: n, oy: 0, u: 1 });
    } else for (const t of this.visible(c)) { const s = this.tiles.get(t.key); if (s) parts.push({ s, ox: t.ox, oy: t.oy, u: UNIT }); }

    const each = (fn: (s: Shapes, px: number) => void) => {
      for (const p of parts) {
        const [x, y] = toScreen(c, p.ox, p.oy), z = c.s * p.u;
        ctx.setTransform(z * k, 0, 0, z * k, x * k, y * k);
        fn(p.s, 1 / z);
      }
    };
    ctx.fillStyle = LAND; each((s) => ctx.fill(s.land, 'evenodd'));
    ctx.fillStyle = LAKE; each((s) => ctx.fill(s.lakes, 'evenodd'));
    const roads = unit(c.s / 360, 60, 150);
    if (roads) {
      ctx.globalAlpha = roads; ctx.strokeStyle = ROAD;
      each((s, px) => { if (s.roads) { ctx.lineWidth = 1.5 * px; ctx.stroke(s.roads); } });
      ctx.globalAlpha = 1;
    }
    ctx.strokeStyle = BORDER; each((s, px) => { ctx.lineWidth = 1.4 * px; ctx.stroke(s.borders); });
    ctx.strokeStyle = COAST; each((s, px) => { ctx.lineWidth = 1.8 * px; ctx.stroke(s.coast); });
    ctx.setTransform(k, 0, 0, k, 0, 0);
  }
}

/** Strokes a route up to progress `to`, skipping what is off screen. */
function strokeRoute(ctx: Ctx, c: Camera, laneScale: number, r: Route, to: number, active: boolean, colour: string) {
  const end = pointAt(r, to), M = 40;
  const px = (i: number) => (r.x[i] - c.x) * c.s + ANCHOR[0] + r.ox[i] * laneScale;
  const py = (i: number) => (r.y[i] - c.y) * c.s + ANCHOR[1] + r.oy[i] * laneScale;
  const hx = (end.x - c.x) * c.s + ANCHOR[0] + end.ox * laneScale, hy = (end.y - c.y) * c.s + ANCHOR[1] + end.oy * laneScale;
  ctx.strokeStyle = colour;
  ctx.lineJoin = ctx.lineCap = 'round';
  const glow = (path: Path2D, w: number, a: number) => { ctx.globalAlpha = a; ctx.lineWidth = w; ctx.stroke(path); };

  for (const pc of r.pieces) {
    if (pc.from > end.i) break;
    const runs: { path: Path2D; offset: number }[] = [];
    let path: Path2D | null = null, lx = px(pc.from), ly = py(pc.from), len = 0;
    const last = Math.min(pc.to, end.i), stop = pc.to > end.i ? last + 1 : last;
    for (let i = pc.from + 1; i <= stop; i++) {
      const tip = i > last, x = tip ? hx : px(i), y = tip ? hy : py(i), d = Math.hypot(x - lx, y - ly);
      if (d < 1.2 && i < stop) continue;
      const out = Math.max(x, lx) < -M || Math.min(x, lx) > W + M || Math.max(y, ly) < -M || Math.min(y, ly) > H + M;
      if (out) path = null;
      else {
        if (!path) { path = new Path2D(); path.moveTo(lx, ly); runs.push({ path, offset: len }); }
        path.lineTo(x, y);
      }
      len += d; lx = x; ly = y;
    }
    for (const run of runs) {
      if (active) { glow(run.path, 16, pc.flight ? 0.09 : 0.14); glow(run.path, 9, pc.flight ? 0.14 : 0.28); } else glow(run.path, 8, 0.1);
      if (pc.flight) { ctx.setLineDash([11, 11]); ctx.lineDashOffset = run.offset; }
      glow(run.path, active ? 4 : 2.6, active ? 1 : 0.85);
      ctx.setLineDash([]);
    }
  }
  ctx.globalAlpha = 1;
  return [hx, hy];
}

export type Sprites = Map<string, OffscreenCanvas>;
/** Bakes a photo into a ball: shadow, trip-colour ring, white ring, picture. */
export function ballSprite(photo: CanvasImageSource | null, d: number, colour: string, k: number): OffscreenCanvas {
  const size = Math.ceil((d + 28) * k), c = new OffscreenCanvas(size, size), g = c.getContext('2d')!;
  g.scale(k, k);
  g.translate(size / k / 2, size / k / 2);
  const disc = (r: number, fill: string) => { g.fillStyle = fill; g.beginPath(); g.arc(0, 0, r, 0, 7); g.fill(); };
  g.shadowColor = 'rgba(0,0,0,.6)'; g.shadowBlur = 10 * k; g.shadowOffsetY = 4 * k;
  disc(d / 2 - 0.5, colour);
  g.shadowColor = 'transparent';
  const ring = d * 0.04, r = d / 2 - ring * 1.9;
  disc(d / 2 - ring, '#fff');
  disc(r, '#26365c');
  if (photo) { g.beginPath(); g.arc(0, 0, r, 0, 7); g.clip(); g.imageSmoothingQuality = 'high'; g.drawImage(photo, -r, -r, 2 * r, 2 * r); }
  return c;
}

export class Renderer {
  private cache: { ctx: Ctx; key: string } | null = null;
  constructor(readonly map: MapPainter, private readonly sprites: Sprites, private readonly k: number) {}

  /** Draws one frame. The result depends only on the arguments. */
  renderFrame(ctx: Ctx, s: Scene, frame: number) {
    const t = frame / FPS, c = cameraAt(s, t), k = this.k, scale = s.settings.seconds / 60;
    const laneScale = Math.min(1, c.s / s.main.s);
    const progress = s.trips.map((x) => (t <= x.knots[0][0] ? 0 : progressAt(x.knots, t)));
    const done = progress.filter((p) => p >= 1).length;

    // While the camera rests, the map and finished routes are reused.
    const p = cameraAt(s, t - 1 / FPS), still = p.x === c.x && p.y === c.y && p.s === c.s;
    const under = (g: Ctx) => {
      this.map.draw(g, c, k);
      for (let i = 0; i < done; i++) strokeRoute(g, c, laneScale, s.trips[i].route, 1, false, s.trips[i].colour);
      g.setTransform(k, 0, 0, k, 0, 0);
    };
    if (still) {
      const key = [c.x, c.y, c.s, done].join();
      this.cache ??= { ctx: new OffscreenCanvas(W * k, H * k).getContext('2d', { alpha: false })!, key: '' };
      if (this.cache.key !== key) { under(this.cache.ctx); this.cache.key = key; }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(this.cache.ctx.canvas, 0, 0);
    } else under(ctx);
    ctx.setTransform(k, 0, 0, k, 0, 0);

    const [hx, hy] = toScreen(c, s.home[0], s.home[1]);
    this.dot(ctx, hx, hy, 5, '#fff', 0.9);
    for (let i = done; i < s.trips.length && progress[i] > 0; i++) {
      const [x, y] = strokeRoute(ctx, c, laneScale, s.trips[i].route, progress[i], true, s.trips[i].colour);
      const g = ctx.createRadialGradient(x, y, 0, x, y, 26);
      g.addColorStop(0, 'rgba(255,255,255,.85)'); g.addColorStop(0.35, 'rgba(255,255,255,.3)'); g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g; ctx.fillRect(x - 26, y - 26, 52, 52);
      this.dot(ctx, x, y, 7, '#fff', 1);
    }
    for (const set of s.labelSets) this.labels(ctx, c, set, t);
    this.balls(ctx, c, s, frame);
    this.header(ctx, s, t, progress, scale);
  }

  private dot(ctx: Ctx, x: number, y: number, r: number, colour: string, a: number) {
    ctx.globalAlpha = a; ctx.fillStyle = colour;
    ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
    ctx.globalAlpha = 1;
  }

  private labels(ctx: Ctx, c: Camera, set: LabelSet, t: number) {
    const [x, y] = toScreen(c, set.camera.x, set.camera.y);
    const near = (1 - ramp(Math.abs(Math.log(c.s / set.camera.s)), 0.15, 0.55)) * (1 - ramp(Math.hypot(x - ANCHOR[0], y - ANCHOR[1]), 150, 500));
    const a = near * ramp(t, set.from, set.from + 0.4) * (1 - ramp(t, set.to - 0.4, set.to));
    if (a <= 0.005) return;
    ctx.textAlign = 'left'; ctx.lineJoin = 'round';
    for (const l of set.labels) {
      const show = a * ramp(t, l.at, l.at + 0.35);
      if (!show) continue;
      const [lx, ly] = toScreen(c, l.x, l.y);
      this.dot(ctx, lx, ly, l.grey ? 3 : l.size * 0.17, l.colour, show);
      ctx.globalAlpha = show;
      ctx.font = font(l.grey ? 500 : 600, l.size);
      ctx.lineWidth = l.size * 0.22; ctx.strokeStyle = 'rgba(2,5,13,.85)';
      ctx.strokeText(l.text, lx + l.dx, ly + l.dy);
      ctx.fillStyle = l.grey ? l.colour : '#eef2fb';
      ctx.fillText(l.text, lx + l.dx, ly + l.dy);
    }
    ctx.globalAlpha = 1;
  }

  private balls(ctx: Ctx, c: Camera, s: Scene, frame: number) {
    const { count, data, spawns } = s.balls;
    for (let i = 0; i < count && spawns[i].frame <= frame; i++) {
      const age = (frame - spawns[i].frame) / FPS, spot = s.photoSpots[i];
      if (age < 0.5) {
        const [x, y] = toScreen(c, spot.x, spot.y), u = age / 0.5;
        ctx.globalAlpha = 1 - u; ctx.strokeStyle = s.trips[spot.trip].colour; ctx.lineWidth = 5 * (1 - u) + 1;
        ctx.beginPath(); ctx.arc(x, y, 12 + 70 * ramp(u, 0, 1.2), 0, 7); ctx.stroke();
        ctx.globalAlpha = 1;
      }
      const sprite = this.sprites.get(spot.id);
      if (!sprite) continue;
      const at = (frame * count + i) * 3, pop = 0.25 + 0.75 * ramp(age, -0.05, 0.22), size = (sprite.width / this.k) * pop;
      ctx.save();
      ctx.translate(data[at], data[at + 1]); ctx.rotate(data[at + 2]);
      ctx.drawImage(sprite, -size / 2, -size / 2, size, size);
      ctx.restore();
    }
  }

  private header(ctx: Ctx, s: Scene, t: number, progress: number[], scale: number) {
    const end = ramp(t, s.wrap, s.wrap + 1.2 * scale), now = 1 - end;
    const g = ctx.createLinearGradient(0, 0, 0, 440 + 90 * end);
    g.addColorStop(0, 'rgba(2,5,13,.96)'); g.addColorStop(0.7, 'rgba(2,5,13,.78)'); g.addColorStop(1, 'rgba(2,5,13,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, 440 + 90 * end);
    ctx.textAlign = 'center';
    const text = (v: string, y: number, px: number, weight: number, colour: string, a: number, outline = 0) => {
      if (a <= 0.005 || !v) return;
      ctx.font = font(weight, px);
      const w = ctx.measureText(v).width;
      if (w > W - 80) ctx.font = font(weight, (px * (W - 80)) / w);
      ctx.globalAlpha = a;
      if (outline) { ctx.lineJoin = 'round'; ctx.lineWidth = outline; ctx.strokeStyle = SEA; ctx.strokeText(v, W / 2, y); }
      ctx.fillStyle = colour; ctx.fillText(v, W / 2, y);
      ctx.globalAlpha = 1;
    };
    let current = 0, sum = 0;
    s.trips.forEach((x, i) => { if (x.knots[0][0] <= t) current = i; sum += x.km * progress[i]; });
    text(s.settings.title, 128, 68, 700, '#fff', 1);
    text(`TRIP ${current + 1} OF ${s.trips.length}`, 188, 32, 700, s.trips[current].colour, clamp(now * 2 - 1, 0, 1));
    text("THAT'S A WRAP", 196, 44, 700, '#ffd23f', clamp(end * 2 - 1, 0, 1));
    text(whole(sum), 298, 110, 700, '#fff', now);
    text(`${whole(s.totalKm)} km`, 298, 96, 700, '#fff', end);
    text('KILOMETRES', 342, 28, 600, '#8fa0c8', clamp(now * 2 - 1, 0, 1));
    const share = (s.totalKm / 40075) * 100;
    text(`${s.trips.length} ${s.trips.length === 1 ? 'trip' : 'trips'} · ${share < 10 ? share.toFixed(1) : whole(share)}% round Earth`, 350, 32, 600, '#b8c4e2', clamp(end * 2 - 1, 0, 1));
    text(s.settings.closing, 440, 76, 700, '#fff', ramp(t, s.wrap + 1.6 * scale, s.wrap + 2.6 * scale), 16);
    ctx.textAlign = 'right'; ctx.font = font(500, 18); ctx.fillStyle = '#6b7aa3';
    ctx.fillText('Map data: Natural Earth · Places: GeoNames', W - 20, H - 14);
  }
}
