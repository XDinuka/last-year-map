/** Stereo sound for the whole video, one channel after the other. */
export interface Soundtrack { data: Float32Array; rate: number }

const FADE_IN = 0.05, FADE_OUT = 2;
export const MIN_SECONDS = 15, MAX_SECONDS = 180;

/** Cuts a song to the video: from `start`, repeated if it is too short, with a
 *  fade at the end. */
export function cutMusic(channels: Float32Array[], rate: number, start: number, seconds: number): Soundtrack {
  const n = Math.round(seconds * rate), data = new Float32Array(n * 2), length = channels[0].length;
  const from = Math.min(Math.round(start * rate), length - 1), span = length - from;
  const fadeOut = Math.min(FADE_OUT, seconds / 4) * rate, fadeIn = FADE_IN * rate;
  for (let c = 0; c < 2; c++) {
    const src = channels[Math.min(c, channels.length - 1)];
    for (let i = 0; i < n; i++) data[c * n + i] = src[from + (i % span)] * Math.min(1, i / fadeIn, (n - i) / fadeOut);
  }
  return { data, rate };
}

/** Video length that matches the rest of the song, or null if that would be
 *  too short or too long for a video. */
export function matchingLength(duration: number, start: number): number | null {
  const s = Math.floor((duration - start) * 10) / 10;
  return s >= MIN_SECONDS && s <= MAX_SECONDS ? s : null;
}
