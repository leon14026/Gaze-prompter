# GazePrompter — Project Plan

> **Status (v0.4):** Phases 1, 2 and 3 are built (gaze tracking, calibration, script panel, zone placement; PDF slides, presenter view, audience window synced over BroadcastChannel, clicker keys, script jumping to each slide's section), plus gaze auto-scroll, hotkeys, saved calibration and settings from Phase 4, and voice following (see PLAN-voice.md). Automatic slide changes by voice are built (v0.2.2, opt-in toggle). Tracking accuracy work from §4.6 steps 1–4 is built (v0.3); step 5, the learned gaze model, is planned. Google Slides speaker notes are imported from a downloaded .pptx together with the PDF (v0.4). Not yet built: one-click import from Google Drive (Google Picker + Drive API with the `drive.file` scope, exporting the deck as PDF and PPTX in the browser; needs a Google Cloud project and OAuth client). The code layout differs slightly from §10: the repo uses `packages/core` and `apps/web` as described there, but `calibrate.ts`, `present.ts` and `app.ts` are flat files under `apps/web/src/`.

A browser-based teleprompter for presentations. A webcam tracks where you're looking on your laptop screen, and your script appears in that spot. Nothing to install: open a link in Chrome or Edge, load your slides and script, calibrate, and present.

> Working name. Rename freely before creating the repo.

---

## 1. Goals and non-goals

**Goals**
- Runs entirely in the browser: no install, no backend, no account.
- Your script stays where you're looking on the laptop (presenter) screen, so you never hunt for your place.
- The audience sees only clean slides on the projector or external display.
- Scrolling follows your reading through gaze, with keyboard and clicker fallback.
- Fully private: camera frames are processed locally and never leave the device.
- Hosted free as a static site on GitHub Pages.

**Non-goals (v1)**
- Floating over PowerPoint, Google Slides or other apps. A browser can't do this; slides are presented inside the app instead. The portable desktop app covers this (see `PLAN-desktop.md`).
- Hiding from Zoom or Teams screen share. The presenter view lives in its own window, so share only the audience window. The desktop app covers this too.
- Mobile and tablet support.
- Firefox and Safari. They lack the Window Management API, so a reduced mode may come later.

---

## 2. How it's used

1. **Open the site** in Chrome or Edge and allow camera access.
2. **Load slides** as a PDF. Export from PowerPoint or Google Slides with File → Save as / Download → PDF.
3. **Load or paste the script** (Markdown; see §7). `## Slide N` headings tie sections to slides.
4. **Calibrate**: follow a moving dot, point your nose at 5 dots, then a 9-dot accuracy check. About 40 seconds, one click.
5. **Click Present**. The app opens a full-screen audience window on the projector and switches the laptop to presenter view.
6. **Present.** Slides advance with a clicker or arrow keys. The script jumps to the matching section and follows your gaze.

---

## 3. Architecture

Static single-page app, no server.

```
┌──────────────── Presenter window (laptop) ────────────────┐
│  Webcam → FaceLandmarker → features → calibration model   │
│        → filter → fixation detector → placement engine    │
│  Presenter view: current slide, next slide, timer         │
│  Floating script panel (moved by placement engine)        │
└──────────────────────────┬────────────────────────────────┘
                           │ BroadcastChannel ("slide:goto", "blackout", ...)
┌──────────────────────────▼────────────────────────────────┐
│  Audience window (projector): full-screen slide only      │
└───────────────────────────────────────────────────────────┘
```

**Tech stack**

| Concern | Choice | Why |
|---|---|---|
| Build | Vite + TypeScript | Fast, simple static output for GitHub Pages |
| Face and iris tracking | `@mediapipe/tasks-vision` FaceLandmarker | Runs in-browser via WASM with GPU delegate; 478 landmarks including iris; head-pose matrix |
| Slides | `pdfjs-dist` | Render PDF pages to canvas |
| Script | `marked` (or a tiny custom parser) | Markdown → HTML |
| Window sync | `BroadcastChannel` | Same-origin windows talk with no server |
| Projector placement | Window Management API (`getScreenDetails`) | Opens audience window full-screen on the second display |
| Storage | `localStorage` / IndexedDB | Calibration, settings, last script and deck |
| Deploy | GitHub Actions → GitHub Pages | Free HTTPS (camera requires a secure context) |

UI framework: start with vanilla TS plus a few small modules. Revisit (Preact or Svelte) only if the settings UI grows.

---

## 4. Gaze pipeline

### 4.1 Capture
- `getUserMedia` at 640×480, about 30 fps. Front camera, no audio.
- Process frames with `requestVideoFrameCallback` and skip a frame if the previous one is still being processed.
- FaceLandmarker in `VIDEO` mode with the GPU delegate, falling back to CPU. Turn on `outputFacialTransformationMatrixes`.

### 4.2 Features (per frame)
- **Iris position in each eye:** iris centre (landmarks 468 and 473) relative to the eye corners and lids, normalised to eye width and height. This gives `(ex, ey)` for both eyes.
- **Head pose:** yaw, pitch and roll from the transformation matrix, plus face distance from inter-ocular distance.
- **Blink and quality flag:** eye aspect ratio. Drop frames during blinks or when the face isn't found.

### 4.3 Calibration
> Superseded in v0.3 by follow-the-dot, nose pointing and a 9-dot check (see §4.6). The original plan is kept below for reference.

- **9-point grid** (3×3, 10% margins). Each dot shows for about 1.2 s; discard the first 400 ms (eye travel) and average the rest.
- **Model:** 2nd-order polynomial ridge regression from features to `(x, y)` screen pixels, fitted separately for x and y. Small, fast, solved in closed form in the browser.
- **Validation:** 4 extra dots. Report mean error in px and as a % of screen width. If the error is above about 12% of width, prompt a redo.
- Save per browser profile in `localStorage`, keyed by screen resolution.
- **Drift correction:**
  - Hotkey `C` for a quick 5-point recalibration.
  - Optional implicit correction: whenever you click a UI element, record (gaze, click position) as an extra calibration sample.

### 4.4 Filtering and fixations
- **One-Euro filter** on the gaze point (tunable `minCutoff` and `beta`) to remove jitter but stay responsive.
- **Fixation detection (I-DT):** a fixation is a window of 100 ms or more where gaze stays within a dispersion threshold (about 60 px, tunable). Placement and scrolling only react to fixations, never to raw samples or saccades.

### 4.5 Expected accuracy
A webcam typically gets about 100–200 px error on a laptop screen, which is worse with glasses, backlight or low light. The design therefore snaps to **zones**, never single pixels.

### 4.6 Improving accuracy (v0.3 and later)

First real-world use (Dec 2026): calibration error around 15% of screen width, and the panel would get **stuck in the wrong place** or **never reach some edges**. It was not twitchy. Each zone is a third of the screen, so 15% is half a zone: near any boundary the app guesses.

Likely causes, found in the v0.2 code:
- Calibration was done with the head still, so head pose and position barely varied. When the head moved later, the model read that as a large eye movement, and everything shifted. That is "stuck in the wrong place".
- Ridge regression shrinks predictions towards the middle of the screen, and the old dots were 10% in from the edges. That is "never reaches the edges".
- After a posture change the whole estimate is offset, and there was no way to fix that short of recalibrating.

**Built in v0.3:**
1. **Drift correction while presenting** (`packages/core/src/gaze/drift.ts`): a small offset added to every estimate.
   - `G`: look at a dot in the panel for a second; the offset is set from where the estimate was.
   - Clicking a word in the panel: you look at what you click (strong correction).
   - Voice following: the word being said is where you are reading (slow correction, about 2% of the error per frame). Only used when the gaze is already within about 12% of the screen width of the word, so talking while looking at the audience or the slides does not drag the estimate onto the panel.
   - Reading in the panel without voice: estimates just outside the text are pulled back in (weak).
2. **Head pose handled properly:** a *Point your nose at 5 dots* calibration step moves the head while you look at known places, so the model learns that head movement is not eye movement. Head features have generous minimum spreads so a small head change is never read as a huge one. Each eye is weighted by how clearly it is seen (a turned-away or half-closed eye counts less), and face size is a feature (leaning in or out). **Head pointing** mode (Settings → *Move the panel with* → *My head*) uses a small model from head pose alone, fitted on the nose-pointing samples; eye-only movement then does not move the panel. Gaze auto-scroll is off in head mode.
3. **Better calibration** (`packages/core/src/gaze/pursuit.ts`, `apps/web/src/calibrate.ts`): a dot glides around the screen to 5% from every edge (about 15 s, hundreds of samples instead of 9 dots × 1 s). The delay between dot and eyes is estimated, catch-up jumps and the start of each leg are dropped, outliers are removed after a first fit and the model is refitted. Cross-validation leaves out one stretch of the path at a time.
4. **Edges reachable:** after fitting, a per-axis monotonic "stretch" maps predictions back onto the targets, undoing the pull towards the middle.
   - Not built on purpose: making it harder to leave a zone (hysteresis) and fewer, bigger zones. Those fight twitchiness, which was not the problem, and hysteresis would make "stuck" worse.
5. **Accuracy screen:** the check uses the middle of each of the 9 areas. It shows per area how often the right area was recognised, the left–right and up–down error separately, and advice for whichever direction is worse.

Simulated result (unit test with a head+eye model, not a real person): after about 4° of head turn, the old calibration's error was 7.3% of screen width and the new one's 1.0%. Real numbers need testing on real faces.

**Learned gaze model (step 5): data collection built in v0.5, training next.** Data comes from our own recordings (the app's `?collect` recorder); public datasets are non-commercial and only for experiments. Details, format and licences: `ml/README.md`.

- Replace or complement the hand-made eye features with a small neural network that reads eye-region crops (and head pose) and outputs a gaze direction; the existing calibration then maps that direction to the screen. Appearance-based models cope better with lighting, glasses and head movement than iris-landmark geometry.
- Candidates to evaluate: L2CS-Net, models trained on ETH-XGaze / GazeCapture / MPIIFaceGaze, or a WebGazer-style ridge regression on eye-patch pixels as a cheap baseline. Check each model's **licence** (several datasets are research-only) before shipping weights.
- Runtime: ONNX Runtime Web or TensorFlow.js with WebGPU/WebGL, eye crops from the MediaPipe landmarks, about 5–10 ms per frame on a laptop GPU budget; fall back to the current model on slow machines.
- Personal fine-tuning: use the calibration samples (and the drift-correction observations) to fine-tune the last layer per user, in the browser.
- Success measure: on real faces, error under 7% of width and the right area recognised over 90% of the time, including after head movement.

---

## 5. Script placement engine

This solves the core problem: reading moves your eyes, so a panel that simply follows them would run away.

**Zones:** the presenter screen is split into a 3×3 grid. The script panel always occupies exactly one zone (default size about ⅓ × ⅓ of the screen, adjustable).

**State machine**

```
         gaze fixation inside panel (+margin)
   ┌───────────────────────────────────────────┐
   ▼                                           │
READING ── fixation outside panel ──► CANDIDATE(zone Z)
   ▲                                     │   │
   │  gaze returns to panel              │   │ same zone Z held ≥ dwell (600 ms)
   └─────────────────────────────────────┘   ▼
                                         RELOCATING → animate panel to Z (200 ms) → READING
```

**Rules**
- While **READING**, eye movement inside the panel (plus a 40 px margin) is ignored for placement. The panel is locked.
- A move needs a **sustained** fixation in a *different* zone for at least the dwell time. Glances don't count.
- **Cooldown:** after a move, no further moves for 1.5 s.
- **Face lost or eyes closed:** freeze. Never move on bad data.
- **Pin mode** (hotkey `P`): lock the panel in its current zone and disable following.
- **Home zone** (optional): the panel returns to a chosen zone when idle for N seconds.

All thresholds live in one `config.ts` and in the settings panel for tuning.

---

## 6. Gaze-driven scrolling

- The panel shows the current slide's script section, with the active line highlighted.
- If the fixation's y-position is in the **bottom 30%** of the panel for at least 400 ms, smoothly scroll so that line moves to the top third.
- If you look away from the panel for more than 2 s, scrolling pauses and the reading position is kept.
- **Manual override:**
  - `↑` / `↓` or mouse wheel: scroll.
  - `Space`: pause or resume auto-scroll.
  - `+` / `-`: font size.
- **Slide changes** (clicker, `→`, `PageDown`): jump the script to that slide's `## Slide N` section.

---

## 7. Script format

Plain Markdown, written anywhere and pasted or loaded as `.md` / `.txt`:

```markdown
## Slide 1
Good morning everyone. Today I'm going to walk you through...

## Slide 2
Here's the problem we found on the line...
[PAUSE] [CLICK]
```

- `## Slide N` headings map sections to PDF pages. Text without a heading goes in a single scrolling block.
- Cue tags `[PAUSE]`, `[CLICK]` and `[SLOW]` render as coloured chips.
- **Later:** import speaker notes straight from a `.pptx` (unzip in the browser with JSZip and read `ppt/notesSlides/*.xml`).

---

## 8. Screens

1. **Setup:** camera preview with a face-found indicator; drop zones for the PDF and script; settings.
2. **Calibration:** full-screen dots, then a validation score with Redo or Continue.
3. **Presenter view (laptop):** large current slide, next-slide thumbnail, timer and clock, slide counter, and the floating gaze-placed script panel. A small gaze-debug dot can be turned on.
4. **Audience window (projector):** a full-screen slide only. Black screen on `B`.

**Opening the audience window:** the Present click calls `getScreenDetails()`, picks the non-primary screen, then `window.open` positioned there and `requestFullscreen()`.
**Fallback** with one screen or permission denied: a popup the user drags to the projector, then presses `F`.

---

## 9. Hotkeys

| Key | Action |
|---|---|
| `→` / `PageDown` / clicker | Next slide |
| `←` / `PageUp` | Previous slide |
| `Space` | Pause or resume auto-scroll |
| `P` | Pin or unpin script panel |
| `C` | Quick recalibrate |
| `B` | Black out audience screen |
| `D` | Toggle gaze-debug dot |
| `+` / `-` | Script font size |
| `Esc` | Exit presenting |

---

## 10. Project structure

One repo (pnpm workspaces) with a shared core, so the web app and the portable desktop app (`PLAN-desktop.md`) use the same gaze and prompter code.

```
gazeprompter/
├─ packages/
│  └─ core/                  # shared by web and desktop, no DOM-specific UI
│     └─ src/
│        ├─ config.ts        # all tunable thresholds
│        ├─ gaze/
│        │  ├─ camera.ts
│        │  ├─ landmarker.ts # MediaPipe setup and per-frame inference
│        │  ├─ features.ts   # iris and head-pose feature vector
│        │  ├─ calibration.ts# data collection and ridge regression fit
│        │  ├─ oneEuro.ts
│        │  └─ fixation.ts   # I-DT detector
│        └─ prompter/
│           ├─ placement.ts  # zone state machine
│           ├─ scroll.ts     # gaze-driven scrolling
│           └─ script.ts     # Markdown parse and slide sections
├─ apps/
│  ├─ web/                   # this plan
│  │  ├─ index.html
│  │  ├─ vite.config.ts      # base path for GitHub Pages
│  │  ├─ public/models/face_landmarker.task  # self-hosted, works offline after first load
│  │  └─ src/
│  │     ├─ main.ts          # routing between screens
│  │     ├─ slides/pdf.ts    # pdf.js rendering
│  │     ├─ slides/sync.ts   # BroadcastChannel messages
│  │     ├─ views/{setup,calibrate,presenter,audience}.ts
│  │     └─ styles.css
│  └─ desktop/               # see PLAN-desktop.md
├─ .github/workflows/
│  ├─ deploy-web.yml
│  └─ release-desktop.yml
└─ README.md
```

---

## 11. Build phases

Each phase ends with something runnable.

**Phase 1: Gaze proof of concept**
- Camera, FaceLandmarker, features, 9-point calibration, on-screen gaze dot.
- *Done when:* validation error is shown, and the dot lands in the right 3×3 zone at least 90% of the time when looking at zone centres.

**Phase 2: Script panel and placement**
- Floating panel, zone state machine, One-Euro filter and fixations, pin mode.
- *Done when:* you can read a full paragraph without the panel moving, and a deliberate look at another zone moves it within about 1 s.

**Phase 3: Slides and two windows**
- PDF loading, presenter view, audience window on the second screen, BroadcastChannel sync, clicker and arrow keys.
- *Done when:* a 10-slide deck runs on an external display with the script jumping to each slide's section.

**Phase 4: Gaze scrolling and polish**
- Auto-scroll, cue chips, timer, blackout, settings panel, saved calibration, quick recalibrate.

**Phase 5: Ship**
- GitHub Actions deploy to Pages, self-hosted model file, README with a GIF, accessibility pass (contrast, font scaling).

**Later**
- `.pptx` speaker-notes import.
- Voice-follow scrolling: the script follows your speech and stops when you stop. Planned in `PLAN-voice.md`.
- Practice mode with timing per slide.
- Reduced mode for Firefox.

---

## 12. Testing

- **Unit:** ridge regression fit, One-Euro filter, I-DT detector, placement state machine (feed scripted gaze sequences and assert state transitions), script parser.
- **Recorded sessions:** a dev-only option saves feature streams to JSON so placement and scroll tuning can be replayed without a camera.
- **Manual matrix:** with and without glasses; bright, dim and backlit rooms; laptop only versus external monitor; Chrome and Edge on Windows and macOS.
- **Rehearsal test:** deliver a real 5-minute talk and count unwanted panel moves and missed scrolls.

---

## 13. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Webcam accuracy too low | Zone snapping, generous panel size, validation score, quick recalibrate, pin mode |
| Panel moves while reading | Lock-while-inside rule, dwell, cooldown, fixation-only triggers |
| Head movement breaks calibration | Head-pose features in the model; implicit click recalibration; `C` hotkey |
| Bad lighting or glasses glare | Setup screen shows face and iris quality; tips shown when quality is low |
| Browser throttles the presenter window when the audience window has focus | Return focus to the presenter window after opening the audience window; keyboard events relayed over BroadcastChannel from either window |
| Window Management permission denied or one screen only | Drag-and-`F` fallback |
| Venue Wi-Fi down | Self-hosted model and assets; service worker caches the app after first visit |
| Locked-down presentation laptop | Static site needs no install; works anywhere Chrome or Edge runs with camera access |

---

## 14. Privacy

- Video frames are processed on-device by MediaPipe WASM and are never uploaded or stored.
- Slides and scripts stay in the browser (IndexedDB); nothing is sent anywhere.
- No analytics in v1.

---

## 15. Open decisions

- Final project name and repo name.
- Default panel size and dwell time, to set after Phase 2 testing.
- Whether to require `## Slide N` headings or also support a single free-scrolling script.
