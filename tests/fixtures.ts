// Invented journeys only. Never put a real Timeline export here.
import { km, lerp, rng } from '../src/engine/math';

type P = [lat: number, lon: number];
export interface Leg { to: P; hours: number; fly?: boolean; type?: string }
export interface FakeTrip { on: string; legs: Leg[] }
export interface FakeYear { home: P; offset?: number; trips: FakeTrip[] }

const at = ([lat, lon]: P) => ({ lat, lon });
const HOUR = 3600e3;

export function fakeTimeline({ home, offset = 60, trips }: FakeYear) {
  const segs: Record<string, unknown>[] = [], rand = rng(5);
  const sign = offset < 0 ? '-' : '+', o = Math.abs(offset);
  const zone = `${sign}${String(Math.floor(o / 60)).padStart(2, '0')}:${String(o % 60).padStart(2, '0')}`;
  const iso = (t: number) => new Date(t + offset * 60000).toISOString().replace('Z', zone);
  const ll = ([a, b]: P) => `${a.toFixed(7)}°, ${b.toFixed(7)}°`;
  const visit = (p: P, a: number, b: number) => segs.push({ startTime: iso(a), endTime: iso(b), visit: { topCandidate: { placeLocation: { latLng: ll(p) } } } });
  const travel = (a: P, b: P, t: number, leg: Pick<Leg, 'fly' | 'type'>) => {
    const d = km(at(a), at(b)), end = t + (d / (leg.fly ? 750 : 70)) * HOUR + 6 * 60000;
    segs.push({
      startTime: iso(t), endTime: iso(end),
      activity: { start: { latLng: ll(a) }, end: { latLng: ll(b) }, distanceMeters: d * (leg.fly ? 1000 : 1200), topCandidate: { type: leg.fly ? 'FLYING' : leg.type ?? 'IN_PASSENGER_VEHICLE' } },
    });
    if (!leg.fly) {
      // A wandering road with a point every few minutes.
      const n = Math.max(3, Math.round(d / 4)), path = [], bend = (rand() - 0.5) * 0.25, w = rand() * 6;
      for (let i = 1; i < n; i++) {
        const u = i / n, k = Math.sin(Math.PI * u) * bend + Math.sin(u * 9 + w) * 0.02 * Math.sin(Math.PI * u);
        const lon = b[1] - a[1] - Math.round((b[1] - a[1]) / 360) * 360;
        path.push({ point: ll([lerp(a[0], b[0], u) + lon * k * 0.6, a[1] + lon * u - (b[0] - a[0]) * k]), time: iso(lerp(t, end, u)) });
      }
      segs.push({ startTime: iso(t), endTime: iso(end), timelinePath: path });
    }
    return end;
  };
  let t = NaN;
  for (const trip of trips) {
    const go = Date.parse(`${trip.on}T08:00:00Z`) - offset * 60000;
    // At home since the last trip, or for the previous two days.
    visit(home, Number.isNaN(t) ? go - 40 * HOUR : t, go);
    t = go;
    let p = home;
    for (const l of trip.legs) { t = travel(p, l.to, t, l); p = l.to; if (l.hours) { visit(p, t, t + l.hours * HOUR); t += l.hours * HOUR; } }
  }
  visit(home, t, t + 30 * HOUR);
  return { semanticSegments: segs };
}

const DUB: P = [53.4213, -6.2701];
/** Lives in a suburb of Dublin: an island, several drives and three tours. */
export const irish: FakeYear = (() => {
  const home: P = [53.2701, -6.1502];
  const back: Leg = { to: home, hours: 0 };
  const drive = (on: string, ...to: P[]): FakeTrip => ({ on, legs: [...to.map((p) => ({ to: p, hours: 20 })), back] });
  return {
    home,
    trips: [
      drive('2025-01-11', [53.2707, -9.0568]),
      drive('2025-02-01', [51.8985, -8.4756]),
      { on: '2025-02-20', legs: [{ to: DUB, hours: 2 }, { to: [40.4983, -3.5676], hours: 1, fly: true }, { to: [40.4168, -3.7038], hours: 50 }, { to: [39.8628, -4.0273], hours: 6 }, { to: [37.3891, -5.9845], hours: 60 }, { to: [37.418, -5.8931], hours: 2 }, { to: DUB, hours: 1, fly: true }, back] },
      drive('2025-03-22', [54.5973, -5.9301]),
      drive('2025-04-18', [52.0599, -9.5044], [52.1408, -10.2671]),
      drive('2025-05-10', [54.2766, -8.4761]),
      drive('2025-06-01', [52.3369, -6.4633]),
      { on: '2025-06-20', legs: [{ to: DUB, hours: 2 }, { to: [25.2532, 55.3657], hours: 4, fly: true }, { to: [35.772, 140.3929], hours: 1, fly: true }, { to: [35.6762, 139.6503], hours: 80 }, { to: [35.0116, 135.7681], hours: 60, type: 'IN_TRAIN' }, { to: [34.6937, 135.5023], hours: 30 }, { to: [34.432, 135.2304], hours: 2 }, { to: [25.2532, 55.3657], hours: 4, fly: true }, { to: DUB, hours: 1, fly: true }, back] },
      drive('2025-08-02', [54.9966, -7.3086], [55.2408, -6.5116]),
      drive('2025-08-30', [52.6638, -8.6267]),
      { on: '2025-10-04', legs: [{ to: DUB, hours: 2 }, { to: [55.95, -3.3725], hours: 1, fly: true }, { to: [55.9533, -3.1883], hours: 40 }, { to: [57.4778, -4.2247], hours: 40 }, { to: [55.95, -3.3725], hours: 2 }, { to: DUB, hours: 1, fly: true }, back] },
      drive('2025-11-15', [53.7179, -9.5]),
    ],
  };
})();
/** Auckland to Honolulu and Santiago: across the antimeridian. */
export const pacific: FakeYear = {
  home: [-36.8, 174.75], offset: 720,
  trips: [
    { on: '2025-03-01', legs: [{ to: [-38.1368, 176.2497], hours: 30 }, { to: [-36.8, 174.75], hours: 0 }] },
    { on: '2025-05-01', legs: [{ to: [-37.0082, 174.785], hours: 2 }, { to: [21.3187, -157.9225], hours: 1, fly: true }, { to: [21.3069, -157.8583], hours: 70 }, { to: [21.3187, -157.9225], hours: 2 }, { to: [-37.0082, 174.785], hours: 1, fly: true }, { to: [-36.8, 174.75], hours: 0 }] },
    { on: '2025-09-01', legs: [{ to: [-37.0082, 174.785], hours: 2 }, { to: [-33.393, -70.7858], hours: 1, fly: true }, { to: [-33.4489, -70.6693], hours: 90 }, { to: [-33.393, -70.7858], hours: 2 }, { to: [-37.0082, 174.785], hours: 1, fly: true }, { to: [-36.8, 174.75], hours: 0 }] },
  ],
};

/** The same journeys as the iPhone app writes them. */
export function asIphone(android: ReturnType<typeof fakeTimeline>) {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const geo = (s: string) => `geo:${s.split(',').map((v) => parseFloat(v).toFixed(6)).join(',')}`;
  const out = android.semanticSegments.map(({ startTime, endTime, visit, activity, timelinePath }: any) => ({
    endTime, startTime,
    ...(visit && { visit: { hierarchyLevel: '0', probability: '0.90', topCandidate: { probability: '0.80', semanticType: 'Unknown', placeID: 'x', placeLocation: geo(visit.topCandidate.placeLocation.latLng) } } }),
    ...(activity && { activity: {
      start: geo(activity.start.latLng), end: geo(activity.end.latLng), distanceMeters: activity.distanceMeters.toFixed(6),
      topCandidate: { type: activity.topCandidate.type.toLowerCase().replaceAll('_', ' '), probability: '0.90' },
    } }),
    ...(timelinePath && { timelinePath: timelinePath.map((p: any) => ({
      point: geo(p.point), durationMinutesOffsetFromStartTime: String(Math.floor((Date.parse(p.time) - Date.parse(startTime)) / 60000)),
    })) }),
  }));
  return [...out.filter((s) => !s.timelinePath), ...out.filter((s) => s.timelinePath)];
}
