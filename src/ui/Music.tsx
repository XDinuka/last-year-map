import { useEffect, useRef, useState } from 'react';
import { MAX_SECONDS, matchingLength } from '../engine/music';
import { Drop } from './Drop';

export interface Song { name: string; url: string; channels: Float32Array[]; rate: number; duration: number; start: number }
export const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

async function readSong(file: File): Promise<Song> {
  // The context's rate is what the song is converted to.
  const b = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(await file.arrayBuffer());
  if (b.duration < 1) throw new Error('too short');
  return {
    name: file.name, url: URL.createObjectURL(file), rate: b.sampleRate, duration: b.duration, start: 0,
    channels: Array.from({ length: Math.min(2, b.numberOfChannels) }, (_, i) => b.getChannelData(i)),
  };
}

export function MusicStep({ song, seconds, onSong, onSeconds, onNext }: {
  song: Song | null; seconds: number; onSong: (s: Song | null) => void; onSeconds: (s: number) => void; onNext: () => void;
}) {
  const [state, setState] = useState<'' | 'reading' | 'failed'>('');
  const audio = useRef<HTMLAudioElement>(null);
  const match = song && matchingLength(song.duration, song.start), matched = match === seconds;
  const rest = song ? song.duration - song.start : 0;

  useEffect(() => { if (audio.current && song) audio.current.currentTime = song.start; }, [song]);
  const choose = async (file?: File) => {
    if (!file) return;
    setState('reading');
    try {
      const next = await readSong(file);
      if (song) URL.revokeObjectURL(song.url);
      onSong(next); setState('');
    } catch { setState('failed'); }
  };
  const move = (start: number) => {
    if (!song) return;
    onSong({ ...song, start });
    // A video that follows the music keeps following it.
    const next = matchingLength(song.duration, start);
    if (matched && next) onSeconds(next);
  };
  return (
    <section>
      <h2>Add music <small>(optional)</small></h2>
      <p className="hint">Choose a song or clip from this device. Like everything else, it stays here. If you plan to post the video, use music you are allowed to share.</p>
      <Drop accept="audio/*,.mp3,.m4a,.aac,.wav,.ogg,.flac" onFiles={(f) => void choose(f[0])}><strong>{song ? 'Choose different music' : 'Choose music'}</strong><span>or drop it here</span></Drop>
      {state === 'reading' && <p className="busy" role="status">Reading the music…</p>}
      {state === 'failed' && <p className="error" role="alert">This file could not be read as music. Try an MP3, M4A or WAV file.</p>}
      {song && (
        <div className="song">
          <h3>{song.name} <small>{clock(song.duration)}</small></h3>
          <audio ref={audio} src={song.url} controls onLoadedMetadata={(e) => { e.currentTarget.currentTime = song.start; }} />
          <label>Start the music at {clock(song.start)}
            <input type="range" min={0} max={Math.max(0, Math.floor(song.duration - 1))} step={1} value={song.start} onChange={(e) => move(+e.target.value)} />
          </label>
          {match && !matched && (
            <div className="suggest">
              <p>Your music lasts {clock(match)} and the video {clock(seconds)}. Make them the same length?</p>
              <button type="button" onClick={() => onSeconds(match)}>Make the video {clock(match)} long</button>
            </div>
          )}
          {matched && <p className="hint">The video is as long as your music: {clock(seconds)}.</p>}
          {!matched && <p className="hint">{rest >= seconds ? `Without a change, the music fades out when the video ends at ${clock(seconds)}.` : `Without a change, the music repeats until the video ends at ${clock(seconds)}.`}
            {rest > MAX_SECONDS && ` To match the lengths, start the music later: a video can last up to ${clock(MAX_SECONDS)}.`}</p>}
          <button type="button" onClick={() => { URL.revokeObjectURL(song.url); onSong(null); if (matched) onSeconds(60); }}>Remove music</button>
        </div>
      )}
      <button type="button" className="primary" disabled={state === 'reading'} onClick={onNext}>Next: video</button>
    </section>
  );
}
