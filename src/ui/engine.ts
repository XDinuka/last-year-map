import type { Api } from '../engine/worker';
import latin500 from '@fontsource/poppins/files/poppins-latin-500-normal.woff2?url';
import latin600 from '@fontsource/poppins/files/poppins-latin-600-normal.woff2?url';
import latin700 from '@fontsource/poppins/files/poppins-latin-700-normal.woff2?url';
import ext500 from '@fontsource/poppins/files/poppins-latin-ext-500-normal.woff2?url';
import ext600 from '@fontsource/poppins/files/poppins-latin-ext-600-normal.woff2?url';
import ext700 from '@fontsource/poppins/files/poppins-latin-ext-700-normal.woff2?url';

const LATIN = 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD';
const EXT = 'U+0100-0130,U+0132-0151,U+0154-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF';

const worker = new Worker(new URL('../engine/worker.ts', import.meta.url), { type: 'module' });
const waiting = new Map<number, { ok: (v: unknown) => void; no: (e: Error) => void }>();
let next = 1, onProgress: ((v: number) => void) | null = null;
worker.onmessage = ({ data }) => {
  if ('progress' in data) { onProgress?.(data.progress); return; }
  const w = waiting.get(data.id);
  waiting.delete(data.id);
  if (data.error) w?.no(Object.assign(new Error(data.error.message), data.error)); else w?.ok(data.value);
};
worker.onerror = (e) => { for (const w of waiting.values()) w.no(new Error(e.message || 'The video engine stopped.')); waiting.clear(); };

/** Calls a method of the engine worker. */
export function call<K extends keyof Api>(method: K, args: Parameters<Api[K]>, transfer: Transferable[] = []): Promise<Awaited<ReturnType<Api[K]>>> {
  return new Promise((ok, no) => {
    const id = next++;
    waiting.set(id, { ok: ok as (v: unknown) => void, no });
    worker.postMessage({ id, method, args }, transfer);
  });
}
export const progressTo = (fn: typeof onProgress) => { onProgress = fn; };

const url = (path: string) => new URL(path, document.baseURI).href;
export const ready = call('init', [{
  base: url('data/base.pack'), detail: url('data/detail.pack'),
  fonts: [[latin500, '500', LATIN], [latin600, '600', LATIN], [latin700, '700', LATIN], [ext500, '500', EXT], [ext600, '600', EXT], [ext700, '700', EXT]]
    .map(([u, weight, range]) => ({ url: url(u), weight, range })),
}]);
