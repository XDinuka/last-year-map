import type { City, LatLon, Vec } from './types';
import { km, mercX, mercY } from './math';

interface Layer { scale: number; tile?: number; names?: Record<string, string>; tiles: Record<string, [number, number]> }

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const s = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

/** A file written by scripts/build-data.mjs. Tiles stay compressed until used. */
export class Pack {
  readonly layers: Record<string, Layer>;
  private readonly body: number;
  constructor(private readonly bytes: Uint8Array) {
    if (String.fromCharCode(...bytes.subarray(0, 4)) !== 'LYMP') throw new Error('The map data file is damaged.');
    const n = new DataView(bytes.buffer, bytes.byteOffset).getUint32(4, true);
    this.layers = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + n))).layers;
    this.body = 8 + n;
  }
  has(layer: string, key: string) { return !!this.layers[layer]?.tiles[key]; }
  async raw(layer: string, key: string): Promise<Uint8Array | null> {
    const at = this.layers[layer]?.tiles[key];
    return at ? gunzip(this.bytes.subarray(this.body + at[0], this.body + at[0] + at[1])) : null;
  }
  /** Lines as flat lon, lat arrays. */
  async lines(layer: string, key: string): Promise<Float64Array[]> {
    const b = await this.raw(layer, key);
    if (!b) return [];
    const scale = this.layers[layer].scale;
    let i = 0;
    const u = () => { let v = 0, m = 1; for (;;) { const c = b[i++]; v += (c & 127) * m; if (c < 128) return v; m *= 128; } };
    const s = () => { const v = u(); return v % 2 ? -(v + 1) / 2 : v / 2; };
    return Array.from({ length: u() }, () => {
      const n = u(), out = new Float64Array(n * 2);
      let x = 0, y = 0;
      for (let k = 0; k < n; k++) { x += s(); y += s(); out[k * 2] = x / scale; out[k * 2 + 1] = y / scale; }
      return out;
    });
  }
}

interface Country { id: string; rings: Float64Array[]; box: number[] }
function inRing(r: Float64Array, x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    if ((r[i + 1] > y) !== (r[j + 1] > y) && x < ((r[j] - r[i]) * (y - r[i + 1])) / (r[j + 1] - r[i + 1]) + r[i]) inside = !inside;
  }
  return inside;
}

/** Offline place lookups over the bundled packs. */
export class Atlas {
  private countries: Country[] = [];
  private cityTiles = new Map<string, City[]>();
  private constructor(readonly base: Pack, readonly detail: Pack) {}

  static async create(base: Uint8Array, detail: Uint8Array): Promise<Atlas> {
    const a = new Atlas(new Pack(base), new Pack(detail));
    a.countries = await Promise.all(Object.keys(a.base.layers.countries.tiles).map(async (id) => {
      const rings = await a.base.lines('countries', id);
      const box = [Infinity, Infinity, -Infinity, -Infinity];
      for (const r of rings) for (let i = 0; i < r.length; i += 2) {
        box[0] = Math.min(box[0], r[i]); box[1] = Math.min(box[1], r[i + 1]);
        box[2] = Math.max(box[2], r[i]); box[3] = Math.max(box[3], r[i + 1]);
      }
      return { id, rings, box };
    }));
    return a;
  }

  countryName(id: string) { return this.base.layers.countries.names?.[id] ?? id; }

  /** Country at a point. Coasts are simplified, so a point just off shore
   *  takes the nearest coast within about 30 km. */
  country(p: LatLon): string {
    const near = this.countries.filter((c) => p.lon > c.box[0] - 0.3 && p.lon < c.box[2] + 0.3 && p.lat > c.box[1] - 0.3 && p.lat < c.box[3] + 0.3);
    for (const c of near) {
      let n = 0;
      for (const r of c.rings) if (inRing(r, p.lon, p.lat)) n++;
      if (n % 2) return c.id;
    }
    let best = 0.3, id = '';
    const k = Math.cos((p.lat * Math.PI) / 180);
    for (const c of near) for (const r of c.rings) for (let i = 2; i < r.length; i += 2) {
      const ax = (r[i - 2] - p.lon) * k, ay = r[i - 1] - p.lat, dx = (r[i] - p.lon) * k - ax, dy = r[i + 1] - p.lat - ay;
      const len = dx * dx + dy * dy, u = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
      const d = Math.hypot(ax + u * dx, ay + u * dy);
      if (d < best) { best = d; id = c.id; }
    }
    return id;
  }

  /** The country's landmass around a point, as world coordinates. */
  landmass(p: LatLon): Vec[] {
    const c = this.countries.find((x) => x.id === this.country(p));
    if (!c) return [];
    const size = (r: Float64Array) => { let a = 0; for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) a += r[j] * r[i + 1] - r[i] * r[j + 1]; return Math.abs(a); };
    const rings = [...c.rings].sort((a, b) => size(b) - size(a));
    const ring = rings.find((r) => inRing(r, p.lon, p.lat)) ?? rings[0];
    return Array.from({ length: ring.length / 2 }, (_, i) => [mercX(ring[i * 2]), mercY(ring[i * 2 + 1])] as Vec);
  }

  private async tile(tx: number, ty: number): Promise<City[]> {
    const key = `${((tx + 18) % 36 + 36) % 36 - 18},${ty}`;
    let t = this.cityTiles.get(key);
    if (!t) {
      const b = await this.detail.raw('cities', key);
      t = b ? new TextDecoder().decode(b).split('\n').map((l) => {
        const [name, lat, lon, pop, cc] = l.split('\t');
        return { name, lat: +lat / 1000, lon: +lon / 1000, pop: +pop, cc };
      }) : [];
      this.cityTiles.set(key, t);
    }
    return t;
  }

  /** Cities within `radius` km, largest first. */
  async cities(p: LatLon, radius: number, minPop = 0): Promise<City[]> {
    const dLat = radius / 111, dLon = Math.min(180, dLat / Math.max(0.05, Math.cos((p.lat * Math.PI) / 180)));
    const jobs: Promise<City[]>[] = [];
    for (let x = Math.floor((p.lon - dLon) / 10); x <= Math.floor((p.lon + dLon) / 10); x++)
      for (let y = Math.floor((p.lat - dLat) / 10); y <= Math.floor((p.lat + dLat) / 10); y++) jobs.push(this.tile(x, y));
    return (await Promise.all(jobs)).flat().filter((c) => c.pop >= minPop && km(c, p) <= radius)
      .sort((a, b) => b.pop - a.pop || (a.name < b.name ? -1 : 1));
  }

  /** Name for a place: the nearest town, with a pull towards bigger ones. */
  async placeName(p: LatLon): Promise<string> {
    for (const radius of [40, 200]) {
      let best = Infinity, name = '';
      for (const c of await this.cities(p, radius)) {
        const d = km(c, p) - 3 * Math.log10(Math.max(1, c.pop / 1000));
        if (d < best) { best = d; name = c.name; }
      }
      if (name) return name;
    }
    const id = this.country(p);
    return id ? this.countryName(id) : 'Open sea';
  }
}
