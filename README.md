# Glyphroom

Turn one selfie into a living portrait made of thousands of coloured characters.
Everything runs in the visitor's browser. Photos never leave the device, there are no accounts and no API keys.

## Run locally

```bash
npm install
npm run dev        # http://localhost:5173 (also reachable on your phone via the Network URL)
```

Production build + local check:

```bash
npm run build
npm run preview    # http://localhost:4173
```

## Deploy (one public URL to DM)

Fastest, from this folder:

```bash
npx vercel --prod
```

Accept the defaults (framework: Vite, build command `npm run build`, output `dist`). Vercel prints the public URL.
Alternative: push the folder to GitHub and import it at vercel.com/new, which uses the same defaults.
`vercel.json` already sets long-lived caching for the model and wasm files.

The link always opens the public portrait maker. There is no per-visitor state in the URL.

## How it works

| Step | Where |
| --- | --- |
| EXIF-correct decode + downscale | `src/photo.js` |
| Person segmentation (hair / skin / clothes) + face landmarks, on device (MediaPipe) | `src/vision.js` |
| Auto-framing, per-cell colour + glyph choice, tone mapping, eye geometry | `src/portrait.js` |
| WebGL2 instanced glyph renderer: reveal, scatter, hair sway, breathing | `src/live.js` |
| Gaze + blink (re-renders only the eye cells) | `src/eyes.js` |
| Render loop, pointer / touch input | `src/stage.js` |
| Fullscreen (native, with an edge-to-edge fallback for iPhone) | `src/fullscreen.js` |
| 9:16 video (MP4/H.264 when the browser supports it) + transparent PNG | `src/exporter.js` |

The example portrait is a generated, non-real person. Its mask and landmarks were pre-computed
(`public/example.mask.png`, `public/example.analysis.json`) so it appears instantly without loading the models.
To use a different example, replace `public/example.jpg`, run `npm run dev`, open `/bake.html` once, and reload.

The vision models (`public/models/`) are Google MediaPipe models (Apache 2.0). The wasm runtime is copied from
`node_modules` into `public/mediapipe/wasm` by `npm run assets`, which runs automatically before `dev` and `build`.

## Tuning

- Detail vs. character size: `COLS` in `src/portrait.js` (default 144).
- Brightness / contrast of the portrait: `shadeTile` in `src/portrait.js` (`target`, `levels.gamma`, `levels.sharpen`).
- Reveal timing and zoom: `tStart` / `dur` in the vertex shader in `src/live.js`, and `REVEAL_ZOOM`.
- Reel clip choreography (glance, blinks, touch): `GAZE_KEYS`, `events` in `src/exporter.js`.
