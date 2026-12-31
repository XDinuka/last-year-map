import { useCallback, useEffect, useRef, useState } from 'react';
import type { Soundtrack } from '../engine/music';
import { call } from './engine';
import { clock } from './Music';

export function Player({ frames, fps, sound, paused }: { frames: number; fps: number; sound: Soundtrack | null; paused: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState('');
  const busy = useRef(false), wanted = useRef<number | null>(null);

  // One frame in flight; while the engine is busy only the newest is kept.
  const show = useCallback(async (n: number) => {
    wanted.current = n;
    if (busy.current) return;
    busy.current = true;
    try {
      while (wanted.current !== null) {
        const f: number = wanted.current;
        wanted.current = null;
        const bitmap = await call('frame', [f, 540]);
        canvas.current?.getContext('bitmaprenderer')?.transferFromImageBitmap(bitmap);
      }
    } catch (e) { setError((e as Error).message); setPlaying(false); }
    busy.current = false;
  }, []);

  useEffect(() => { void show(frame); }, [frame, show]);
  useEffect(() => { if (paused) setPlaying(false); }, [paused]);
  useEffect(() => {
    if (!playing) return;
    const from = frame >= frames - 1 ? 0 : frame, start = performance.now();
    let audio: AudioContext | null = null;
    if (sound) {
      const n = sound.data.length / 2, node = (audio = new AudioContext()).createBufferSource();
      node.buffer = audio.createBuffer(2, n, sound.rate);
      for (const c of [0, 1]) node.buffer.copyToChannel(sound.data.subarray(c * n, (c + 1) * n) as Float32Array<ArrayBuffer>, c);
      node.connect(audio.destination);
      node.start(0, from / fps);
    }
    let id = requestAnimationFrame(function tick(now) {
      const f = from + Math.floor(((now - start) / 1000) * fps);
      if (f >= frames - 1) { setFrame(frames - 1); setPlaying(false); return; }
      setFrame(Math.max(0, f));
      id = requestAnimationFrame(tick);
    });
    return () => { cancelAnimationFrame(id); void audio?.close(); };
    // Restarting on every frame would reset the clock.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, sound]);

  return (
    <div className="player">
      <canvas ref={canvas} width={540} height={960} role="img" aria-label="Video preview" onClick={() => !paused && setPlaying(!playing)} />
      <div className="controls">
        <button type="button" disabled={paused} onClick={() => setPlaying(!playing)}>{playing ? 'Pause' : 'Play'}</button>
        <input type="range" aria-label="Position" min={0} max={frames - 1} value={frame} disabled={paused} onChange={(e) => { setPlaying(false); setFrame(+e.target.value); }} />
        <span>{clock(frame / fps)} / {clock(frames / fps)}</span>
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
