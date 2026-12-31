import { readFileSync } from 'node:fs';
import { Atlas } from '../src/engine/mapdata';
import { parseTimeline } from '../src/engine/parse';
import { detectHome, detectTrips } from '../src/engine/trips';
import { buildScene } from '../src/engine/scene';
import type { PhotoPlacement } from '../src/engine/types';
import { type FakeYear, fakeTimeline } from './fixtures';

let atlas: Promise<Atlas> | null = null;
const pack = (n: string) => new Uint8Array(readFileSync(new URL(`../public/data/${n}.pack`, import.meta.url)));
export const getAtlas = () => (atlas ??= Atlas.create(pack('base'), pack('detail')));

export async function setup(f: FakeYear, year = 2025) {
  const a = await getAtlas(), data = parseTimeline(fakeTimeline(f)).get(year)!;
  const home = detectHome(data), trips = await detectTrips(data, home, a);
  return { atlas: a, data, home, trips };
}
export async function sceneFor(f: FakeYear, photos: PhotoPlacement[] = [], seconds = 60) {
  const s = await setup(f);
  const scene = await buildScene({
    ...s, year: 2025, photos, measure: (t, px) => t.length * px * 0.58,
    settings: { title: 'MY 2025 JOURNEY', closing: 'SEE YOU IN 2026', seconds },
  });
  return { ...s, scene };
}
