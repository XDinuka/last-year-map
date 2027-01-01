import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { LatLon, Settings } from '../engine/types';
import type { PhotoMatch, PhotoQuery } from '../engine/photos';
import { type Soundtrack, cutMusic } from '../engine/music';
import type { TripInfo } from '../engine/worker';
import { call, progressTo, ready } from './engine';
import { type Photo, forget, readPhoto, sendPicture } from './photos';
import { Landing } from './Landing';
import { Drop } from './Drop';
import { MusicStep, type Song, clock } from './Music';
import { HomeMap } from './HomeMap';
import { Player } from './Player';

interface TripRow extends TripInfo { on: boolean }
interface Support { 1080: boolean; 720: boolean; sound: boolean }
type Step = 'file' | 'trips' | 'photos' | 'music' | 'video';
const STEPS: [Step, string][] = [['file', 'Timeline'], ['trips', 'Trips'], ['photos', 'Photos'], ['music', 'Music'], ['video', 'Video']];
const n0 = (v: number) => Math.round(v).toLocaleString('en-US');
const day = (t: number, offset: number) => new Date(t + offset * 60000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });
const query = ({ id, time, lat, lon }: Photo): PhotoQuery => ({ id, time, lat, lon });

export function App() {
  const [started, setStarted] = useState(false);
  const [step, setStep] = useState<Step>('file');
  const [support, setSupport] = useState<Support | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [years, setYears] = useState<{ year: number; points: number }[]>([]);
  const [year, setYear] = useState(0);
  const [home, setHome] = useState<LatLon | null>(null);
  const [homeName, setHomeName] = useState('');
  const [reach, setReach] = useState(50);
  const [trips, setTrips] = useState<TripRow[]>([]);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [matches, setMatches] = useState<Map<string, PhotoMatch>>(new Map());
  const [unread, setUnread] = useState<string[]>([]);
  const [song, setSong] = useState<Song | null>(null);
  const [settings, setSettings] = useState<Settings>({ title: '', closing: '', seconds: 60 });

  const run = useCallback(async (label: string, job: () => Promise<void>) => {
    setBusy(label); setError('');
    try { await job(); } catch (e) { setError((e as Error).message); }
    setBusy('');
  }, []);
  useEffect(() => { ready.then(setSupport, (e: Error) => setError(`The map data did not load. ${e.message} Reload to try again.`)); }, []);

  const analyse = (y: number, at: LatLon | null, r: number) => run('Finding your trips…', async () => {
    const a = await call('analyse', [y, at, r]);
    setYear(y); setHome(a.home); setHomeName(a.homeName); setReach(r);
    // Keep the user's edits for trips that are still there.
    setTrips((old) => a.trips.map((t) => {
      const was = y === year ? old.find((o) => o.id === t.id) : undefined;
      return { ...t, on: was?.on ?? true, name: was?.name ?? t.name, tour: was?.tour ?? t.tour };
    }));
    if (y !== year) setSettings((s) => ({ ...s, title: `MY ${y} JOURNEY`, closing: `SEE YOU IN ${y + 1}` }));
    setStep('trips');
  });
  const load = (files: File[]) => files[0] && run('Reading your Timeline…', async () => {
    await ready;
    const found = await call('load', [files[0]]);
    setYears(found);
    // The newest year is often barely begun: prefer the last full-looking one.
    const most = Math.max(...found.map((y) => y.points));
    await analyse((found.find((y) => y.points > most * 0.2) ?? found[0]).year, null, 50);
  });

  const edits = useMemo(() => trips.filter((t) => t.on).map(({ id, name, tour }) => ({ id, name: name.trim(), tour })), [trips]);
  useEffect(() => {
    if (step !== 'photos') return;
    let current = true;
    call('match', [edits, photos.map(query)]).then((m) => current && setMatches(new Map(m.map((x) => [x.id, x]))), (e: Error) => setError(e.message));
    return () => { current = false; };
  }, [step, edits, photos]);

  const addPhotos = (files: File[]) => run('Reading photos…', async () => {
    const bad: string[] = [];
    let i = 0;
    for (const f of files) {
      setBusy(`Reading photo ${++i} of ${files.length}…`);
      if (photos.some((p) => p.name === f.name && p.time.exact === f.lastModified)) continue;
      try {
        const p = await readPhoto(f);
        await sendPicture(p);
        setPhotos((l) => [...l, p]);
      } catch { bad.push(f.name); }
    }
    setUnread(bad);
  });
  const on = trips.filter((t) => t.on), total = on.reduce((s, t) => s + t.km, 0);
  const edit = (id: string, change: Partial<TripRow>) => setTrips((l) => l.map((t) => (t.id === id ? { ...t, ...change } : t)));
  const can: Record<Step, boolean> = { file: true, trips: !!home, photos: on.length > 0, music: on.length > 0, video: on.length > 0 };
  const noVideo = support && !support[1080] && !support[720];
  const used = photos.filter((p) => matches.get(p.id)?.status !== 'other-year');

  const footer = <footer>Map data: Natural Earth · Places: <a href="https://www.geonames.org/" rel="noreferrer">GeoNames</a> (<a href="https://creativecommons.org/licenses/by/4.0/" rel="noreferrer">CC BY 4.0</a>)<p>Built by <a href="https://xdinuka.com/" target="_blank" rel="noopener">Dinuka</a> and Claude</p></footer>;
  if (!started) return <div className="app"><Landing onStart={() => { setStarted(true); scrollTo(0, 0); }} />{footer}</div>;
  return (
    <div className="app">
      <header>
        <h1><button type="button" className="brand" title="About this app" disabled={!!busy} onClick={() => setStarted(false)}>Year in Travel</button></h1>
        <p className="private">Your Timeline and photos stay on this device. Nothing is uploaded.</p>
        <nav aria-label="Steps">
          {STEPS.map(([id, name], i) => (
            <button type="button" key={id} aria-current={step === id ? 'step' : undefined} disabled={!can[id] || !!busy} onClick={() => setStep(id)}><span>{i + 1}</span> {name}</button>
          ))}
        </nav>
      </header>
      <main>
        {noVideo && <p className="notice" role="alert">This browser cannot make H.264 video, so you can preview but not export. Use a recent Chrome, Edge or Safari (16.4 or later).</p>}
        {error && <p className="error" role="alert">{error}</p>}
        <p className="busy" role="status" hidden={!busy}>{busy}</p>

        {step === 'file' && (
          <section>
            <h2>Add your Timeline</h2>
            <Drop accept=".json,application/json" onFiles={load}><strong>Choose your Timeline file</strong><span>or drop it here</span></Drop>
            <h3>How to get the file</h3>
            <p className="hint">It is usually called Timeline.json on Android and location-history.json on iPhone.</p>
            <dl>
              <dt>Android</dt><dd>Phone Settings → Location → Location services → Timeline → Export Timeline data</dd>
              <dt>iPhone</dt><dd>Google Maps → your profile → Settings → Personal content → Export Timeline data.</dd>
            </dl>
          </section>
        )}

        {step === 'trips' && home && (
          <section>
            <div className="row">
              <h2>Your trips in</h2>
              <select aria-label="Year" value={year} disabled={!!busy} onChange={(e) => analyse(+e.target.value, null, reach)}>
                {years.map((y) => <option key={y.year}>{y.year}</option>)}
              </select>
            </div>
            <h3>Home{homeName && `: near ${homeName}`}</h3>
            <p className="hint">This is where you spent most nights. If it is wrong, drag the map until the pin is on your home.</p>
            <HomeMap home={home} onMove={(p) => analyse(year, p, reach)} />
            <div className="row spread">
              <h3>{on.length} {on.length === 1 ? 'trip' : 'trips'}, {n0(total)} km</h3>
              <label className="inline">At least
                <select value={reach} disabled={!!busy} onChange={(e) => analyse(year, home, +e.target.value)}>
                  {[20, 50, 100, 200, 400].map((r) => <option key={r} value={r}>{r} km</option>)}
                </select> from home
              </label>
            </div>
            <p className="hint">A trip starts when you go more than 1.5 km from home, ends when you are back, and reaches at least {reach} km away. Google counts trips differently, so its number may not match. Turn off any you do not want. Close-up zooms in on the destination.</p>
            {!trips.length && <p className="notice">No trips this far from home. Check the pin, or choose a shorter distance.</p>}
            <ul className="trips">
              {trips.map((t) => (
                <li key={t.id} className={t.on ? '' : 'off'}>
                  <input type="checkbox" checked={t.on} aria-label={`Include ${t.name}`} onChange={(e) => edit(t.id, { on: e.target.checked })} />
                  <div>
                    <input type="text" value={t.name} maxLength={40} aria-label="Destination name" onChange={(e) => edit(t.id, { name: e.target.value })} />
                    <small>{day(t.start, t.offset)}{day(t.start, t.offset) !== day(t.end, t.offset) && ` – ${day(t.end, t.offset)}`} · {n0(t.km)} km{t.abroad && ` · ${t.country}`}{t.flights > 0 && ` · ${t.flights} ${t.flights === 1 ? 'flight' : 'flights'}`}</small>
                  </div>
                  <label className="inline"><input type="checkbox" checked={t.tour} onChange={(e) => edit(t.id, { tour: e.target.checked })} /> Close-up</label>
                </li>
              ))}
            </ul>
            <button type="button" className="primary" disabled={!on.length || !!busy} onClick={() => setStep('photos')}>Next: photos</button>
          </section>
        )}

        {step === 'photos' && (
          <section>
            <h2>Add photos <small>(optional)</small></h2>
            <p className="hint">Each photo drops onto the map as a ball when the route reaches the place where you took it. Drag inside a circle to move the crop.</p>
            <Drop accept="image/*" multiple onFiles={addPhotos}><strong>Choose photos</strong><span>or drop them here</span></Drop>
            {used.length > 60 && <p className="notice">You have {used.length} photos. Above about 60 the balls get small and faces are hard to see.</p>}
            {unread.length > 0 && <p className="notice">Could not read: {unread.join(', ')}. Convert them to JPEG and add them again.</p>}
            <ul className="photos">
              {photos.map((p) => <PhotoCard key={p.id} photo={p} match={matches.get(p.id)} trips={on} year={year}
                onCrop={(cx, cy) => setPhotos((l) => l.map((x) => (x.id === p.id ? { ...x, cx, cy } : x)))}
                onRemove={() => { forget(p); setPhotos((l) => l.filter((x) => x.id !== p.id)); }} />)}
            </ul>
            <button type="button" className="primary" disabled={!!busy} onClick={() => setStep('music')}>Next: music</button>
          </section>
        )}

        {step === 'music' && <MusicStep song={song} seconds={settings.seconds} onSong={setSong} onSeconds={(seconds) => setSettings((s) => ({ ...s, seconds }))} onNext={() => setStep('video')} />}

        {step === 'video' && <Video {...{ settings, setSettings, edits, photos, song, year, support }} />}
      </main>
      {footer}
    </div>
  );
}

function PhotoCard({ photo: p, match, trips, year, onCrop, onRemove }: {
  photo: Photo; match?: PhotoMatch; trips: TripRow[]; year: number; onCrop: (x: number, y: number) => void; onRemove: () => void;
}) {
  const from = useRef<{ x: number; y: number; cx: number; cy: number } | null>(null);
  const side = Math.min(p.w, p.h), clip = (v: number) => Math.min(1, Math.max(0, v));
  const shift = (dx: number, dy: number, size: number, o: { cx: number; cy: number }) => {
    const k = side / size;
    onCrop(p.w > side ? clip(o.cx - (dx * k) / (p.w - side)) : 0.5, p.h > side ? clip(o.cy - (dy * k) / (p.h - side)) : 0.5);
  };
  const where = !match ? '…' : match.status === 'other-year' ? `Taken in ${match.year}, not used in ${year}`
    : match.trip >= trips.length ? 'After your last trip' : match.atHome ? `Between trips, drops at trip ${match.trip + 1}` : `Trip ${match.trip + 1}: ${trips[match.trip].name}`;
  return (
    <li className={match?.status === 'other-year' ? 'off' : ''}>
      <img
        src={p.url} alt={p.name} draggable={false} tabIndex={0} style={{ objectPosition: `${p.cx * 100}% ${p.cy * 100}%` }}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); from.current = { x: e.clientX, y: e.clientY, cx: p.cx, cy: p.cy }; }}
        onPointerMove={(e) => { const f = from.current; if (f) shift(e.clientX - f.x, e.clientY - f.y, e.currentTarget.clientWidth, f); }}
        onPointerUp={() => { from.current = null; void sendPicture(p); }} onPointerCancel={() => { from.current = null; }}
        onKeyDown={(e) => {
          const d = { ArrowLeft: [6, 0], ArrowRight: [-6, 0], ArrowUp: [0, 6], ArrowDown: [0, -6] }[e.key];
          if (d) { e.preventDefault(); shift(d[0], d[1], e.currentTarget.clientWidth, p); }
        }}
        onBlur={() => void sendPicture(p)}
      />
      <span>{where}</span>
      {p.time.source === 'file' && match?.status === 'ok' && <small>No capture date found, so the file date is used.</small>}
      <button type="button" aria-label={`Remove ${p.name}`} onClick={onRemove}>Remove</button>
    </li>
  );
}

function Video({ settings, setSettings, edits, photos, song, year, support }: {
  settings: Settings; setSettings: (s: Settings) => void; edits: { id: string; name: string; tour: boolean }[]; photos: Photo[]; song: Song | null; year: number;
  support: Support | null;
}) {
  const [built, setBuilt] = useState<{ frames: number; fps: number; warnings: string[]; stamp: number } | null>(null);
  const [error, setError] = useState('');
  const [size, setSize] = useState<'1080' | '720'>('1080');
  const [progress, setProgress] = useState<number | null>(null);
  const [video, setVideo] = useState<{ url: string; file: File } | null>(null);
  const queries = useMemo(() => photos.map(query), [photos]);
  const best = support?.[1080] ? '1080' : '720', chosen = support?.[size] ? size : best;

  const sound = useMemo<Soundtrack | null>(() => song && cutMusic(song.channels, song.rate, song.start, settings.seconds), [song, settings.seconds]);
  const LENGTHS = [30, 45, 60, 90, 120];

  useEffect(() => {
    setVideo(null);
    let current = true;
    // Wait for a pause in typing.
    const id = setTimeout(() => {
      call('build', [settings, edits, queries]).then((b) => { if (current) { setBuilt({ ...b, stamp: Date.now() }); setError(''); } }, (e: Error) => current && setError(e.message));
    }, 350);
    return () => { current = false; clearTimeout(id); };
  }, [settings, edits, queries]);
  useEffect(() => () => { if (video) URL.revokeObjectURL(video.url); }, [video]);
  useEffect(() => () => { void call('cancel', []); }, []);

  const start = async () => {
    setProgress(0); setError(''); setVideo(null);
    progressTo(setProgress);
    // Phones stop work when the screen locks.
    const lock = await navigator.wakeLock?.request('screen').catch(() => null);
    try {
      const data = await call('export', [chosen, support?.sound ? sound : null]);
      const file = new File([data], `my-${year}-journey.mp4`, { type: 'video/mp4' });
      setVideo({ url: URL.createObjectURL(file), file });
    } catch (e) { if ((e as Error).name !== 'AbortError') setError(`Export failed. ${(e as Error).message}${chosen === '1080' && support?.[720] ? ' Try 720 × 1280.' : ''}`); }
    progressTo(null); setProgress(null);
    void lock?.release();
  };
  const exporting = progress !== null;
  const shareable = !!video && !!navigator.canShare?.({ files: [video.file] });
  return (
    <section className="video">
      <div>{built ? <Player key={built.stamp} frames={built.frames} fps={built.fps} sound={sound} paused={exporting} /> : <div className="player"><div className="loading">Preparing your video…</div></div>}</div>
      <div className="panel">
        <h2>Your video</h2>
        <fieldset disabled={exporting}>
          <label>Title<input type="text" maxLength={40} value={settings.title} onChange={(e) => setSettings({ ...settings, title: e.target.value })} /></label>
          <label>Closing line<input type="text" maxLength={40} value={settings.closing} onChange={(e) => setSettings({ ...settings, closing: e.target.value })} /></label>
          <label>Length<select value={settings.seconds} onChange={(e) => setSettings({ ...settings, seconds: +e.target.value })}>{LENGTHS.map((s) => <option key={s} value={s}>{s} seconds</option>)}{!LENGTHS.includes(settings.seconds) && <option value={settings.seconds}>{clock(settings.seconds)}, as long as your music</option>}</select></label>
          <label>Size<select value={chosen} onChange={(e) => setSize(e.target.value as '1080' | '720')}>
            <option value="1080" disabled={!support?.[1080]}>1080 × 1920</option>
            <option value="720" disabled={!support?.[720]}>720 × 1280, for slower phones</option>
          </select></label>
        </fieldset>
        {sound && support && !support.sound && <p className="notice">This browser cannot save sound in the video, so the file will be silent. Use a recent Chrome, Edge or Safari, or add the music when you post it.</p>}
        {built?.warnings.map((w) => <p key={w} className="notice">{w}</p>)}
        {error && <p className="error" role="alert">{error}</p>}
        {exporting ? (
          <div className="progress">
            <progress value={progress} max={1} aria-label="Export progress" />
            <span>{progress < 1 ? `${Math.floor(progress * 100)}%` : 'Finishing…'}</span>
            <button type="button" onClick={() => void call('cancel', [])}>Cancel</button>
            <p className="hint">Keep this page open until it finishes.</p>
          </div>
        ) : !video && <button type="button" className="primary" disabled={!built || !(support?.[1080] || support?.[720])} onClick={start}>Export MP4</button>}
        {video && (
          <div className="done">
            <p>Your video is ready ({(video.file.size / 1048576).toFixed(0)} MB).{!sound && ' It has no sound. Go back to Music to add some, or add it when you post the video.'}</p>
            <a className="primary" href={video.url} download={video.file.name}>Download MP4</a>
            {shareable && <button type="button" onClick={() => void navigator.share({ files: [video.file] }).catch(() => {})}>Share or save to Photos</button>}
          </div>
        )}
      </div>
    </section>
  );
}
