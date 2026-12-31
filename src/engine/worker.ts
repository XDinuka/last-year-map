/// <reference lib="webworker" />
import type { Camera, LatLon, Settings, TimelineData, Trip } from './types';
import { Atlas } from './mapdata';
import { FPS, H, W, clamp, mercX, mercY, toScreen, unmercX, unmercY } from './math';
import { TimelineError, parseTimeline } from './parse';
import { detectHome, detectTrips } from './trips';
import { type PhotoMatch, type PhotoQuery, matchPhotos } from './photos';
import { type Scene, buildScene, cameraAt } from './scene';
import { MapPainter, Renderer, type Sprites, ballSprite, font } from './render';
import { canEncodeAudio } from 'mediabunny';
import type { Soundtrack } from './music';
import { SIZES, type SizeName, encodeVideo, encoderConfig } from './export';

export interface TripInfo {
  id: string; start: number; end: number; offset: number; km: number; reach: number;
  name: string; country: string; abroad: boolean; tour: boolean; flights: number;
}
export interface TripEdit { id: string; name: string; tour: boolean }
export interface PhotoFile extends PhotoQuery { bitmap?: ImageBitmap }

let atlas: Atlas, map: MapPainter;
let years = new Map<number, TimelineData>();
let year = 0, home: LatLon, trips: Trip[] = [];
let scene: Scene | null = null;
let abort: AbortController | null = null;
const pictures = new Map<string, ImageBitmap>();
let preview: { k: number; canvas: OffscreenCanvas; ctx: OffscreenCanvasRenderingContext2D; renderer: Renderer } | null = null;
const measurer = new OffscreenCanvas(8, 8).getContext('2d')!;

const chosen = (edits: TripEdit[]) => edits.flatMap((e) => {
  const t = trips.find((x) => x.id === e.id);
  return t ? [{ ...t, tour: e.tour, destination: { ...t.destination, name: e.name } }] : [];
});
function sprites(s: Scene, k: number): Sprites {
  return new Map(s.photoSpots.map((p) => [p.id, ballSprite(pictures.get(p.id) ?? null, s.balls.diameter, s.trips[p.trip].colour, k)]));
}
function drawer(s: Scene, width: number) {
  const k = width / W, canvas = new OffscreenCanvas(width, Math.round((width * H) / W));
  const ctx = canvas.getContext('2d', { alpha: false })!;
  return { k, canvas, ctx, renderer: new Renderer(map, sprites(s, k), k) };
}

export const api = {
  /** Everything the app will ever fetch is loaded here, before any user data. */
  async init(urls: { base: string; detail: string; fonts: { url: string; weight: string; range: string }[] }) {
    const get = async (url: string) => {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`Could not load ${url} (${r.status}).`);
      return new Uint8Array(await r.arrayBuffer());
    };
    const [base, detail] = await Promise.all([
      get(urls.base), get(urls.detail),
      ...urls.fonts.map(async (f) => {
        const face = new FontFace('Poppins', await get(f.url).then((b) => b.buffer), { weight: f.weight, unicodeRange: f.range });
        (self as unknown as { fonts: FontFaceSet }).fonts.add(await face.load());
      }),
    ]) as [Uint8Array, Uint8Array];
    atlas = await Atlas.create(base, detail);
    map = new MapPainter(atlas.base, atlas.detail);
    await map.init();
    // Not every browser can encode AAC. Those get an encoder now, so that
    // nothing needs to be fetched once the user has added data.
    let sound = await canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: 48000, bitrate: 192_000 }).catch(() => false);
    if (!sound) sound = await import('@mediabunny/aac-encoder').then((m) => { m.registerAacEncoder(); return true; }, () => false);
    const [full, small] = await Promise.all([encoderConfig(SIZES[1080]), encoderConfig(SIZES[720])]);
    return { 1080: !!full, 720: !!small, sound };
  },

  async load(file: File) {
    let json: unknown;
    try { json = JSON.parse(await file.text()); } catch { throw new TimelineError('not-json', 'This file is not valid JSON. It may be incomplete.'); }
    years = parseTimeline(json);
    trips = []; scene = preview = null;
    return [...years].map(([y, d]) => ({ year: y, points: d.points.length })).sort((a, b) => b.year - a.year);
  },

  async analyse(forYear: number, at: LatLon | null, minReach: number) {
    const d = years.get(forYear);
    if (!d) throw new Error('No data for this year.');
    year = forYear; home = at ?? detectHome(d); scene = preview = null;
    trips = await detectTrips(d, home, atlas, minReach);
    const offset = (t: number) => d.offsets.length ? d.offsets.reduce((a, b) => (b.t <= t ? b : a)).min : 0;
    return {
      home, homeName: await atlas.placeName(home),
      trips: trips.map((t): TripInfo => ({
        id: t.id, start: t.start, end: t.end, offset: offset(t.start), km: t.km, reach: t.reach, name: t.destination.name,
        country: t.country ? atlas.countryName(t.country) : '', abroad: t.abroad, tour: t.tour, flights: t.pieces.filter((p) => p.flight).length,
      })),
    };
  },

  /** Map for choosing home, centred on a place, with town names. */
  async homeMap(centre: LatLon, pxPerDegree: number, width: number, height: number, px: number) {
    const k = width / W, s = (pxPerDegree * 360) / k;
    // The painter centres on its own anchor; shift to this canvas's middle.
    const c: Camera = { x: mercX(centre.lon), s, y: mercY(centre.lat) + (775 - height / k / 2) / s };
    await map.prepare([c]);
    const canvas = new OffscreenCanvas(width, height), ctx = canvas.getContext('2d', { alpha: false })!;
    map.draw(ctx, c, k);
    const radius = Math.min(2000, (Math.hypot(width, height) / 2 / pxPerDegree) * 111);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.textAlign = 'center'; ctx.lineJoin = 'round';
    const taken: number[][] = [];
    for (const city of (await atlas.cities(centre, radius)).slice(0, 400)) {
      if (taken.length >= 24) break;
      const x = mercX(city.lon), [sx, sy] = toScreen(c, x - Math.round(x - c.x), mercY(city.lat)).map((v) => v * k);
      ctx.font = font(500, px);
      const w = ctx.measureText(city.name).width / 2 + 8, b = [sx - w, sy - px * 1.6, sx + w, sy + 6];
      if (b[0] < 0 || b[2] > width || b[1] < 0 || b[3] > height || taken.some((t) => b[0] < t[2] && b[2] > t[0] && b[1] < t[3] && b[3] > t[1])) continue;
      taken.push(b);
      ctx.fillStyle = '#8fa0c8'; ctx.beginPath(); ctx.arc(sx, sy, px / 6, 0, 7); ctx.fill();
      ctx.strokeStyle = '#02050d'; ctx.lineWidth = px / 4;
      ctx.strokeText(city.name, sx, sy - px * 0.5); ctx.fillText(city.name, sx, sy - px * 0.5);
    }
    return canvas.transferToImageBitmap();
  },
  /** Where the middle of the home map is after dragging by (dx, dy) pixels. */
  async pan(centre: LatLon, pxPerDegree: number, dx: number, dy: number): Promise<LatLon> {
    const s = pxPerDegree * 360;
    return { lon: unmercX(mercX(centre.lon) - dx / s), lat: clamp(unmercY(mercY(centre.lat) - dy / s), -80, 80) };
  },

  async match(edits: TripEdit[], photos: PhotoQuery[]): Promise<PhotoMatch[]> {
    return matchPhotos(photos, chosen(edits), years.get(year)!, year);
  },
  async picture(id: string, bitmap: ImageBitmap | null) {
    pictures.get(id)?.close();
    if (bitmap) pictures.set(id, bitmap); else pictures.delete(id);
  },

  async build(settings: Settings, edits: TripEdit[], photos: PhotoQuery[]) {
    const shown = chosen(edits), found = matchPhotos(photos, shown, years.get(year)!, year);
    preview = null;
    scene = await buildScene({
      year, trips: shown, home, atlas, settings,
      photos: found.flatMap((m) => (m.status === 'ok' ? [m] : [])),
      measure: (text, px) => { measurer.font = font(600, px); return measurer.measureText(text).width; },
    });
    const s = scene;
    await map.prepare((function* () { for (let f = 0; f < s.frames; f++) yield cameraAt(s, f / FPS); })());
    return { frames: s.frames, fps: FPS, totalKm: s.totalKm, trips: s.trips.length, photos: s.balls.count, warnings: s.warnings };
  },
  async frame(n: number, width: number) {
    if (!scene) throw new Error('The preview is not ready.');
    if (!preview || preview.canvas.width !== width) preview = drawer(scene, width);
    preview.renderer.renderFrame(preview.ctx, scene, clamp(n, 0, scene.frames - 1));
    return createImageBitmap(preview.canvas);
  },

  async export(sizeName: SizeName, sound: Soundtrack | null) {
    if (!scene) throw new Error('The preview is not ready.');
    const s = scene, size = SIZES[sizeName], d = drawer(s, size.width);
    abort = new AbortController();
    let told = 0;
    return encodeVideo(d.canvas, size, s.frames, (i) => d.renderer.renderFrame(d.ctx, s, i), (done) => {
      if (performance.now() - told > 200 || done === s.frames) { told = performance.now(); postMessage({ progress: done / s.frames }); }
    }, abort.signal, sound);
  },
  async cancel() { abort?.abort(); },
};
export type Api = typeof api;

onmessage = async (e: MessageEvent<{ id: number; method: keyof Api; args: unknown[] }>) => {
  const { id, method, args } = e.data;
  try {
    const value = await (api[method] as (...a: unknown[]) => Promise<unknown>)(...args);
    const move = value instanceof ImageBitmap || value instanceof ArrayBuffer ? [value as Transferable] : [];
    postMessage({ id, value }, move);
  } catch (err) {
    const x = err as Error & { code?: string };
    postMessage({ id, error: { name: x.name, message: x.message, code: x.code } });
  }
};
