# Third-party components

## MediaPipe Face Landmarker

- **Runtime:** [`@mediapipe/tasks-vision`](https://www.npmjs.com/package/@mediapipe/tasks-vision) (Apache License 2.0). Its WASM files are copied from `node_modules` into the site at dev/build time (`apps/web/scripts/copy-mediapipe.mjs`) so the app serves them itself.
- **Model:** `face_landmarker.task` (float16), published by Google at
  `https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task`.
  A copy is committed at `apps/web/public/models/face_landmarker.task` so the deployed app has no external dependency. See the MediaPipe Face Landmarker model card for the model's terms and intended use.

### Telemetry

At runtime the MediaPipe web library tries to send a small usage-telemetry request to `odml.pa.googleapis.com`. GazePrompter's production build ships a Content-Security-Policy (`connect-src 'self' blob: data:`, see `apps/web/vite.config.ts`) that blocks it, so the app makes no third-party network requests. The end-to-end smoke test (`apps/web/e2e/smoke.py`) asserts this.
