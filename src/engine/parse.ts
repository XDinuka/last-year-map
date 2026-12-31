import type { LatLon, Move, Point, TimelineData, Visit } from './types';
import { km, lastAtOrBefore } from './math';

export class TimelineError extends Error {
  constructor(readonly code: 'not-json' | 'takeout' | 'unknown' | 'empty', message: string) { super(message); }
}

const num = '(-?\\d+(?:\\.\\d+)?)';
const PAIR = new RegExp(`^\\s*(?:geo:)?${num}\\s*°?\\s*,\\s*${num}\\s*°?\\s*$`);
export function parseLatLng(v: unknown): LatLon | null {
  if (v && typeof v === 'object') v = (v as { latLng?: unknown }).latLng;
  const m = typeof v === 'string' ? PAIR.exec(v) : null;
  if (!m) return null;
  const lat = +m[1], lon = +m[2];
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

/** Minutes east of UTC written at the end of an ISO 8601 string. */
export function isoOffset(iso: string): number | null {
  const m = /([+-])(\d\d):?(\d\d)$/.exec(iso);
  if (m) return (m[1] === '-' ? -1 : 1) * (+m[2] * 60 + +m[3]);
  return /Z$/i.test(iso) ? 0 : null;
}
/* eslint-disable @typescript-eslint/no-explicit-any */
/** Local offset for a segment. Times written in UTC say nothing about local
 *  time, so there it is estimated from the longitude. */
function offsetFor(iso: string, seg: any): number {
  const written = isoOffset(iso);
  if (written) return written;
  const at = parseLatLng(seg.visit?.topCandidate?.placeLocation) ?? parseLatLng(seg.activity?.start) ?? parseLatLng(seg.timelinePath?.[0]?.point);
  return at && !/[+-]00:?00$/.test(iso) ? Math.round(at.lon / 15) * 60 : 0;
}
function pathTime(p: any, start: number, end: number): number {
  if (p?.time !== undefined) return Date.parse(p.time);
  const min = parseFloat(p?.durationMinutesOffsetFromStartTime);
  return Math.min(end, start + min * 60000);
}
export const yearOf = (t: number, offsetMin: number) => new Date(t + offsetMin * 60000).getUTCFullYear();

/**
 * Reads either on-device export, split by local year. Android wraps its
 * segments in `semanticSegments`. The iPhone file is the bare list, with `geo:`
 * strings, numbers written as text, activity types such as "in train", all
 * paths grouped at the end, and path times as whole minutes from the start.
 */
export function parseTimeline(json: any): Map<number, TimelineData> {
  if (!json || typeof json !== 'object') throw new TimelineError('unknown', 'This file is not a Google Maps Timeline export.');
  if (Array.isArray(json.timelineObjects) || Array.isArray(json.locations)) {
    throw new TimelineError('takeout', 'This is an old Google Takeout file. Export Timeline data from the phone instead.');
  }
  const segments = Array.isArray(json) ? json : json.semanticSegments;
  if (!Array.isArray(segments) || (segments.length > 0 && !segments.some((s) => s?.startTime))) throw new TimelineError('unknown', 'This file is not a Google Maps Timeline export.');

  const years = new Map<number, TimelineData>();
  for (const seg of segments) {
    const start = Date.parse(seg?.startTime), end = Date.parse(seg?.endTime);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) continue;
    const offA = seg.startTimeTimezoneUtcOffsetMinutes ?? offsetFor(seg.startTime, seg);
    const offB = seg.endTimeTimezoneUtcOffsetMinutes ?? offsetFor(seg.endTime, seg);
    const year = yearOf(start, offA);
    // Segments that straddle New Year belong to neither year.
    if (year !== yearOf(end, offB)) continue;
    let d = years.get(year);
    if (!d) years.set(year, d = { points: [], visits: [], moves: [], offsets: [] });
    let used = false;

    if (Array.isArray(seg.timelinePath)) {
      for (const p of seg.timelinePath) {
        const at = parseLatLng(p?.point), t = pathTime(p, start, end);
        if (at && Number.isFinite(t) && yearOf(t, offA) === year) { d.points.push({ t, ...at }); used = true; }
      }
    }
    const place = parseLatLng(seg.visit?.topCandidate?.placeLocation);
    if (place) {
      d.visits.push({ start, end, ...place });
      d.points.push({ t: start, ...place }, { t: end, ...place });
      used = true;
    }
    const from = parseLatLng(seg.activity?.start), to = parseLatLng(seg.activity?.end);
    if (from && to) {
      const m = Number(seg.activity.distanceMeters);
      d.moves.push({
        start, end, from, to,
        km: Number.isFinite(m) && m > 0 ? m / 1000 : km(from, to),
        type: String(seg.activity.topCandidate?.type ?? 'UNKNOWN').trim().toUpperCase().replace(/[\s-]+/g, '_'),
      });
      d.points.push({ t: start, ...from }, { t: end, ...to });
      used = true;
    }
    if (used) d.offsets.push({ t: start, min: offA });
  }
  for (const d of years.values()) {
    d.points.sort((a: Point, b: Point) => a.t - b.t);
    d.visits.sort((a: Visit, b: Visit) => a.start - b.start);
    d.moves.sort((a: Move, b: Move) => a.start - b.start);
    d.offsets.sort((a, b) => a.t - b.t);
  }
  for (const [y, d] of years) if (!d.points.length) years.delete(y);
  if (!years.size) throw new TimelineError('empty', 'No places or routes were found in this file.');
  return years;
}

export function offsetAt(d: TimelineData, t: number): number {
  if (!d.offsets.length) return 0;
  return d.offsets[Math.max(0, lastAtOrBefore(d.offsets, t, (o) => o.t))].min;
}
