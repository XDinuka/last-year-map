// Builds the bundled map packs from Natural Earth (public domain) and
// GeoNames (CC BY 4.0). Run with `npm run data`; the output is committed, so
// ordinary builds need no network.
//
// Pack layout: "LYMP" | u32 header length | header JSON | gzip blobs.
// Header: { layers: { name: { scale, tiles: { key: [offset, length] } } } }
// Geometry blob: varint line count, then per line varint point count and
// zigzag-delta varint lon/lat, quantised to 1/scale degrees.
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const CACHE = new URL('../.cache/', import.meta.url).pathname;
const OUT = new URL('../public/data/', import.meta.url).pathname;
const NE = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/';
const TILE = 10;
const BUFFER = 0.05;
mkdirSync(CACHE, { recursive: true });
mkdirSync(OUT, { recursive: true });

async function fetchTo(url, name) {
  if (existsSync(CACHE + name)) return;
  console.log('fetching', url);
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  await pipeline(Readable.fromWeb(r.body), createWriteStream(CACHE + name));
}
async function ne(name) {
  await fetchTo(`${NE}${name}.geojson`, `${name}.geojson`);
  return JSON.parse(readFileSync(`${CACHE}${name}.geojson`, 'utf8')).features;
}

// ---------- geometry ----------
const rings = (g) => !g ? [] : g.type === 'Polygon' ? g.coordinates
  : g.type === 'MultiPolygon' ? g.coordinates.flat() : [];
const lines = (g) => !g ? [] : g.type === 'LineString' ? [g.coordinates]
  : g.type === 'MultiLineString' ? g.coordinates : [];

function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  // Closed rings have coincident ends: split them at the farthest point.
  while (stack.length) {
    const [a, b] = stack.pop();
    const k = Math.cos((pts[a][1] * Math.PI) / 180);
    const ax = pts[a][0] * k, ay = pts[a][1];
    const dx = pts[b][0] * k - ax, dy = pts[b][1] - ay, len = dx * dx + dy * dy;
    let best = 0, at = -1;
    for (let i = a + 1; i < b; i++) {
      const px = pts[i][0] * k - ax, py = pts[i][1] - ay;
      const u = len ? Math.max(0, Math.min(1, (px * dx + py * dy) / len)) : 0;
      const d = Math.hypot(px - u * dx, py - u * dy);
      if (d > best) { best = d; at = i; }
    }
    if (best > tol) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

function clipHalf(pts, axis, limit, sign) {
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const ia = sign * (a[axis] - limit) >= 0, ib = sign * (b[axis] - limit) >= 0;
    if (ia) out.push(a);
    if (ia !== ib) {
      const t = (limit - a[axis]) / (b[axis] - a[axis]);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}
function clipRing(ring, [x0, y0, x1, y1]) {
  let r = ring;
  for (const [axis, lim, sign] of [[0, x0, 1], [0, x1, -1], [1, y0, 1], [1, y1, -1]]) {
    if (r.length) r = clipHalf(r, axis, lim, sign);
  }
  return r;
}
function clipLine(pts, [x0, y0, x1, y1]) {
  const out = [];
  let cur = null;
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
    let t0 = 0, t1 = 1, ok = true;
    for (const [p, q] of [[ax - bx, ax - x0], [bx - ax, x1 - ax], [ay - by, ay - y0], [by - ay, y1 - ay]]) {
      if (p === 0) { if (q < 0) ok = false; } else {
        const r = q / p;
        if (p < 0) t0 = Math.max(t0, r); else t1 = Math.min(t1, r);
      }
    }
    if (!ok || t0 > t1) { cur = null; continue; }
    if (!cur || t0 > 0) { cur = [[ax + (bx - ax) * t0, ay + (by - ay) * t0]]; out.push(cur); }
    cur.push([ax + (bx - ax) * t1, ay + (by - ay) * t1]);
    if (t1 < 1) cur = null;
  }
  return out;
}

// The outline of a land ring without the artificial edges along the
// antimeridian and the bottom of the map.
function outline(ring) {
  const edge = (a, b) => (Math.abs(a[0]) > 179.99 && Math.abs(b[0]) > 179.99) || (a[1] < -89 && b[1] < -89);
  const out = [];
  let cur = [ring[0]];
  for (let i = 1; i < ring.length; i++) {
    if (edge(ring[i - 1], ring[i])) { if (cur.length > 1) out.push(cur); cur = [ring[i]]; } else cur.push(ring[i]);
  }
  if (cur.length > 1) out.push(cur);
  return out;
}

// ---------- encoding ----------
class Writer {
  b = [];
  u(v) { while (v > 127) { this.b.push((v & 127) | 128); v = Math.floor(v / 128); } this.b.push(v); }
  s(v) { this.u(v < 0 ? -v * 2 - 1 : v * 2); }
}
function encode(list, scale, minPts) {
  const q = [];
  for (const l of list) {
    const o = [];
    for (const [x, y] of l) {
      const a = Math.round(x * scale), b = Math.round(y * scale), p = o[o.length - 1];
      if (!p || p[0] !== a || p[1] !== b) o.push([a, b]);
    }
    if (o.length >= minPts) q.push(o);
  }
  if (!q.length) return null;
  const w = new Writer();
  w.u(q.length);
  for (const o of q) {
    w.u(o.length);
    let px = 0, py = 0;
    for (const [x, y] of o) { w.s(x - px); w.s(y - py); px = x; py = y; }
  }
  return gzipSync(Buffer.from(w.b), { level: 9 });
}

class Pack {
  layers = {}; blobs = []; at = 0;
  add(layer, meta, key, blob) {
    if (!blob) return;
    (this.layers[layer] ??= { ...meta, tiles: {} }).tiles[key] = [this.at, blob.length];
    this.blobs.push(blob);
    this.at += blob.length;
  }
  write(name) {
    const head = Buffer.from(JSON.stringify({ layers: this.layers }));
    const pre = Buffer.alloc(8);
    pre.write('LYMP'); pre.writeUInt32LE(head.length, 4);
    const out = Buffer.concat([pre, head, ...this.blobs]);
    writeFileSync(OUT + name, out);
    console.log(name, (out.length / 1024).toFixed(0), 'KiB',
      Object.entries(this.layers).map(([k, l]) => `${k}:${(Object.values(l.tiles).reduce((a, t) => a + t[1], 0) / 1024).toFixed(0)}K`).join(' '));
  }
}

function tiled(pack, layer, list, isRing, scale) {
  const tiles = new Map();
  for (const l of list) {
    let x0 = 999, y0 = 999, x1 = -999, y1 = -999;
    for (const [x, y] of l) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    for (let tx = Math.floor((x0 - BUFFER) / TILE); tx <= Math.floor((x1 + BUFFER) / TILE); tx++) {
      for (let ty = Math.floor((y0 - BUFFER) / TILE); ty <= Math.floor((y1 + BUFFER) / TILE); ty++) {
        if (tx < -18 || tx > 17 || ty < -9 || ty > 8) continue;
        const b = isRing ? BUFFER : 0;
        const box = [tx * TILE - b, ty * TILE - b, (tx + 1) * TILE + b, (ty + 1) * TILE + b];
        const parts = isRing ? [clipRing(l, box)] : clipLine(l, box);
        const key = `${tx},${ty}`;
        if (!tiles.has(key)) tiles.set(key, []);
        tiles.get(key).push(...parts);
      }
    }
  }
  for (const [key, parts] of [...tiles].sort()) pack.add(layer, { scale, tile: TILE }, key, encode(parts, scale, isRing ? 3 : 2));
}

// ---------- base pack: the whole world, light ----------
const base = new Pack();
{
  const S = 200;
  const land = (await ne('ne_50m_land')).flatMap((f) => rings(f.geometry)).map((r) => simplify(r, 0.01));
  base.add('land', { scale: S }, 'all', encode(land, S, 3));
  base.add('coast', { scale: S }, 'all', encode(land.flatMap(outline), S, 2));
  const lakes = (await ne('ne_50m_lakes')).flatMap((f) => rings(f.geometry)).map((r) => simplify(r, 0.01));
  base.add('lakes', { scale: S }, 'all', encode(lakes, S, 3));
  const borders = (await ne('ne_50m_admin_0_boundary_lines_land')).flatMap((f) => lines(f.geometry)).map((l) => simplify(l, 0.01));
  base.add('borders', { scale: S }, 'all', encode(borders, S, 2));
  // One blob per country: rings with their polygon structure flattened
  // (even-odd point-in-polygon does not need it).
  const names = {};
  for (const f of await ne('ne_50m_admin_0_countries')) {
    const p = f.properties, id = p.ADM0_A3;
    names[id] = p.NAME_LONG ?? p.NAME;
    base.add('countries', { scale: S }, id, encode(rings(f.geometry).map((r) => simplify(r, 0.01)), S, 3));
  }
  base.layers.countries.names = names;
  base.write('base.pack');
}

// ---------- detail pack: 10° tiles ----------
const detail = new Pack();
{
  const S = 2000, T = 0.0015;
  const land = [...await ne('ne_10m_land'), ...await ne('ne_10m_minor_islands')].flatMap((f) => rings(f.geometry)).map((r) => simplify(r, T));
  tiled(detail, 'land', land, true, S);
  tiled(detail, 'coast', land.flatMap(outline), false, S);
  tiled(detail, 'lakes', (await ne('ne_10m_lakes')).flatMap((f) => rings(f.geometry)).map((r) => simplify(r, T)), true, S);
  tiled(detail, 'borders', (await ne('ne_10m_admin_0_boundary_lines_land')).flatMap((f) => lines(f.geometry)).map((l) => simplify(l, T)), false, S);
  const roads = (await ne('ne_10m_roads')).filter((f) => !/ferry/i.test(f.properties.type ?? '') && !/ferry/i.test(f.properties.featurecla ?? ''));
  tiled(detail, 'roads', roads.flatMap((f) => lines(f.geometry)).map((l) => simplify(l, 0.004)), false, 1000);
}

// ---------- cities: name, position, population, country ----------
{
  await fetchTo('https://download.geonames.org/export/dump/cities1000.zip', 'cities1000.zip');
  if (!existsSync(CACHE + 'cities1000.txt')) execFileSync('unzip', ['-qo', 'cities1000.zip'], { cwd: CACHE });
  const tiles = new Map();
  for (const line of readFileSync(CACHE + 'cities1000.txt', 'utf8').split('\n')) {
    const c = line.split('\t');
    if (c.length < 15) continue;
    // Skip city districts, abandoned, historical and destroyed places.
    if (['PPLX', 'PPLQ', 'PPLH', 'PPLW', 'PPLCH'].includes(c[7])) continue;
    const lat = +c[4], lon = +c[5], pop = +c[14];
    const key = `${Math.min(17, Math.floor(lon / TILE))},${Math.floor(lat / TILE)}`;
    if (!tiles.has(key)) tiles.set(key, []);
    tiles.get(key).push([c[1], Math.round(lat * 1000), Math.round(lon * 1000), pop, c[8]]);
  }
  for (const [key, list] of [...tiles].sort()) {
    list.sort((a, b) => b[3] - a[3] || (a[0] < b[0] ? -1 : 1));
    const text = list.map((r) => r.join('\t')).join('\n');
    detail.add('cities', { tile: TILE }, key, gzipSync(Buffer.from(text), { level: 9 }));
  }
}
detail.write('detail.pack');
