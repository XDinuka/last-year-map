import { describe, expect, it } from 'vitest';
import { km } from '../src/engine/math';
import { dropJumps } from '../src/engine/trips';
import { asIphone, fakeTimeline, irish, pacific } from './fixtures';
import { getAtlas, setup } from './helpers';

describe('trips', () => {
  it('finds home and every trip', async () => {
    const { home, trips } = await setup(irish);
    expect(km(home, { lat: irish.home[0], lon: irish.home[1] })).toBeLessThan(0.1);
    expect(trips).toHaveLength(irish.trips.length);
    expect(trips.map((t) => t.destination.name)).toEqual(expect.arrayContaining(['Galway', 'Cork', 'Sevilla', 'Belfast', 'Sligo']));
    expect(trips.filter((t) => t.tour)).toHaveLength(3);
    // Belfast is abroad but close enough for the main view.
    const belfast = trips.find((t) => t.destination.name === 'Belfast')!;
    expect([belfast.abroad, belfast.tour]).toEqual([true, false]);
  });
  it('counts only kilometres inside trips', async () => {
    const { trips, data } = await setup(irish);
    expect(trips.reduce((s, t) => s + t.km, 0)).toBeCloseTo(data.moves.reduce((s, m) => s + m.km, 0), 3);
  });
  it('ignores outings that stay near home', async () => {
    const { trips } = await setup({ home: irish.home, trips: [{ on: '2025-02-02', legs: [{ to: [53.35, -6.26], hours: 5 }, { to: irish.home, hours: 0 }] }] });
    expect(trips).toHaveLength(0);
  });
  it('follows a changed home', async () => {
    const { data, atlas } = await setup(irish);
    const { detectTrips } = await import('../src/engine/trips');
    const moved = await detectTrips(data, { lat: 53.2707, lon: -9.0568 }, atlas);
    expect(moved.length).toBeLessThan(irish.trips.length);
  });
  it('makes flights their own pieces, joined end to end', async () => {
    const { trips } = await setup(irish);
    const japan = trips.find((t) => t.country === 'JPN')!;
    expect(japan.destination.name).toBe('Tokyo'); // not Narita airport
    expect(japan.pieces.filter((p) => p.flight)).toHaveLength(4);
    japan.pieces.slice(1).forEach((p, i) => { const q = japan.pieces[i].points; expect(p.points[0]).toEqual(q[q.length - 1]); });
  });
  it('drops GPS jumps but believes a sustained move', () => {
    const t0 = Date.parse('2025-01-01'), min = 60000;
    const p = (m: number, lat: number) => ({ t: t0 + m * min, lat, lon: 0 });
    expect(dropJumps([p(0, 50), p(5, 50.01), p(6, 58), p(10, 50.02)], []).map((q) => q.lat)).toEqual([50, 50.01, 50.02]);
    const moved = [p(0, 50), ...Array.from({ length: 12 }, (_, i) => p(60 + i * 5, 58 + i * 0.01))];
    expect(dropJumps(moved, [])).toHaveLength(13);
  });
  it('names countries and places', async () => {
    const a = await getAtlas();
    expect(a.country({ lat: 48.85, lon: 2.35 })).toBe('FRA');
    expect(a.country({ lat: 21.3, lon: -157.86 })).toBe('USA');
    expect(a.country({ lat: 0, lon: -30 })).toBe('');
    expect(await a.placeName({ lat: 48.85, lon: 2.35 })).toBe('Paris');
    expect((await setup(pacific)).trips.map((t) => t.destination.name)).toEqual(['Rotorua', 'Honolulu', 'Santiago']);
  });
  it.each([['irish', irish], ['pacific', pacific]])('reads the %s year alike from Android and iPhone', async (_, f) => {
    const { parseTimeline } = await import('../src/engine/parse');
    const { detectHome, detectTrips } = await import('../src/engine/trips');
    const a = await setup(f), d = parseTimeline(asIphone(fakeTimeline(f))).get(2025)!;
    expect(d.points).toHaveLength(a.data.points.length);
    expect(dropJumps(d.points, d.moves)).toHaveLength(d.points.length);
    const home = detectHome(d), trips = await detectTrips(d, home, a.atlas);
    expect(km(home, a.home)).toBeLessThan(0.01);
    const view = (t: (typeof trips)[0]) => [t.destination.name, t.tour, Math.round(t.km), t.pieces.map((p) => p.flight)];
    expect(trips.map(view)).toEqual(a.trips.map(view));
  });
  it('never mixes in another year', async () => {
    const f = fakeTimeline(irish);
    const { parseTimeline } = await import('../src/engine/parse');
    expect([...parseTimeline(f).keys()]).toEqual([2025]);
  });
});
