import type { Camera, LatLon, PhotoPlacement, Settings, Trip, Vec } from './types';
import type { Atlas } from './mapdata';
import {
  FPS, W, bounds, clamp, fit, hull, km, lastAtOrBefore, lerp, mercX, mercY, mixCamera, nearX, quintic, toScreen, unit, unmercX, unmercY,
} from './math';
import { type Route, LaneGrid, buildRoute, pointAt, progressAtTime, unwrap } from './routes';
import { type Collider, type Simulation, type Spawn, ballSize, simulate } from './physics';

const PALETTE = ('ff8a3d ff4d6d ffd23f 5ee072 9b7bff 3da5ff ff6ad5 2ee6d6 ffab91 d4f53c ff3b30 7de3ff ' +
  'c084fc ffb000 22d38a ff2fa0 a5b4fc fff1a8').split(' ');
export const tripColour = (i: number) => (i < PALETTE.length ? `#${PALETTE[i]}` : `hsl(${Math.round((i * 137.508) % 360)} 85% 65%)`);

export interface Label {
  text: string; x: number; y: number; size: number; grey: boolean; colour: string;
  /** Text start relative to the place, chosen to avoid collisions. */
  dx: number; dy: number;
  /** Seconds at which it appears. */
  at: number;
}
export interface LabelSet { labels: Label[]; camera: Camera; from: number; to: number }
/** Progress against time as straight segments: [seconds, progress]. */
export type Knots = Vec[];
export interface SceneTrip { route: Route; colour: string; km: number; knots: Knots }
interface Move { a: number; b: number; to: Camera }
interface MapBody { hull: Vec[]; pad: number; grow: number; camera: Camera }

export interface Scene {
  settings: Settings;
  year: number;
  frames: number;
  /** Seconds at which the wrap-up starts. */
  wrap: number;
  home: Vec;
  trips: SceneTrip[];
  main: Camera;
  moves: Move[];
  labelSets: LabelSet[];
  bodies: MapBody[];
  totalKm: number;
  balls: Simulation;
  /** World position each photo drops from, in ball order. */
  photoSpots: { x: number; y: number; trip: number; id: string }[];
  crowded: boolean;
  warnings: string[];
}

const MAIN_BOX = { x0: 40, x1: 1040, y0: 380, y1: 1170 };
const TOUR_PAD = 90;
const TOUR_BOX = { x0: 130, x1: 950, y0: 460, y1: 1080 };
const FINAL_GROW = 1.14;
const FINAL_BOX = { x0: 90, x1: 990, y0: 570, y1: 1130 };

export function cameraAt(s: Pick<Scene, 'main' | 'moves'>, t: number): Camera {
  return s.moves.reduce((c, m) => mixCamera(c, m.to, quintic(unit(t, m.a, m.b))), s.main);
}
export function progressAt(k: Knots, t: number): number {
  const i = lastAtOrBefore(k, t, (p) => p[0]);
  if (i < 0) return k[0][1];
  if (i >= k.length - 1) return k[k.length - 1][1];
  return lerp(k[i][1], k[i + 1][1], (t - k[i][0]) / (k[i + 1][0] - k[i][0]));
}
/** First moment at which the progress reaches `f`. */
export function timeOf(k: Knots, f: number): number {
  for (let i = 1; i < k.length; i++) {
    if (k[i][1] >= f) {
      const d = k[i][1] - k[i - 1][1];
      return d > 0 ? lerp(k[i - 1][0], k[i][0], clamp((f - k[i - 1][1]) / d, 0, 1)) : k[i - 1][0];
    }
  }
  return k[k.length - 1][0];
}

// ---------- tours ----------
interface Tour {
  /** Pieces drawn at close-up scale. */
  first: number; last: number;
  close: Camera; overview: Camera;
  /** World points of the route near the stops. */
  area: Vec[];
  leave: number; back: number;
}
/** The part of a tour spent at its destinations, without airport layovers. */
function planTour(trip: Trip, home: LatLon, homeX: number, homeCountry: string): Tour {
  const world = unwrap(trip, homeX), HOUR = 3600e3;
  const ground = trip.pieces.map((p, i) => ({ i, p })).filter(({ p }) => !p.flight);
  const span = ({ p }: { p: Trip['pieces'][0] }) => p.points[p.points.length - 1].t - p.points[0].t;
  const isAway = (p: LatLon & { country?: string }) => (trip.abroad ? !!p.country && p.country !== homeCountry : km(p, home) > trip.reach / 2);
  const stopsIn = (p: Trip['pieces'][0]) => trip.stops.filter((s) => s.end > p.points[0].t && s.start < p.points[p.points.length - 1].t && isAway(s));
  let stay = ground.filter((g) => stopsIn(g.p).length && span(g) > 20 * HOUR);
  if (!stay.length) stay = ground.filter((g) => stopsIn(g.p).length).sort((a, b) => span(b) - span(a)).slice(0, 1);
  const x = (lon: number) => nearX(mercX(lon), nearX(mercX(trip.destination.lon), homeX));
  let first = 0, last = trip.pieces.length - 1;
  let places: Vec[] = [[x(trip.destination.lon), mercY(trip.destination.lat)]];
  let leave = trip.start, back = trip.end;
  if (stay.length) {
    first = Math.min(...stay.map((s) => s.i)); last = Math.max(...stay.map((s) => s.i));
    const stops = stay.flatMap((g) => stopsIn(g.p));
    // Match each stop to the unwrapped route it lies on.
    places = stops.map((s) => {
      const near = world.slice(first, last + 1).flat().reduce((a, b) => (Math.abs(b.t - s.start) < Math.abs(a.t - s.start) ? b : a));
      return [nearX(mercX(s.lon), near.x), mercY(s.lat)];
    });
    leave = trip.pieces[first].points[0].t;
    const end = trip.pieces[last].points;
    back = end[end.length - 1].t;
  }
  const close = fit(places, TOUR_BOX, 80);
  const near = (p: { x: number; y: number }) => {
    const [sx, sy] = toScreen(close, p.x, p.y);
    return sx > 60 && sx < W - 60 && sy > MAIN_BOX.y0 && sy < 1160;
  };
  const inside = world.slice(first, last + 1).flat().filter(near);
  if (inside.length) { leave = Math.max(leave, inside[0].t); back = Math.min(back, inside[inside.length - 1].t); }
  const area = [...places, ...inside.map((p): Vec => [p.x, p.y])];
  const all = world.flat().map((p): Vec => [p.x, p.y]);
  return { first, last, close, area, leave, back, overview: fit([[homeX, mercY(home.lat)], ...all], MAIN_BOX, 200) };
}

// ---------- timing ----------
/** Slot length in seconds for each trip. */
export function allotTime(trips: { km: number; tour: boolean }[], total: number, scale: number): { slots: number[]; close: boolean[] } {
  const tours = trips.map((t, i) => ({ i, t })).filter(({ t }) => t.tour).sort((a, b) => b.t.km - a.t.km);
  const others = trips.length - tours.length;
  const cap = others ? total * 0.6 : total;
  // Below 4 s a tour's zooms are unpleasant, so with many tours only the
  // longest get a close-up and the rest are drawn like any other trip.
  const chosen = tours.slice(0, Math.max(1, Math.floor(cap / (4 * scale))));
  const close = trips.map((_, i) => chosen.some((c) => c.i === i));
  const rest = trips.length - chosen.length;
  const slot = chosen.length ? Math.min(rest ? 10 * scale : Infinity, (rest ? cap : total) / chosen.length) : 0;
  const weight = trips.map((t, i) => (close[i] ? 0 : clamp(Math.sqrt(t.km / 200), 0.6, 1.8)));
  const sum = weight.reduce((a, b) => a + b, 0), left = total - slot * chosen.length;
  return { slots: trips.map((_, i) => (close[i] ? slot : (left * weight[i]) / sum)), close };
}
/** Maps the reference 10 s tour timeline onto a slot. Long slots stretch the
 *  stay, not the zooms. */
function tourClock(start: number, slot: number): (t: number) => number {
  const z = Math.min(slot / 10, 1.5);
  return (t) => start + t * z + (t > 5 ? slot - 10 * z : 0);
}

// ---------- labels ----------
export type Measure = (text: string, px: number) => number;
interface Want { text: string; x: number; y: number; size: number; at: number; colour: string; grey?: boolean }
/** Places labels in order of importance, dropping those that do not fit. */
function placeLabels(wants: Want[], camera: Camera, home: Vec, measure: Measure, top: number): Label[] {
  const taken: number[][] = [];
  const h = toScreen(camera, home[0], home[1]);
  const dots = [[h[0], h[1]], ...wants.map((w) => toScreen(camera, w.x, w.y))];
  const out: Label[] = [];
  for (const w of wants) {
    const [sx, sy] = toScreen(camera, w.x, w.y);
    if (sx < 0 || sx > W || sy < 370 || sy > 1240) continue;
    if (out.some((o) => o.text === w.text && Math.hypot((o.x - w.x) * camera.s, (o.y - w.y) * camera.s) < 60)) continue;
    const tw = measure(w.text, w.size), a = w.size * 0.36, g = w.size * 0.5 + 6;
    const spots: Vec[] = [[g, a], [-g - tw, a], [-tw / 2, -g], [-tw / 2, g + w.size * 0.72], [g * 0.7, -g * 0.7], [g * 0.7, g * 0.7 + a * 1.6], [-g * 0.7 - tw, -g * 0.7], [-g * 0.7 - tw, g * 0.7 + a * 1.6]];
    const spot = spots.find(([dx, dy]) => {
      const b = [sx + dx - 5, sy + dy - w.size * 0.85, sx + dx + tw + 5, sy + dy + w.size * 0.28];
      if (b[0] < 14 || b[2] > W - 14 || b[1] < top) return false;
      if (taken.some((t) => b[0] < t[2] && b[2] > t[0] && b[1] < t[3] && b[3] > t[1])) return false;
      if (dots.some((d) => d[0] > b[0] && d[0] < b[2] && d[1] > b[1] && d[1] < b[3])) return false;
      taken.push(b);
      return true;
    });
    if (spot) out.push({ ...w, grey: !!w.grey, dx: spot[0], dy: spot[1] });
  }
  return out;
}

export interface SceneInput {
  year: number; trips: Trip[]; home: LatLon; atlas: Atlas; settings: Settings; photos: PhotoPlacement[]; measure: Measure;
}

export async function buildScene(input: SceneInput): Promise<Scene> {
  const { trips, home, atlas, settings, measure } = input;
  if (!trips.length) throw new Error('Choose at least one trip.');
  const scale = settings.seconds / 60, tripTime = 53.5 * scale, wrap = tripTime;
  const homeX = mercX(home.lon), homeW: Vec = [homeX, mercY(home.lat)];
  const homeCountry = atlas.country(home), warnings: string[] = [];
  const { slots, close } = allotTime(trips, tripTime, scale);

  // Main view: the home-region trips, and the whole country if it is small.
  const region: Vec[] = [homeW];
  trips.forEach((t) => { if (!t.tour) for (const p of unwrap(t, homeX).flat()) region.push([p.x, p.y]); });
  let main = fit(region, MAIN_BOX, 120);
  const land = atlas.landmass(home).map(([x, y]): Vec => [nearX(x, homeX), y]);
  const whole = land.length ? fit([...region, ...land], MAIN_BOX, 120) : main;
  const wholeCountry = land.length > 0 && whole.s > main.s / 1.7;
  if (wholeCountry) main = whole;

  // Routes, in main-view lanes.
  const grid = new LaneGrid(), tours = trips.map((t, i) => (close[i] ? planTour(t, home, homeX, homeCountry) : null));
  let clock = 0;
  const moves: Move[] = [], sceneTrips: SceneTrip[] = [];
  trips.forEach((trip, i) => {
    const tour = tours[i], start = clock, slot = slots[i];
    clock += slot;
    const abroad = (p: number) => !!tour && p >= tour.first && p <= tour.last;
    const route = buildRoute(trip, i, homeX, main.s, grid,
      (p) => (abroad(p) ? Math.max(main.s, tour!.close.s) : main.s),
      (p) => (trip.pieces[p].flight && (!tour || abroad(p)) ? 0.3 : 1));
    let knots: Knots = [[start, 0], [start + slot * 0.92, 1]];
    if (tour) {
      const c = tourClock(start, slot);
      const f1 = progressAtTime(route, tour.leave), f2 = Math.max(f1, progressAtTime(route, tour.back));
      knots = [[c(0.2), 0], [c(1.35), f1], [c(1.45), f1], [c(8.1), f2], [c(8.4), f2], [c(9.6), 1]];
      moves.push(
        { a: c(-0.3), b: c(1.2), to: tour.overview }, { a: c(0.7), b: c(2.5), to: tour.close },
        { a: c(7.5), b: c(9.1), to: tour.overview }, { a: c(8.9), b: c(10.8), to: main },
      );
    }
    sceneTrips.push({ route, colour: tripColour(i), km: trip.km, knots });
  });

  const everything: Vec[] = [homeW];
  for (const { route } of sceneTrips) for (let i = 0; i < route.x.length; i += 4) everything.push([route.x[i], route.y[i]]);
  const final = fit(everything, FINAL_BOX, 120);
  moves.push({ a: wrap, b: wrap + 2.4 * scale, to: final });

  // Labels.
  const destination = (i: number, size: number, at: number): Want => {
    const d = trips[i].destination, r = sceneTrips[i].route, p = pointAt(r, progressAtTime(r, d.t));
    return { text: d.name, x: nearX(mercX(d.lon), p.x), y: mercY(d.lat), size, at, colour: sceneTrips[i].colour };
  };
  const reached = (i: number) => timeOf(sceneTrips[i].knots, progressAtTime(sceneTrips[i].route, trips[i].destination.t));
  const byKm = trips.map((_, i) => i).sort((a, b) => trips[b].km - trips[a].km);
  const homeName = await atlas.placeName(home);
  /** One big city for orientation that is not already labelled. */
  const landmark = async (c: Camera, wants: Want[], at: number): Promise<Want[]> => {
    const centre = { lat: unmercY(c.y), lon: unmercX(c.x) };
    const radius = Math.min(1500, km(centre, { lat: centre.lat, lon: unmercX(c.x + Math.min(0.24, 480 / c.s)) }));
    for (const city of (await atlas.cities(centre, radius, 20000)).slice(0, 40)) {
      if (city.name === homeName && city.pop < 500000) continue;
      const x = nearX(mercX(city.lon), c.x), y = mercY(city.lat), [sx, sy] = toScreen(c, x, y);
      if (sx < 60 || sx > W - 60 || sy < 420 || sy > 1130) continue;
      if (wants.some((w) => w.text === city.name || Math.hypot((w.x - x) * c.s, (w.y - y) * c.s) < 60)) continue;
      return [{ text: city.name, x, y, size: 23, at, colour: '#4a5878', grey: true }];
    }
    return [];
  };
  const labelSets: LabelSet[] = [];
  const addSet = async (camera: Camera, wants: Want[], from: number, to: number, top = 354) => {
    labelSets.push({ camera, from, to, labels: placeLabels([...wants, ...(camera === final ? [] : await landmark(camera, wants, from))], camera, homeW, measure, top) });
  };
  await addSet(main, byKm.filter((i) => !trips[i].tour).map((i) => destination(i, 28, reached(i))), -1, wrap + 0.6 * scale);
  for (let i = 0; i < trips.length; i++) {
    const tour = tours[i];
    if (!tour) continue;
    const r = sceneTrips[i].route, k = sceneTrips[i].knots, groups = new Map<string, Want & { ms: number }>();
    const original = trips[i].stops.find((s) => s.start === trips[i].destination.t)?.name;
    for (const s of trips[i].stops) {
      if (s.end < tour.leave || s.start > tour.back) continue;
      const text = s.name === original ? trips[i].destination.name : s.name, g = groups.get(text);
      if (g) { g.ms += s.end - s.start; continue; }
      const f = progressAtTime(r, s.start), p = pointAt(r, f);
      groups.set(text, { text, x: nearX(mercX(s.lon), p.x), y: mercY(s.lat), size: 44, at: timeOf(k, f), colour: tripColour(i), ms: s.end - s.start });
    }
    const wants: Want[] = [];
    for (const g of [...groups.values()].sort((a, b) => b.ms - a.ms)) {
      if (wants.length < 6 && (g.ms > 3 * 3600e3 || !wants.length)
        && wants.every((w) => Math.hypot(w.x - g.x, w.y - g.y) * tour.close.s > 70)) wants.push(g);
    }
    if (!wants.length) wants.push(destination(i, 44, reached(i)));
    await addSet(tour.close, wants, k[0][0], k[5][0]);
  }
  const finalOrder = [...byKm].sort((a, b) => +trips[b].tour - +trips[a].tour);
  await addSet(final, finalOrder.map((i) => destination(i, 26, wrap + 1.2 * scale)), wrap + 0.8 * scale, 1e6, 475);

  // What the balls bump into.
  const spread = (c: Camera, pts: Vec[]) => bounds(pts.map((p) => toScreen(c, p[0], p[1])));
  const countryBox = land.length ? spread(main, land) : null;
  const useCountry = wholeCountry && !!countryBox && countryBox.y1 <= 1180;
  const bodies: MapBody[] = [{ hull: hull(useCountry ? land : region), pad: useCountry ? 0 : 30, grow: 1, camera: main }];
  tours.forEach((t) => { if (t) bodies.push({ hull: hull(t.area), pad: TOUR_PAD, grow: 1, camera: t.close }); });
  const goals = trips.map((_, i) => { const d = destination(i, 1, 0); return [d.x, d.y] as Vec; });
  bodies.push({ hull: hull([homeW, ...goals]), pad: 0, grow: FINAL_GROW, camera: final });
  for (const b of bodies) if (b.hull.length < 3) b.hull = hull(b.hull.flatMap(([x, y]) => [0, 1, 2, 3].map((q): Vec => [x + (Math.cos(q * 1.57) * 30) / b.camera.s, y + (Math.sin(q * 1.57) * 30) / b.camera.s])));

  const frames = Math.round(settings.seconds * FPS);
  const partial = { main, moves };
  const mapBottom = clamp(Math.max(spread(main, bodies[0].hull).y1 + bodies[0].pad, spread(final, bodies[bodies.length - 1].hull).y1), 900, 1190);

  // Photos drop when the route reaches them.
  const queue = input.photos.map((p) => {
    const i = clamp(p.trip, 0, trips.length - 1), { knots, route } = sceneTrips[i];
    const at = p.trip >= trips.length ? knots[knots.length - 1][0] : p.atHome ? knots[0][0] : timeOf(knots, progressAtTime(route, p.t));
    const head = pointAt(route, p.trip >= trips.length ? 1 : p.atHome ? 0 : progressAtTime(route, p.t));
    const own = !p.atHome && p.lat !== undefined && p.lon !== undefined;
    return { id: p.id, trip: i, t: p.t, at, x: own ? nearX(mercX(p.lon!), head.x) : head.x, y: own ? mercY(p.lat!) : head.y };
  }).sort((a, b) => a.at - b.at || a.t - b.t || (a.id < b.id ? -1 : 1));
  const drops = spaceDrops(queue.map((q) => q.at), 0.28, wrap - 0.6 * scale);
  const spawns: Spawn[] = queue.map((q, i) => {
    let [x, y] = toScreen(cameraAt(partial, drops[i]), q.x, q.y);
    if (x < 40 || x > W - 40 || y < 380 || y > 1250) {
      // Shown elsewhere by now: come from the line being drawn instead.
      const j = clamp(lastAtOrBefore(sceneTrips, drops[i], (s) => s.knots[0][0]), 0, trips.length - 1);
      const h = pointAt(sceneTrips[j].route, progressAt(sceneTrips[j].knots, drops[i]));
      [x, y] = toScreen(cameraAt(partial, drops[i]), h.x, h.y);
      q.x = h.x; q.y = h.y;
    }
    return { frame: Math.ceil(drops[i] * FPS), x: clamp(x, 60, W - 60), y: clamp(y, 380, 1250) };
  });
  const { d, crowded } = ballSize(spawns.length, mapBottom);
  if (crowded) warnings.push('So many photos make small balls. Around 60 or fewer keeps faces easy to see.');
  const balls = simulate(spawns, d, frames, colliderTimeline(partial, bodies, frames));

  return {
    settings, year: input.year, frames, wrap, home: homeW, trips: sceneTrips, main, moves, labelSets, bodies,
    totalKm: trips.reduce((s, t) => s + t.km, 0), balls, crowded, warnings,
    photoSpots: queue.map(({ x, y, trip, id }) => ({ x, y, trip, id })),
  };
}

/** Earliest times no sooner than wanted, `gap` apart, all before `end`. */
export function spaceDrops(want: number[], gap: number, end: number): number[] {
  const n = want.length, g = n > 1 ? Math.min(gap, end / (n - 1)) : gap, out: number[] = [];
  want.forEach((w, i) => out.push(i ? Math.max(w, out[i - 1] + g) : Math.max(0, w)));
  for (let i = n - 1, limit = end; i >= 0; i--, limit -= g) out[i] = Math.max(0, Math.min(out[i], limit));
  return out;
}

/** Map outlines on screen for every frame. A body is solid while the camera
 *  rests on its view, and grows and shrinks around its centre. */
export function colliderTimeline(s: Pick<Scene, 'main' | 'moves'>, bodies: MapBody[], frames: number): (frame: number) => Collider[] {
  const size: number[] = bodies.map((_, i) => (i ? 0 : 1)), table: Collider[][] = [];
  for (let f = 0; f < frames; f++) {
    const c = cameraAt(s, f / FPS), list: Collider[] = [];
    bodies.forEach((b, i) => {
      const [px, py] = toScreen(c, b.camera.x, b.camera.y), [qx, qy] = toScreen(b.camera, b.camera.x, b.camera.y);
      const here = Math.abs(Math.log(c.s / b.camera.s)) < 0.2 && Math.hypot(px - qx, py - qy) < 120;
      size[i] = clamp(size[i] + (here ? 1.2 : -3) / FPS, 0, 1);
      if (!size[i]) return;
      const pts = b.hull.map((p) => toScreen(c, p[0], p[1])), box = bounds(pts), g = b.grow * size[i];
      const mx = (box.x0 + box.x1) / 2, my = (box.y0 + box.y1) / 2;
      list.push({ hull: pts.map(([x, y]): Vec => [mx + (x - mx) * g, my + (y - my) * g]), pad: b.pad * size[i] });
    });
    table.push(list);
  }
  return (f) => table[f];
}
