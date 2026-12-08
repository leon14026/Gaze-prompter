# GazePrompter

An eye-tracking teleprompter for presentations. Your webcam works out where you are looking on the screen, and your script appears there. While you read it, it stays put.

It runs entirely in the browser (Chrome or Edge): no install, no account, no server. Camera frames are processed on your device and never uploaded.

> **Status: v0.1 early preview.** The gaze logic is unit-tested and the whole UI flow is tested end to end with *simulated* eye data, but the thresholds have not been tuned on real faces yet. Expect to adjust the settings, and please report what you see.

## What works in v0.1

- Webcam face and iris tracking (MediaPipe Face Landmarker, running locally).
- 9-point calibration plus a 4-point accuracy check, with a visual result and a saved calibration.
- A floating script panel that **moves to the part of the screen you look at**, but only after you hold your gaze there (default 0.6 s), and **never while you are reading inside it**.
- Optional auto-scroll when you read near the bottom of the panel.
- Paste or load a script (`.md` / `.txt`), with `## Slide N` sections, bold/italic, bullets and `[PAUSE]` `[CLICK]` `[SLOW]` cue chips.
- Hotkeys, text size, panel size and opacity, pinning.

Not yet built: slides and the second-screen audience window, Google Slides import, voice following, the portable desktop app. See [`docs/`](docs/) for the plans.

## Try it

Open the deployed site (after enabling GitHub Pages, see below): `https://leon14026.github.io/Gaze-prompter/`

or run it locally:

```bash
pnpm install
pnpm dev          # http://localhost:5173
```

The camera needs `https://` or `localhost`.

## Using it

1. **Enable the camera.** Check that the chips say *Face found*, *Light OK*, *Distance OK*.
2. **Add your script.** Paste it or load a file. Start a section with `## Slide 1` (any `##` heading works).
3. **Calibrate.** The page goes full screen. Look at each dot and click it, then do the 4 accuracy checks. You get an accuracy rating and a picture of where it thought you looked.
4. **Start presenting.** The script panel starts at the top centre. Look at another area and keep looking; the panel moves there.

### Keys while presenting

| Key | Action |
|---|---|
| `Space` | Pause or resume auto-scroll |
| `P` | Pin the panel where it is / let it follow your gaze again |
| `←` / `→` | Previous / next script section |
| `↑` / `↓`, `PageUp` / `PageDown`, mouse wheel | Scroll manually |
| `+` / `−` | Text size |
| `D` | Show the gaze dot (handy for checking accuracy) |
| `H` | Show or hide the status line |
| `C` | Recalibrate |
| `Esc` | Exit |

### Script format

```markdown
## Slide 1
Good morning everyone. Today I'll cover three things. [PAUSE]

## Slide 2
**Problem:** materials arrive late.
[CLICK] So we asked: *where does the delay start?*
- idle crews
- rush shipments
```

Single line breaks are kept, so you can write one sentence per line. Cue tags show as small coloured chips.

### Tips for better accuracy

- Light on your face (a window or lamp in front of you), not behind you.
- Camera at about eye level, 50 to 60 cm away, whole face in view.
- Sit where you will actually present, and calibrate there. Recalibrate if you move your seat or switch monitors.
- Keep your head fairly still while calibrating.
- Webcam gaze is coarse (expect roughly 100 to 200 px of error), which is why the panel snaps between 9 zones instead of following your eyes pixel by pixel.

## How it works

1. MediaPipe gives 478 face landmarks, blendshapes and head pose each frame.
2. From these we compute eye features: iris position relative to the eye corners and lids, blendshape gaze, head angles and face position.
3. Calibration fits a ridge regression from those features to screen coordinates. Linear and quadratic variants and several regularisation strengths are compared by leave-one-point-out error and the best is kept.
4. A One-Euro filter smooths the gaze point and an I-DT detector turns it into *fixations* (steady looks). Only fixations drive the panel.
5. A small state machine decides which of the 3×3 cells the panel sits in: locked while you read inside it, moves after a sustained look elsewhere, cooldown after each move, frozen if your face is lost or the panel is pinned.

## Privacy

- The camera is processed locally by MediaPipe WASM. Video is never recorded or sent anywhere.
- Your script, settings and calibration are stored only in your browser's `localStorage`.
- No analytics. The production build includes a Content-Security-Policy that blocks all third-party network requests, including MediaPipe's built-in usage telemetry. See [`docs/THIRD_PARTY.md`](docs/THIRD_PARTY.md).

## Development

```bash
pnpm install
pnpm dev            # dev server (copies the MediaPipe WASM first)
pnpm test           # unit tests for the shared core (vitest)
pnpm typecheck
pnpm build          # production build in apps/web/dist
```

Layout:

```
packages/core/   gaze + prompter logic, no DOM (features, calibration, filters, placement, scroll, script parser)
apps/web/        the browser app (camera, calibration UI, setup screen, presenting view)
docs/            plans: web app, desktop app, voice following
```

End-to-end smoke test (headless Chrome with a fake camera and simulated eye data; needs Python and `pip install playwright`):

```bash
pnpm build
pnpm --filter @gazeprompter/web preview --port 4173 &
python3 apps/web/e2e/smoke.py
```

Tuning knobs (thresholds, filter strengths, dwell and cooldown times) are all in [`packages/core/src/config.ts`](packages/core/src/config.ts).

## Deploying to GitHub Pages

1. In the repo: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
2. Push to `main`. The workflow in `.github/workflows/deploy-web.yml` type-checks, tests, builds and publishes `apps/web/dist`.

The app uses relative URLs, so it works from any sub-path.

## Roadmap

See [`docs/PLAN.md`](docs/PLAN.md) (web), [`docs/PLAN-voice.md`](docs/PLAN-voice.md) (voice following) and [`docs/PLAN-desktop.md`](docs/PLAN-desktop.md) (portable desktop app).

Next up: PDF slides with a second-screen audience window, then Google Slides speaker-notes import, then voice following.
