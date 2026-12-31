import exifr from 'exifr';
import { type CaptureTime, type PhotoQuery, parseExifDate, parseExifOffset, parseNameDate } from '../engine/photos';
import { call } from './engine';

export interface Photo extends PhotoQuery { name: string; url: string; w: number; h: number; cx: number; cy: number; small: ImageBitmap }

async function describe(file: File): Promise<{ time: CaptureTime; lat?: number; lon?: number }> {
  let tags: Record<string, unknown> | undefined, gps: { latitude: number; longitude: number } | undefined;
  try {
    // Raw strings: EXIF dates are wall-clock times without a zone.
    tags = await exifr.parse(file, { pick: ['DateTimeOriginal', 'OffsetTimeOriginal', 'OffsetTime'], reviveValues: false });
    gps = await exifr.gps(file);
  } catch { /* no readable metadata */ }
  const where = gps && Number.isFinite(gps.latitude) && Number.isFinite(gps.longitude) && (gps.latitude || gps.longitude)
    ? { lat: gps.latitude, lon: gps.longitude } : {};
  const taken = parseExifDate(tags?.DateTimeOriginal);
  if (taken !== undefined) return { time: { wall: taken, offset: parseExifOffset(tags?.OffsetTimeOriginal ?? tags?.OffsetTime), source: 'exif' }, ...where };
  const named = parseNameDate(file.name);
  if (named !== undefined) return { time: { wall: named, source: 'name' }, ...where };
  return { time: { exact: file.lastModified, source: 'file' }, ...where };
}

/** Reads one photo, upright, keeping only a small copy in memory. */
export async function readPhoto(file: File): Promise<Photo> {
  const [info, full] = await Promise.all([describe(file), createImageBitmap(file)]);
  const k = Math.min(1, 320 / Math.min(full.width, full.height));
  const w = Math.max(1, Math.round(full.width * k)), h = Math.max(1, Math.round(full.height * k));
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const g = canvas.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(full, 0, 0, w, h);
  full.close();
  const [small, blob] = await Promise.all([createImageBitmap(canvas), new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.85))]);
  if (!blob) throw new Error('Could not read this photo.');
  return { id: crypto.randomUUID(), name: file.name, url: URL.createObjectURL(blob), w, h, cx: 0.5, cy: 0.5, small, ...info };
}

/** Sends the square crop to the engine. `cx`, `cy` place the crop from one
 *  edge (0) to the other (1), the same as CSS object-position. */
export async function sendPicture(p: Photo) {
  const side = Math.min(p.w, p.h);
  const crop = await createImageBitmap(p.small, Math.round((p.w - side) * p.cx), Math.round((p.h - side) * p.cy), side, side, { resizeWidth: 240, resizeHeight: 240, resizeQuality: 'high' });
  await call('picture', [p.id, crop], [crop]);
}
export function forget(p: Photo) {
  URL.revokeObjectURL(p.url);
  p.small.close();
  void call('picture', [p.id, null]);
}
