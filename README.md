# Year in Travel

Turns a Google Maps Timeline export and your own photos into a vertical travel
video (MP4). Everything runs in the browser: no server, no uploads, no analytics.

## Use

```
npm install
npm run dev       # development server
npm test          # data, timing and physics tests, on synthetic journeys
npm run build     # static site in dist/, works in any subfolder
npm run data      # rebuild public/data from Natural Earth and GeoNames
```

Every push to `main` is tested and published to GitHub Pages
(`.github/workflows/pages.yml`; in Settings → Pages the source must be **GitHub
Actions**). `dist/` also works on any other static host. Export needs WebCodecs with H.264: recent
Chrome or Edge, or Safari 16.4 or later.

## How it is built

- `src/engine`: plain TypeScript, no React. `parse` → `trips` → `scene`
  (timing, camera, labels, photo drops) → `render` and `export`. The whole ball
  simulation (`physics`) runs before the first frame, and
  `Renderer.renderFrame(ctx, scene, frame)` depends only on its arguments, so
  the preview and the MP4 are the same pictures.
- `src/engine/worker.ts` runs all of it off the main thread.
- `src/ui`: the React screens.
- `scripts/build-data.mjs` makes the map packs. The page loads the 5.8 MB of
  world map up front rather than by region, because fetching only the region
  you travelled in would tell the host where that is.

## Privacy

- After loading, the app makes no network requests. A content security policy in
  the built page stops it from contacting any other site.
- Nothing is saved between visits.
- Never commit a real Timeline file or personal photos. `.gitignore` blocks the
  usual names. Test journeys in `tests/fixtures.ts` are invented.

## Not done yet

- The iPhone reader follows the documented file layout and is tested on synthetic
  files only. It has not been tried on a real export.

## Credits

AAC encoder for browsers without one: `@mediabunny/aac-encoder` (MPL-2.0, with FFmpeg code
under LGPL).

Map data: [Natural Earth](https://www.naturalearthdata.com/) (public domain).
Places: [GeoNames](https://www.geonames.org/) (CC BY 4.0). Font: Poppins (OFL).
