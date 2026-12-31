import { AudioSample, AudioSampleSource, BufferTarget, EncodedPacket, EncodedVideoPacketSource, Mp4OutputFormat, Output } from 'mediabunny';
import { FPS } from './math';
import type { Soundtrack } from './music';

export interface VideoSize { width: number; height: number; bitrate: number; codecs: string[] }
export const SIZES: Record<'1080' | '720', VideoSize> = {
  // High, main, then baseline profile, at the lowest level that allows the size.
  1080: { width: 1080, height: 1920, bitrate: 11_000_000, codecs: ['avc1.640028', 'avc1.4d0028', 'avc1.420028'] },
  720: { width: 720, height: 1280, bitrate: 6_000_000, codecs: ['avc1.64001f', 'avc1.4d001f', 'avc1.42001f'] },
};
export type SizeName = keyof typeof SIZES;

export async function encoderConfig(size: VideoSize): Promise<VideoEncoderConfig | null> {
  if (typeof VideoEncoder === 'undefined') return null;
  for (const codec of size.codecs) {
    const config: VideoEncoderConfig = {
      codec, width: size.width, height: size.height, bitrate: size.bitrate, framerate: FPS, latencyMode: 'quality', avc: { format: 'avc' },
    };
    try { if ((await VideoEncoder.isConfigSupported(config)).supported) return config; } catch { /* try the next profile */ }
  }
  return null;
}

/** Encodes `frames` frames drawn on `canvas` into a fast-start MP4. */
export async function encodeVideo(
  canvas: OffscreenCanvas, size: VideoSize, frames: number,
  draw: (frame: number) => void, onProgress: (done: number) => void, signal: AbortSignal, sound: Soundtrack | null = null,
): Promise<ArrayBuffer> {
  const config = await encoderConfig(size);
  if (!config) throw new Error('This browser cannot make H.264 video at this size.');
  const target = new BufferTarget(), output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target });
  const source = new EncodedVideoPacketSource('avc');
  output.addVideoTrack(source, { frameRate: FPS });
  const audio = sound && new AudioSampleSource({ codec: 'aac', bitrate: 192_000 });
  if (audio) output.addAudioTrack(audio);
  await output.start();
  /** Adds one second of sound, from second `at`. */
  const addSound = async (at: number) => {
    if (!sound || !audio) return;
    const { data, rate } = sound, n = data.length / 2, a = at * rate, b = Math.min(n, a + rate);
    if (a >= b) return;
    const part = new Float32Array((b - a) * 2);
    part.set(data.subarray(a, b)); part.set(data.subarray(n + a, n + b), b - a);
    const sample = new AudioSample({ data: part, format: 'f32-planar', numberOfChannels: 2, sampleRate: rate, timestamp: at });
    try { await audio.add(sample); } finally { sample.close(); }
  };

  let failure: Error | null = null, writes = Promise.resolve();
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      const packet = EncodedPacket.fromEncodedChunk(chunk);
      writes = writes.then(() => source.add(packet, meta)).catch((e) => { failure ??= e; });
    },
    error: (e) => { failure ??= e; },
  });
  const us = (i: number) => Math.round((i * 1e6) / FPS);
  try {
    encoder.configure(config);
    let breath = performance.now();
    for (let i = 0; i < frames; i++) {
      signal.throwIfAborted();
      if (failure) throw failure;
      if (i % FPS === 0) await addSound(i / FPS);
      draw(i);
      const frame = new VideoFrame(canvas, { timestamp: us(i), duration: us(i + 1) - us(i) });
      try { encoder.encode(frame, { keyFrame: i % (FPS * 2) === 0 }); } finally { frame.close(); }
      onProgress(i + 1);
      while (encoder.encodeQueueSize > 4 && !failure) {
        // The timeout covers browsers without the dequeue event.
        await new Promise<void>((r) => { const id = setTimeout(done, 50); function done() { clearTimeout(id); r(); } encoder.addEventListener('dequeue', done, { once: true }); });
      }
      if (performance.now() - breath > 100) { await new Promise((r) => setTimeout(r)); breath = performance.now(); }
    }
    await encoder.flush();
    await writes;
    if (failure) throw failure;
    await output.finalize();
    return target.buffer!;
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  } finally {
    if (encoder.state !== 'closed') encoder.close();
  }
}
