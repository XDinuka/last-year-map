import type { PhotoPlacement, TimelineData, Trip } from './types';
import { lastAtOrBefore } from './math';
import { offsetAt, yearOf } from './parse';

/** Capture time as found on the file. `wall` is a local clock time written as
 *  if it were UTC; it needs an offset to become a real moment. */
export interface CaptureTime { wall?: number; offset?: number; exact?: number; source: 'exif' | 'name' | 'file' }

const wallTime = (m: RegExpExecArray | null): number | undefined => {
  if (!m) return undefined;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  if (y < 1990 || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 60) return undefined;
  return Date.UTC(y, mo - 1, d, h, mi, s);
};
export const parseExifDate = (v: unknown) =>
  typeof v === 'string' ? wallTime(/^(\d{4})[:-](\d\d)[:-](\d\d)[ T](\d\d):(\d\d):(\d\d)/.exec(v)) : undefined;
export const parseNameDate = (name: string) => wallTime(/(\d{4})(\d\d)(\d\d)[_-](\d\d)(\d\d)(\d\d)/.exec(name));
export function parseExifOffset(v: unknown): number | undefined {
  const m = typeof v === 'string' ? /^([+-])(\d\d):?(\d\d)/.exec(v) : null;
  return m ? (m[1] === '-' ? -1 : 1) * (+m[2] * 60 + +m[3]) : undefined;
}

export interface PhotoQuery { id: string; time: CaptureTime; lat?: number; lon?: number }
export type PhotoMatch = { id: string; status: 'other-year'; year: number } | ({ status: 'ok' } & PhotoPlacement);

/** Finds each photo's moment and place. `trip` equal to `trips.length` means
 *  after the last trip. */
export function matchPhotos(photos: PhotoQuery[], trips: Trip[], d: TimelineData, year: number): PhotoMatch[] {
  return photos.map(({ id, time, lat, lon }): PhotoMatch => {
    let t = time.exact ?? 0, off = time.offset;
    if (time.wall !== undefined) {
      off ??= offsetAt(d, time.wall - offsetAt(d, time.wall) * 60000);
      t = time.wall - off * 60000;
    }
    const y = yearOf(t, off ?? offsetAt(d, t));
    if (y !== year) return { id, status: 'other-year', year: y };
    let trip = trips.findIndex((x) => t <= x.end);
    if (trip < 0) trip = trips.length;
    const atHome = trip < trips.length && t < trips[trip].start;
    if (atHome || trip === trips.length) return { id, status: 'ok', t, trip, atHome };
    if (lat === undefined || lon === undefined) {
      const stay = d.visits.find((v) => v.start <= t && t <= v.end);
      const pts = trips[trip].pieces.flatMap((p) => p.points);
      const i = lastAtOrBefore(pts, t, (p) => p.t), a = pts[Math.max(0, i)], b = pts[Math.min(pts.length - 1, i + 1)];
      const at = stay ?? (t - a.t <= b.t - t ? a : b);
      lat = at.lat; lon = at.lon;
    }
    return { id, status: 'ok', t, trip, atHome, lat, lon };
  });
}

