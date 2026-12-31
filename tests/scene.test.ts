import { beforeAll, describe, expect, it } from 'vitest';
import { FPS, H, W, mixCamera, toScreen } from '../src/engine/math';
import { allotTime, cameraAt, colliderTimeline, progressAt, spaceDrops, timeOf } from '../src/engine/scene';
import { FLOOR, ballSize, clearance } from '../src/engine/physics';
import { matchPhotos, parseExifDate, parseExifOffset, parseNameDate } from '../src/engine/photos';
import { irish, pacific } from './fixtures';
import { sceneFor, setup } from './helpers';

const photosFor = async (n: number) => {
  const { trips, data } = await setup(irish);
  const q = Array.from({ length: n }, (_, i) => {
    const t = trips[i % trips.length];
    return { id: `p${i}`, time: { exact: t.start + (t.end - t.start) * (0.2 + 0.6 * ((i * 7) % 10) / 10), source: 'exif' as const } };
  });
  return matchPhotos(q, trips, data, 2025).flatMap((m) => (m.status === 'ok' ? [m] : []));
};

describe('photo times', () => {
  it('reads EXIF and file name dates', () => {
    expect(parseExifDate('2025:06:21 14:03:09')).toBe(Date.UTC(2025, 5, 21, 14, 3, 9));
    expect(parseExifDate('0000:00:00 00:00:00')).toBeUndefined();
    expect(parseNameDate('IMG_20250621_140309.jpg')).toBe(Date.UTC(2025, 5, 21, 14, 3, 9));
    expect(parseNameDate('IMG-1234.jpg')).toBeUndefined();
    expect(parseExifOffset('+05:30')).toBe(330);
  });
  it('matches trips, days at home and other years', async () => {
    const { trips, data } = await setup(irish);
    const m = matchPhotos([
      { id: 'a', time: { wall: Date.UTC(2025, 5, 23, 12), offset: 540, source: 'exif' } },
      { id: 'b', time: { wall: Date.UTC(2025, 1, 10, 12), source: 'name' } },
      { id: 'c', time: { wall: Date.UTC(2024, 5, 23, 12), source: 'name' } },
      { id: 'd', time: { wall: Date.UTC(2025, 11, 25, 12), source: 'name' } },
    ], trips, data, 2025);
    expect(m[0]).toMatchObject({ status: 'ok', atHome: false, trip: 7 });
    expect((m[0] as { lon: number }).lon).toBeGreaterThan(130);
    expect(m[1]).toMatchObject({ trip: 2, atHome: true });
    expect(m[2]).toMatchObject({ status: 'other-year', year: 2024 });
    expect(m[3]).toMatchObject({ trip: trips.length });
  });
});

describe('timing', () => {
  it('fills the time exactly, whatever the mix of trips', () => {
    for (const [home, away] of [[0, 1], [1, 0], [5, 2], [27, 1], [3, 20], [200, 0], [0, 30]]) {
      const trips = [...Array.from({ length: home }, () => ({ km: 200, tour: false })), ...Array.from({ length: away }, (_, i) => ({ km: 3000 + i, tour: true }))];
      const { slots, close } = allotTime(trips, 53.5, 1);
      expect(slots.reduce((a, b) => a + b, 0)).toBeCloseTo(53.5);
      expect(Math.min(...slots)).toBeGreaterThan(0);
      if (home) close.forEach((c, i) => { if (c) expect(slots[i]).toBeLessThanOrEqual(10.001); });
    }
  });
  it('spaces drops and ends them in time', () => {
    const d = spaceDrops([1, 1, 1, 9.9, 9.9], 0.28, 10);
    d.slice(1).forEach((x, i) => expect(x - d[i]).toBeGreaterThanOrEqual(0.2799));
    expect(d[4]).toBeLessThanOrEqual(10);
    const many = spaceDrops(Array(500).fill(9), 0.28, 10);
    expect(many[0]).toBeGreaterThanOrEqual(0);
    expect(many[499]).toBeLessThanOrEqual(10);
  });
  it('keeps the zoom target from swinging', () => {
    const a = { x: 0, y: 0, s: 100 }, b = { x: 1, y: 0, s: 10000 };
    let last = Infinity;
    for (let u = 0; u <= 1.0001; u += 0.05) {
      const x = Math.abs(toScreen(mixCamera(a, b, u), 1, 0)[0] - 540);
      expect(x).toBeLessThanOrEqual(last + 1e-6);
      last = x;
    }
    expect(mixCamera({ x: 0, y: 0, s: 5 }, { x: 1, y: 1, s: 5 }, 0.5)).toEqual({ x: 0.5, y: 0.5, s: 5 });
  });
});

describe('scene', () => {
  let base: Awaited<ReturnType<typeof sceneFor>>;
  beforeAll(async () => { base = await sceneFor(irish, await photosFor(55)); });

  it('has the right length and finishes every route before the wrap-up', () => {
    const { scene } = base;
    expect(scene.frames).toBe(1800);
    for (const t of scene.trips) {
      expect(progressAt(t.knots, scene.wrap)).toBe(1);
      t.knots.slice(1).forEach((k, i) => { expect(k[0]).toBeGreaterThanOrEqual(t.knots[i][0]); expect(k[1]).toBeGreaterThanOrEqual(t.knots[i][1]); });
      expect(progressAt(t.knots, timeOf(t.knots, 0.4))).toBeCloseTo(0.4);
    }
  });
  it('moves the camera smoothly', () => {
    const { scene } = base;
    let p = cameraAt(scene, 0), v = 0;
    for (let f = 1; f < scene.frames; f++) {
      const c = cameraAt(scene, f / FPS), nv = Math.log(c.s / p.s);
      expect(Math.abs(nv - v)).toBeLessThan(0.08);
      p = c; v = nv;
    }
  });
  it('shows the outbound flight, the stay, and the return', () => {
    const { scene, trips } = base, i = trips.findIndex((t) => t.country === 'JPN'), k = scene.trips[i].knots;
    expect(k[1][1]).toBeGreaterThan(0.3);
    expect(k[3][1]).toBeGreaterThan(k[2][1]);
    expect(k[4][1]).toBeLessThan(0.7);
    const labels = scene.labelSets.flatMap((s) => s.labels.filter((l) => l.size === 44).map((l) => l.text));
    expect(labels).toEqual(expect.arrayContaining(['Tokyo', 'Kyoto', 'Madrid', 'Sevilla']));
    expect(labels).not.toContain('Dubai');
  });
  it('never labels the home suburb', async () => {
    const name = await base.atlas.placeName(base.home);
    expect(base.scene.labelSets.flatMap((s) => s.labels.map((l) => l.text))).not.toContain(name);
  });
  it('is reproducible', async () => {
    const again = await sceneFor(irish, await photosFor(55));
    expect(again.scene.balls.data).toEqual(base.scene.balls.data);
    expect(again.scene.trips).toEqual(base.scene.trips);
    expect(again.scene.labelSets).toEqual(base.scene.labelSets);
  });
  it.each([12, 55, 110])('ends with %i photos on screen, clear of the map and each other', async (n) => {
    const { scene } = n === 55 ? base : await sceneFor(irish, await photosFor(n));
    const { data, count, diameter } = scene.balls, r = diameter / 2, f = scene.frames - 1;
    expect(count).toBe(n);
    const at = (i: number) => data.subarray((f * count + i) * 3, (f * count + i) * 3 + 2);
    const maps = colliderTimeline(scene, scene.bodies, scene.frames)(f);
    let overlap = 0, inMap = 0, high = H;
    for (let i = 0; i < count; i++) {
      const [x, y] = at(i);
      expect(x).toBeGreaterThanOrEqual(r - 1); expect(x).toBeLessThanOrEqual(W - r + 1); expect(y).toBeLessThanOrEqual(FLOOR - r + 1);
      high = Math.min(high, y - r);
      for (let j = 0; j < i; j++) { const [a, b] = at(j); overlap = Math.max(overlap, diameter - Math.hypot(a - x, b - y)); }
      for (const m of maps) inMap = Math.max(inMap, clearance([x, y], m, r)?.depth ?? 0);
    }
    expect(high).toBeGreaterThan(480);
    expect(overlap).toBeLessThan(diameter * 0.12);
    expect(inMap).toBeLessThan(20);
  });
  it('crosses the antimeridian the short way', async () => {
    const { scene } = await sceneFor(pacific);
    for (const { route } of scene.trips) for (let i = 1; i < route.x.length; i++) expect(Math.abs(route.x[i] - route.x[i - 1])).toBeLessThan(0.05);
    expect(scene.main.s / 360).toBeGreaterThan(20);
  });
  it('labels a destination on the edge of the main view', async () => {
    const home: [number, number] = [47.05, 8.3];
    const { scene } = await sceneFor({ home, trips: ([[47.5596, 7.5886], [46.2044, 6.1432]] as [number, number][]).map((to, i) => ({ on: `2025-0${i + 2}-01`, legs: [{ to, hours: 9 }, { to: home, hours: 0 }] })) });
    expect(scene.labelSets[0].labels.map((l) => l.text)).toEqual(expect.arrayContaining(['Basel', 'Geneva']));
  });
  it('sizes balls as in the prototype', () => {
    expect(ballSize(55, 1170).d).toBeCloseTo(115, 0);
    expect(ballSize(5, 1170).d).toBe(160);
    expect(ballSize(200, 1170).crowded).toBe(true);
  });
});
