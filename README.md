# GazePrompter

An eye-tracking teleprompter for presentations. Your webcam works out where you are looking on the screen, and your script appears there. While you read it, it stays put.

It runs entirely in the browser (Chrome or Edge): no install, no account, no server. Camera frames are processed on your device and never uploaded.

> **Status: v0.4 early preview.** The gaze logic, slides and voice following are unit-tested, and the whole UI flow is tested end to end with *simulated* eye data and a *simulated* speech recogniser. Nothing has been tuned on a real face or with a real microphone yet. Expect to adjust the settings, and please report what you see.

## What works

- Webcam face and iris tracking (MediaPipe Face Landmarker, running locally).
- **Calibration (v0.3):** follow a moving dot (out to the screen edges), point your nose at 5 dots (so head movement is learned, not mistaken for looking elsewhere), then a 9-dot accuracy check. The result shows how often each of the 9 areas was recognised and splits the error into left–right and up–down. One click, about 40 seconds.
- **Staying accurate while you present (v0.3):** press `G` and look at the dot to re-centre in a second; clicking a word and reading aloud (with voice following) also correct drift in the background. Optional head pointing: Settings → *Move the panel with* → *My head*.
- A floating script panel that **moves to the part of the screen you look at**, but only after you look away from it for a moment (default **0.2 s**, adjustable from 0.1 s to 1.5 s with the *Look-away time* slider or the `[` / `]` keys while presenting), and **never while you are reading inside it**. A second slider sets the pause after each move.
- Optional auto-scroll when you read near the bottom of the panel.
- Paste or load a script (`.md` / `.txt`), with `## Slide N` sections, bold/italic, bullets and `[PAUSE]` `[CLICK]` `[SLOW]` cue chips.
- Hotkeys, text size, panel size and opacity, pinning.
- **Slides (v0.2):** load a PDF (in Google Slides: File → Download → PDF). You see the current and next slide, a timer and the clock; the audience sees only the current slide in a second window. Arrow keys or a clicker change slides, `B` blanks the audience screen, and the script jumps to each slide's `## Slide N` section. **Google Slides (v0.4):** download the deck twice, *File → Download → PDF Document* and *File → Download → Microsoft PowerPoint (.pptx)*, then pick both files together under *Load slides…*. The PDF gives the slide pictures; the speaker notes become your script, one `## Slide N: Title` part per slide (bold, bullets and `[PAUSE]`-style cues in your notes are kept), so the script and the slides are linked straight away. *Undo* puts your previous script back. Skipped slides are numbered only if the PDF has a page for them, and a notes file that does not match the PDF is flagged. *Use example slides* loads a 4-slide sample deck that matches the sample script, so you can try everything without your own PDF.
- **Voice following (v0.2, English):** the script follows what you say, highlights the word you are on, **scrolls only as far as you have spoken and stops when you stop**, and finds its place again if you skip ahead, ad-lib or repeat a phrase. Mishearings, numbers ("2026"), contractions and filler words are handled. The English speech model (about 60 MB, one time) is **downloaded automatically** when you tick *Follow my voice*; if your browser wants you to start it, a *Download the English speech model* button appears.
- **Automatic slide changes (v0.2.2):** tick *Also change the slides as I speak* (Voice card) and the slide changes when you start the next slide's part of the script. It needs slides, voice following and `## Slide N` headings; it never changes on one doubtful word, going back needs more evidence than going forward, and a slide key you press yourself wins for 3 seconds. Press `A` while presenting to switch it on or off.

Not yet built: one-click import straight from Google Drive (needs a Google sign-in), an offline speech model for browsers without on-device speech, and the portable desktop app. See [`docs/`](docs/) for the plans.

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
3. **Slides (optional).** Load a PDF, then press *Open audience window*. It opens on your other screen if the browser allows, otherwise drag it to the projector; click it and press `F` for full screen.
4. **Voice (optional).** Tick *Follow my voice*, then *Test my voice* to check the microphone and what the browser hears.
5. **Calibrate.** The page goes full screen. Look at each dot and click it, then do the 4 accuracy checks. You get an accuracy rating and a picture of where it thought you looked.
6. **Start presenting.** The script panel starts at the top centre. Look at another area and keep looking; the panel moves there.

### Keys while presenting

| Key | Action |
|---|---|
| `Space` | Pause or resume gaze auto-scroll |
| `P` | Pin the panel where it is / let it follow your gaze again |
| `→` / `PageDown`, `←` / `PageUp` | Next / previous slide (with slides loaded; the audience window passes clicker keys on too) |
| `←` / `→` | Previous / next script section (without slides) |
| `B` or `.` | Blank or restore the audience screen |
| `Home` / `End` | First / last slide |
| `V` | Voice following on or off (off releases the microphone) |
| `A` | Slides change by voice on or off |
| `R` | Re-anchor voice to the line you are looking at (or the reading line) |
| `↑` / `↓`, mouse wheel | Scroll manually |
| `[` / `]` | Panel moves sooner / later (look-away time, 0.05 s steps) |
| `+` / `−` | Text size |
| `D` | Show the gaze dot (handy for checking accuracy) |
| `H` | Show or hide the status line |
| `G` | Re-centre gaze: look at the dot in the panel (or point your nose at it in head mode) |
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
- During *Follow the dot*, keep your head fairly still; during *Point your nose*, turn your head properly.
- If the panel drifts to the wrong place after you shift in your seat, press `G` and look at the dot instead of recalibrating.
- If eye tracking stays unreliable (glasses glare, dim room), try head pointing: Settings → *Move the panel with* → *My head*.
- For voice: use a headset or a mic close to your mouth, and avoid speakers playing loudly nearby. If it loses your place the badge turns amber; press `R` or click a word in the panel.
- Webcam gaze is coarse (expect roughly 100 to 200 px of error), which is why the panel snaps between 9 zones instead of following your eyes pixel by pixel.

## How it works

1. MediaPipe gives 478 face landmarks, blendshapes and head pose each frame.
2. From these we compute eye features: iris position relative to the eye corners and lids (each eye weighted by how clearly it is seen), blendshape gaze, head angles, face position and face size.
3. Calibration fits a ridge regression from those features to screen coordinates, using the moving-dot samples (with the dot-to-eye delay estimated and catch-up jumps removed) and the nose-pointing samples. Linear and quadratic variants and several regularisation strengths are compared by leave-one-group-out error, outliers are dropped and the model refitted, and a per-axis stretch undoes the regression's pull towards the middle of the screen so the edge areas stay reachable. A separate small model maps head pose alone to the screen for head pointing.
4. While presenting, a small offset corrects drift: from `G` (re-centre), from words you click, and slowly from the word you are saying, but only when your gaze is already near it.
5. A One-Euro filter smooths the gaze point and an I-DT detector turns it into *fixations* (steady looks). Only fixations drive the panel.
6. A small state machine decides which of the 3×3 cells the panel sits in: locked while you read inside it, moves after a sustained look elsewhere, cooldown after each move, frozen if your face is lost or the panel is pinned.

## Voice following

1. The browser's speech recognition turns your voice into words (English). It reports partial results as you talk.
2. The script is turned into a list of words with numbers, contractions and abbreviations spelled out, so "2026" matches "twenty twenty six".
3. A local aligner matches the last few words you said against the script near your current place, tolerating sound-alike mishearings, skipped and ad-libbed words. A long jump needs stronger evidence than a step forward, and repeated phrases are not guessed.
4. A microphone-level detector knows when you have stopped talking, so stray guesses from background noise are ignored.
5. The panel scrolls so the word you are on sits at the reading line (a third of the way down by default). Gaze auto-scroll steps aside while voice is active.

**Speech recognition is a browser feature.** *On-device* mode (Chrome or Edge 139 and later, one-time download of the English model, started for you automatically) keeps your audio on your computer. *Cloud* mode sends audio to your browser maker (Google for Chrome, Microsoft for Edge) and is off unless you choose it. Without either, voice following is unavailable but everything else works.

## Privacy

- The camera is processed locally by MediaPipe WASM. Video is never recorded or sent anywhere.
- The microphone is only used while voice following is on. Only its loudness is measured by this app; the words come from the browser's speech recognition (see above).
- Your script, settings and calibration are stored in your browser's `localStorage`. Your slides PDF is stored in the browser's IndexedDB so the audience window can open it; *Remove slides* deletes it. Nothing is uploaded.
- No analytics. The production build includes a Content-Security-Policy that blocks all third-party network requests, including MediaPipe's built-in usage telemetry. See [`docs/THIRD_PARTY.md`](docs/THIRD_PARTY.md).

## Development

```bash
pnpm install
pnpm dev            # dev server (copies the MediaPipe and pdf.js assets first)
pnpm test           # unit tests for the shared core (vitest)
pnpm typecheck
pnpm build          # production build in apps/web/dist
```

Layout:

```
packages/core/   gaze + prompter + voice logic, no DOM (features, calibration, filters, placement, scroll, script parser,
                 speech-to-script aligner, voice-activity detector)
apps/web/        the browser app (camera, calibration UI, setup screen, presenting view,
                 slides/ PDF + audience window, voice/ microphone + speech recognition)
docs/            plans: web app, desktop app, voice following
```

End-to-end tests (headless Chrome with a fake camera and simulated eye data; need Python and `pip install playwright reportlab`):

```bash
pnpm build
pnpm --filter @gazeprompter/web preview --port 4173 &
GP_URL='http://localhost:4173/?debug' python3 apps/web/e2e/smoke.py   # gaze, calibration, presenting
python3 apps/web/e2e/slides_voice.py                                  # PDF, audience window, voice (fake recogniser)
python3 apps/web/e2e/auto_slides.py                                   # slide changes by voice, drift from voice
python3 apps/web/e2e/speech_model.py                                  # speech model download (stubbed recogniser)
python3 apps/web/e2e/notes_import.py                                  # speaker notes from .pptx + PDF (needs python-pptx)
```

The tests drive a simulated person (`apps/web/e2e/gp_sim.py`): gaze = head direction + eye direction, so head turns, drift and head pointing can be tested. They do not test real faces.

`?debug&fakevoice` swaps the real speech recogniser and microphone for ones a test drives by hand (`window.__gp.fake`).

Tuning knobs (thresholds, filter strengths, dwell and cooldown times) are all in [`packages/core/src/config.ts`](packages/core/src/config.ts).

## Deploying to GitHub Pages

1. In the repo: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
2. Push to `main`. The workflow in `.github/workflows/deploy-web.yml` type-checks, tests, builds and publishes `apps/web/dist`.

The app uses relative URLs, so it works from any sub-path.

## Roadmap

See [`docs/PLAN.md`](docs/PLAN.md) (web), [`docs/PLAN-voice.md`](docs/PLAN-voice.md) (voice following) and [`docs/PLAN-desktop.md`](docs/PLAN-desktop.md) (portable desktop app).

Next up: try v0.3 tracking on real faces and tune it, then a learned gaze model (see PLAN.md §4.6), one-click Google Drive import and an offline speech model fallback.

## Licence

GazePrompter's own code is under the [MIT licence](LICENSE): use it, change it and share it, and keep the copyright notice. The libraries, fonts and face model it uses keep their own licences. See [`docs/THIRD_PARTY.md`](docs/THIRD_PARTY.md).
