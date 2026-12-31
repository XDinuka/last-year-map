import { describe, expect, it } from 'vitest';
import { TimelineError, isoOffset, offsetAt, parseLatLng, parseTimeline } from '../src/engine/parse';
import { fakeTimeline, irish } from './fixtures';

const visit = (startTime: string, endTime: string) => ({ startTime, endTime, visit: { topCandidate: { placeLocation: { latLng: '6.8°, 79.9°' } } } });
const code = (json: unknown) => { try { parseTimeline(json); } catch (e) { return (e as TimelineError).code; } return 'ok'; };

describe('parseTimeline', () => {
  it('reads coordinates and rejects nonsense', () => {
    expect(parseLatLng('6.8°, 79.9°')).toEqual({ lat: 6.8, lon: 79.9 });
    expect(parseLatLng({ latLng: '-33.5°, -70.25°' })).toEqual({ lat: -33.5, lon: -70.25 });
    for (const v of ['', 'x', '95°, 10°', null, {}, '1,2,3']) expect(parseLatLng(v)).toBeNull();
  });
  it('reads offsets', () => {
    expect(isoOffset('2025-01-01T00:00:00.000+05:30')).toBe(330);
    expect(isoOffset('2025-01-01T00:00:00-03:00')).toBe(-180);
    expect(isoOffset('2025-01-01T00:00:00Z')).toBe(0);
  });
  it('splits by local year and drops segments across New Year', () => {
    const y = parseTimeline({ semanticSegments: [
      visit('2025-01-01T01:00:00+05:30', '2025-01-01T03:00:00+05:30'), // still 2024 in UTC
      visit('2024-12-31T20:00:00+05:30', '2025-01-01T01:00:00+05:30'),
      visit('2024-06-01T01:00:00+05:30', '2024-06-01T03:00:00+05:30'),
    ] });
    expect(y.get(2025)!.visits).toHaveLength(1);
    expect(y.get(2024)!.visits).toHaveLength(1);
    expect(offsetAt(y.get(2025)!, Date.parse('2025-05-01'))).toBe(330);
  });
  it('sorts points and keeps all three sources', () => {
    const d = parseTimeline(fakeTimeline(irish)).get(2025)!;
    expect(d.points.every((p, i) => !i || p.t >= d.points[i - 1].t)).toBe(true);
    expect(d.visits.length).toBeGreaterThan(20);
    expect(d.moves.some((m) => m.type === 'FLYING')).toBe(true);
  });
  it('estimates local time where the file only has UTC', () => {
    const v = (startTime: string, endTime: string) => ({ startTime, endTime, visit: { topCandidate: { placeLocation: 'geo:35.68,139.76' } } });
    const y = parseTimeline([v('2024-12-31T16:00:00Z', '2024-12-31T20:00:00Z')]);
    expect([...y.keys()]).toEqual([2025]);
  });
  it('explains files it cannot read', () => {
    expect(code([{ hello: 1 }])).toBe('unknown');
    expect(code([])).toBe('empty');
    expect(code({ timelineObjects: [] })).toBe('takeout');
    expect(code({ hello: 1 })).toBe('unknown');
    expect(code(null)).toBe('unknown');
    expect(code({ semanticSegments: [{}, { startTime: 'bad', endTime: 'bad' }, null] })).toBe('empty');
  });
});
