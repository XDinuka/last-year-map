import { useEffect, useRef, useState } from 'react';
import type { LatLon } from '../engine/types';
import { call } from './engine';

/** A pannable map with a fixed pin in the middle. */
export function HomeMap({ home, onMove }: { home: LatLon; onMove: (p: LatLon) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [centre, setCentre] = useState(home);
  const [zoom, setZoom] = useState(700);
  const [drag, setDrag] = useState<{ x: number; y: number; dx: number; dy: number } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => setCentre(home), [home]);
  useEffect(() => {
    const el = canvas.current!;
    let current = true;
    const dpr = Math.min(2, devicePixelRatio || 1), w = Math.round(el.clientWidth * dpr), h = Math.round(el.clientHeight * dpr);
    call('homeMap', [centre, zoom * dpr, w, h, 13 * dpr]).then((bitmap) => {
      if (!current) { bitmap.close(); return; }
      el.width = w; el.height = h;
      el.getContext('bitmaprenderer')!.transferFromImageBitmap(bitmap);
      setDrag(null);
    }).catch((e: Error) => setError(e.message));
    return () => { current = false; };
  }, [centre, zoom]);

  const pan = async (dx: number, dy: number) => setCentre(await call('pan', [centre, zoom, dx, dy]));
  const scale = (f: number) => setZoom((z) => Math.min(12000, Math.max(8, z * f)));
  const moved = Math.abs(centre.lat - home.lat) > 1e-5 || Math.abs(centre.lon - home.lon) > 1e-5;
  return (
    <div className="homemap">
      <div
        className="mapframe" tabIndex={0} role="application" aria-label="Home map. Arrow keys move the map, plus and minus zoom."
        onKeyDown={(e) => {
          const step = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] }[e.key];
          if (step) { e.preventDefault(); void pan(step[0], step[1]); }
          if (e.key === '+' || e.key === '=') scale(2);
          if (e.key === '-') scale(0.5);
        }}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); setDrag({ x: e.clientX, y: e.clientY, dx: 0, dy: 0 }); }}
        onPointerMove={(e) => { if (drag && e.buttons) setDrag({ ...drag, dx: e.clientX - drag.x, dy: e.clientY - drag.y }); }}
        onPointerUp={() => { if (drag && (drag.dx || drag.dy)) void pan(drag.dx, drag.dy); else setDrag(null); }}
        onPointerCancel={() => setDrag(null)}
      >
        <canvas ref={canvas} style={drag ? { transform: `translate(${drag.dx}px, ${drag.dy}px)` } : undefined} />
        <svg className="pin" viewBox="0 0 24 32" aria-hidden="true"><path d="M12 31C5 21 2 17 2 11a10 10 0 0 1 20 0c0 6-3 10-10 20Z" /><circle cx="12" cy="11" r="4" /></svg>
      </div>
      <div className="mapzoom">
        <button type="button" aria-label="Zoom in" onClick={() => scale(2)}>+</button>
        <button type="button" aria-label="Zoom out" onClick={() => scale(0.5)}>−</button>
      </div>
      {moved && <button type="button" className="primary usehome" onClick={() => onMove(centre)}>Set home here</button>}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
