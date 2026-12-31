import type { LatLon, Move, Piece, Point, Stop, TimelineData, Trip, Visit } from './types';
import type { Atlas } from './mapdata';
import { km } from './math';
import { offsetAt } from './parse';

export const HOME_RADIUS_KM = 1.5;
export const MIN_REACH_KM = 50;
const MAX_KMH = 220;
const MAX_TRAIN_KMH = 400;
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;

/** Milliseconds of an interval that fall between midnight and 06:00 local time. */
function overnight(v: Visit, offsetMin: number): number {
  const a = v.start + offsetMin * MIN, b = v.end + offsetMin * MIN;
  let sum = 0;
  for (let day = Math.floor(a / DAY) * DAY; day < b; day += DAY) sum += Math.max(0, Math.min(b, day + 6 * HOUR) - Math.max(a, day));
  return sum;
}

/** The place with the most overnight visit time in the year. */
export function detectHome(d: TimelineData): LatLon {
  const places: { lat: number; lon: number; ms: number }[] = [];
  for (const v of d.visits) {
    const ms = overnight(v, offsetAt(d, v.start));
    if (!ms) continue;
    const p = places.find((q) => km(q, v) < 0.3);
    if (!p) places.push({ lat: v.lat, lon: v.lon, ms });
    else {
      p.lat += ((v.lat - p.lat) * ms) / (p.ms + ms);
      p.lon += ((v.lon - p.lon) * ms) / (p.ms + ms);
      p.ms += ms;
    }
  }
  const best = places.sort((a, b) => b.ms - a.ms)[0];
  if (best) return { lat: best.lat, lon: best.lon };
  // No overnight visits recorded: the most common spot, to about 1 km.
  const cells = new Map<string, { n: number; p: Point }>();
  for (const p of d.points) {
    const k = `${p.lat.toFixed(2)},${p.lon.toFixed(2)}`, c = cells.get(k);
    if (c) c.n++; else cells.set(k, { n: 1, p });
  }
  const top = [...cells.values()].sort((a, b) => b.n - a.n)[0].p;
  return { lat: top.lat, lon: top.lon };
}

const isFlight = (m: Move) => m.type === 'FLYING';

/** Removes positions that would need an impossible speed. A run of points that
 *  agree with each other is believed, however it got there. */
export function dropJumps(points: Point[], moves: Move[]): Point[] {
  const flights = moves.filter(isFlight), trains = moves.filter((m) => /TRAIN/.test(m.type));
  const within = (list: Move[], a: number, b: number) => list.some((m) => a <= m.end && b >= m.start);
  const possible = (a: Point, b: Point) => {
    const d = km(a, b);
    if (d < 1) return true;
    const limit = within(trains, a.t, b.t) ? MAX_TRAIN_KMH : MAX_KMH;
    // iPhone path times are cut to whole minutes, so allow one minute more.
    return d / ((b.t - a.t + MIN) / HOUR) <= limit || within(flights, a.t, b.t);
  };
  const out: Point[] = [];
  let rejected: Point[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (!last || possible(last, p)) { out.push(p); rejected = []; continue; }
    if (rejected.length && !possible(rejected[rejected.length - 1], p)) rejected = [];
    rejected.push(p);
    if (rejected.length >= 6 && p.t - rejected[0].t > 20 * MIN) { out.push(...rejected); rejected = []; }
  }
  return out;
}

/** Splits a trip into ground and flight pieces. Pieces share end points. */
function toPieces(points: Point[], moves: Move[]): Piece[] {
  const flights = moves.filter((m) => isFlight(m) && km(m.from, m.to) > 30);
  const pieces: Piece[] = [];
  let ground: Point[] = [], i = 0;
  const flush = () => { if (ground.length > 1) pieces.push({ flight: false, points: ground }); ground = []; };
  for (const f of flights) {
    while (i < points.length && points[i].t < f.start) ground.push(points[i++]);
    while (i < points.length && points[i].t <= f.end) i++;
    const from = { t: f.start, ...f.from }, to = { t: f.end, ...f.to };
    ground.push(from);
    flush();
    pieces.push({ flight: true, points: [from, to] });
    ground = [to];
  }
  while (i < points.length) ground.push(points[i++]);
  flush();
  // A sustained impossible hop is a flight that Timeline did not recognise.
  return pieces.flatMap((pc) => (pc.flight ? [pc] : splitHops(pc.points, moves)));
}
function splitHops(points: Point[], moves: Move[]): Piece[] {
  const out: Piece[] = [];
  let run: Point[] = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], d = km(a, b);
    const train = moves.some((m) => /TRAIN/.test(m.type) && a.t <= m.end && b.t >= m.start);
    if (d > 300 && !train && d / Math.max(0.01, (b.t - a.t) / HOUR) > MAX_KMH) {
      if (run.length > 1) out.push({ flight: false, points: run });
      out.push({ flight: true, points: [a, b] });
      run = [b];
    } else run.push(b);
  }
  if (run.length > 1) out.push({ flight: false, points: run });
  return out;
}

export async function detectTrips(d: TimelineData, home: LatLon, atlas: Atlas, minReach = MIN_REACH_KM): Promise<Trip[]> {
  const pts = dropJumps(d.points, d.moves);
  const homeCountry = atlas.country(home);
  const trips: Trip[] = [];
  for (let i = 0; i < pts.length; i++) {
    if (km(pts[i], home) <= HOME_RADIUS_KM) continue;
    let j = i, reach = 0, far = i;
    for (; j < pts.length; j++) {
      const r = km(pts[j], home);
      if (r <= HOME_RADIUS_KM) break;
      if (r > reach) { reach = r; far = j; }
    }
    // Bracket with the home points on either side (absent at the year's ends).
    const run = pts.slice(Math.max(0, i - 1), Math.min(pts.length, j + 1));
    if (reach >= minReach) trips.push(await makeTrip(d, run, pts[far], reach, home, homeCountry, atlas));
    i = j;
  }
  return trips;
}

async function makeTrip(d: TimelineData, run: Point[], far: Point, reach: number, home: LatLon, homeCountry: string, atlas: Atlas): Promise<Trip> {
  const start = run[0].t, end = run[run.length - 1].t;
  const inside = (a: number, b: number) => (a + b) / 2 >= start && (a + b) / 2 <= end;
  const moves = d.moves.filter((m) => inside(m.start, m.end));
  const pieces = toPieces(run, moves);
  let total = moves.reduce((s, m) => s + m.km, 0);
  if (!total) for (const p of pieces) for (let i = 1; i < p.points.length; i++) total += km(p.points[i - 1], p.points[i]);

  const stops: Stop[] = [];
  for (const v of d.visits) {
    if (!inside(v.start, v.end) || v.end - v.start < 20 * MIN || km(v, home) < 20) continue;
    stops.push({ lat: v.lat, lon: v.lon, start: v.start, end: v.end, name: await atlas.placeName(v), country: atlas.country(v) });
  }
  // Waiting at an airport is not a destination, even if it is the farthest stop.
  const flights = moves.filter(isFlight);
  const layover = (s: Stop) => s.end - s.start < 6 * HOUR
    && flights.some((f) => Math.abs(s.start - f.end) < HOUR || Math.abs(f.start - s.end) < HOUR);
  const real = stops.filter((s) => !layover(s));
  const best = (real.length ? real : stops).reduce<Stop | null>((a, b) => (!a || km(b, home) > km(a, home) ? b : a), null);
  const country = best ? best.country : atlas.country(far);
  const abroad = !!country && country !== homeCountry;
  const flies = pieces.some((p) => p.flight);
  return {
    id: String(start), start, end, km: total, reach, pieces, stops,
    destination: best
      ? { lat: best.lat, lon: best.lon, t: best.start, name: best.name }
      : { lat: far.lat, lon: far.lon, t: far.t, name: await atlas.placeName(far) },
    country, abroad,
    // A day trip over a nearby border fits the main view; so does most of a
    // country. Only places that would shrink the home region get a tour.
    tour: (abroad && (flies || reach > 400)) || reach > 1500,
  };
}
