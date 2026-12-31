import { useEffect, useRef } from 'react';

const FAQ: [string, string][] = [
  ['Where do my Timeline and photos go?', 'Nowhere. Your browser reads them, and any music you add, and makes the video on your own device. There is no account and no upload, and nothing is kept when you close the page.'],
  ['Which phones work?', 'Both Android and iPhone, as long as Timeline is turned on in Google Maps.'],
  ['Which browser do I need?', 'A recent Chrome or Edge, or Safari 16.4 or later. A computer is fastest, and you can move the file there from your phone.'],
  ['What counts as a trip?', 'Any time you go at least 50 km from home and come back. You can change that distance, rename places and leave trips out.'],
  ['Where does the music come from?', 'You bring your own: any song or clip saved on your device. Without one the video is silent, and you can add sound when you post it.'],
  ['Do I have to add photos?', 'No. The video works with routes alone. If you add photos, up to about 60 looks best.'],
];

const PROJECTS: [name: string, url: string, about: string][] = [
  ['KoSalli', 'https://xdinuka.com/apps/KoSalli/', 'An Android app that turns bank SMS alerts into a clear spending history, entirely on your phone.'],
  ['myCounsellor.lk', 'https://mycounsellor.lk/', 'Confidential online counselling in Sri Lanka with verified counsellors, in Sinhala or English.'],
];

export function Landing({ onStart }: { onStart: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) void video.current?.play().catch(() => {});
  }, []);
  return (
    <div className="landing">
      <div className="hero">
        <div>
          <h1>Your year of travel, as a <span className="nobreak">one-minute</span> video</h1>
          <p>Add your Google Maps Timeline and a few photos. You get an animated map of every trip you took, ready to share.</p>
          <button type="button" className="primary" onClick={onStart}>Make my video</button>
          <p className="hint">Free, with no account. Your Timeline and photos stay on this device.</p>
        </div>
        <figure>
          <video ref={video} src="./demo.mp4" poster="./demo.webp" width={432} height={768} muted loop playsInline controls preload="metadata" aria-label="Sample video: a map of Ireland where routes are drawn trip by trip and photos pile up below" />
          <figcaption>Made with this app from an invented year.</figcaption>
        </figure>
      </div>
      <h2>How it works</h2>
      <ol>
        <li><h3>Export your Timeline</h3><p>Android: Settings → Location → Location services → Timeline. iPhone: Google Maps → your profile → Settings → Personal content. Then choose Export Timeline data.</p></li>
        <li><h3>Check your trips</h3><p>The app finds your home and your trips. Rename places or turn off any trip you would rather not show.</p></li>
        <li><h3>Add photos</h3><p>Each one drops onto the map when the route reaches the place where you took it.</p></li>
        <li><h3>Add music</h3><p>Choose your own song or clip. The app can make the video exactly as long as the music.</p></li>
        <li><h3>Download the video</h3><p>Preview it, change the title, then save an upright MP4 for Stories, Reels or a group chat.</p></li>
      </ol>
      <h2>Questions</h2>
      <dl>{FAQ.map(([q, a]) => <div key={q}><dt>{q}</dt><dd>{a}</dd></div>)}</dl>
      <button type="button" className="primary" onClick={onStart}>Make my video</button>
      <h2>More projects</h2>
      <ul className="projects">
        {PROJECTS.map(([name, url, about]) => <li key={url}><a href={url} target="_blank" rel="noopener">{name}</a><p>{about}</p></li>)}
      </ul>
    </div>
  );
}
