# Third-party components

## MediaPipe Face Landmarker

- **Runtime:** [`@mediapipe/tasks-vision`](https://www.npmjs.com/package/@mediapipe/tasks-vision) (Apache License 2.0). Its WASM files are copied from `node_modules` into the site at dev/build time (`apps/web/scripts/copy-assets.mjs`) so the app serves them itself.
- **Model:** `face_landmarker.task` (float16), published by Google at
  `https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task`.
  A copy is committed at `apps/web/public/models/face_landmarker.task` so the deployed app has no external dependency. See the MediaPipe Face Landmarker model card for the model's terms and intended use.

## pdf.js

- [`pdfjs-dist`](https://www.npmjs.com/package/pdfjs-dist) (Apache License 2.0, Mozilla) renders the slide PDF in the browser. Its worker is bundled with the app, and its fonts, character maps and colour profiles are copied from `node_modules` into `public/pdfjs/` at dev/build time (`apps/web/scripts/copy-assets.mjs`), so nothing is fetched from another site. The PDF never leaves the browser.

## Columbia Gaze Data Set (training data, not shipped)

- **Use:** pretraining the learned gaze model (`ml/`). The images are never included in the app or the repo.
- **Terms:** non-commercial use only. Citation: B.A. Smith, Q. Yin, S.K. Feiner and S.K. Nayar, "Gaze Locking: Passive Eye Contact Detection for Human–Object Interaction", ACM UIST 2013.
- A model trained on it is released under CC BY-NC-SA 4.0 with this credit.

## fflate

- **Use:** unzipping `.pptx` files in the browser to read speaker notes (`apps/web/src/slides/pptx.ts`). Only the XML parts are extracted; nothing in the file is run.
- **Licence:** MIT. Source: https://github.com/101arrowz/fflate

## Speech recognition (browser feature)

Voice following uses the browser's own Web Speech API (`SpeechRecognition`); no speech library or model ships with GazePrompter.

- **On-device mode** (`processLocally`, Chrome and Edge 139+): the browser downloads an English speech model once (about 60 MB) and recognises speech on the computer. Audio stays local. GazePrompter asks the browser to start that download when you turn on *Follow my voice* (`SpeechRecognition.install`); the browser decides whether to allow it without a click or to ask first, and then the setup screen offers a *Download the English speech model* button.
- **Cloud mode** (opt-in in the setup screen): the browser sends microphone audio to its maker's service (Google for Chrome, Microsoft for Edge), under that company's terms and privacy policy. GazePrompter shows a notice before this is used.

GazePrompter itself only measures the microphone's loudness (in an AudioWorklet) to tell when you are talking, and never records audio.

### Telemetry

At runtime the MediaPipe web library tries to send a small usage-telemetry request to `odml.pa.googleapis.com`. GazePrompter's production build ships a Content-Security-Policy (`connect-src 'self' blob: data:`, see `apps/web/vite.config.ts`) that blocks it, so the app makes no third-party network requests. The end-to-end tests (`apps/web/e2e/smoke.py`, `slides_voice.py`) assert this. (In cloud speech mode the browser itself contacts its speech service; that traffic is not made by the page and is outside what this policy can block.)
