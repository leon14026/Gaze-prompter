# GazePrompter Desktop — Portable .exe Plan

The desktop version of GazePrompter: a single `.exe` you double-click from Downloads or a USB stick. There's no installer and no admin rights. Your script floats **over any app** (PowerPoint, Google Slides in Chrome, a PDF, Teams) at the spot you're looking, and it stays **invisible to screen share**.

It reuses `packages/core` from the web app (gaze tracking, calibration, placement engine, scrolling, script parser). Only the window and OS layer is new. Read `PLAN.md` first for how the gaze pipeline and placement engine work.

---

## 1. Goals and non-goals

**Goals**
- One portable Windows `.exe`: no installer, no admin rights, no registry entries.
- A transparent, always-on-top, click-through script overlay on the presenter's (laptop) screen, above full-screen PowerPoint and browser slideshows.
- Excluded from screen capture, so Zoom, Teams and Meet viewers never see the script.
- The clicker advances both the slides *and* the script section, without stealing keypresses from PowerPoint.
- Fully offline: model and assets bundled.

**Non-goals (v1)**
- macOS and Linux builds. These are possible later with the same code; see §11.
- Rendering slides itself. The desktop app shows only the script, and your existing slide software presents.
- Auto-update.

---

## 2. How it's used

1. Double-click `GazePrompter.exe`. A small control window opens, and a tray icon appears.
2. Load a script (`.md` / `.txt`), or **pull speaker notes from the open PowerPoint** (Phase 4).
3. Calibrate on the laptop screen (follow the dot, point your nose, then the 9-dot check, as in the web app).
4. Start your slideshow as usual in PowerPoint or Google Slides.
5. Press `Ctrl+Alt+G` to start prompting. The script panel appears where you look, on top of everything.
6. The clicker advances slides normally, and the script jumps to the matching section.
7. Press `Ctrl+Alt+G` again or use the tray menu to hide it. Closing the app leaves nothing behind.

---

## 3. Framework choice

| | **Electron** (recommended for v1) | Tauri v2 |
|---|---|---|
| Language | All TypeScript; reuses web code directly | TS frontend plus Rust for OS features |
| Size | About 90–120 MB | About 8–15 MB |
| Portable build | Built-in `portable` target in electron-builder | The plain release `.exe` runs without install, with frontend embedded |
| Rendering engine | Bundled Chromium, identical to the web app | System WebView2 (Chromium; preinstalled on Win 11 and updated Win 10) |
| MediaPipe and camera | Same behaviour as Chrome | Works, but needs permission-handler setup |
| Overlay APIs | `transparent`, `alwaysOnTop('screen-saver')`, `setIgnoreMouseEvents`, `setContentProtection` | Equivalents exist (`set_ignore_cursor_events`, `set_content_protected`, ...) |
| Startup | Portable build self-extracts to temp, so about 3–8 s | Instant |

**Decision:** use Electron for v1. It's the fastest path, has zero new languages, and behaves identically to the web app. Revisit Tauri if file size or startup time becomes a real complaint. Since the core is shared and the OS layer is small (§4), a port is contained.

---

## 4. Architecture

```
┌─────────────────────────── Electron main process ───────────────────────────┐
│  Tray icon + global hotkeys (globalShortcut)                                 │
│  Keyboard listener (uiohook-napi) → watches clicker keys without consuming   │
│  PowerPoint bridge (Phase 4): current slide index + speaker notes            │
│  Window manager: control window, overlay window, calibration window          │
└──────────────┬───────────────────────────────┬──────────────────────────────┘
               │ IPC (contextBridge, preload)   │
┌──────────────▼──────────────┐   ┌────────────▼───────────────────────────────┐
│ Control window (normal)      │   │ Overlay window (laptop screen, full size)  │
│ script load, settings,       │   │ transparent · always-on-top · click-through│
│ start/stop, calibration      │   │ content-protected · no taskbar entry       │
│ status, camera preview       │   │ runs camera + core gaze pipeline           │
└──────────────────────────────┘   │ draws the script panel in its zone         │
                                   └────────────────────────────────────────────┘
```

**Key decisions**
- **The overlay is one transparent window covering the whole laptop screen**, not a small window that moves. The script panel is a `<div>` positioned by `placement.ts`, which avoids slow OS window moves and reuses the web code unchanged.
- **The gaze pipeline runs in the overlay renderer** with `backgroundThrottling: false`, so it never slows down when PowerPoint has focus.
- **Click-through:** `setIgnoreMouseEvents(true, { forward: true })`. Mouse clicks always reach PowerPoint underneath. The panel is controlled only by hotkeys.
- **Stacking:** `setAlwaysOnTop(true, 'screen-saver')` keeps it above full-screen slideshows. Re-assert it whenever a slideshow starts (see risks).
- **Screen-capture exclusion:** `setContentProtection(true)`. On Windows 10 2004+ this uses `WDA_EXCLUDEFROMCAPTURE`, so the overlay is simply absent from captures and screenshots.
- **Focus:** the overlay is created with `focusable: false` and `skipTaskbar: true`, so it never takes keyboard focus away from the slideshow.
- **Security:** `contextIsolation: true`, `nodeIntegration: false`, and a minimal preload API. No remote content is loaded.

---

## 5. Which screen?

- On start, list displays with `screen.getAllDisplays()`.
- **Default:** the display containing the built-in webcam, usually the primary or laptop panel. The user can change it in settings.
- The overlay and calibration windows are placed on that display only. Calibration is stored per display ID and resolution.
- If the display layout changes (projector unplugged or plugged in), pause prompting and offer a quick recalibration.

---

## 6. Keeping the script in step with slides

Three levels, from simplest to smartest:

1. **Manual hotkeys** (all phases): `Ctrl+Alt+→` / `Ctrl+Alt+←` jump script sections.
2. **Clicker mirroring** (Phase 3): `uiohook-napi` *listens* for `PageDown`, `PageUp`, `→`, `←`, `Space` and `N`/`P` system-wide without blocking them. PowerPoint still gets the key, and the script advances by one section. Mirroring only happens while prompting is on, and it resyncs with the manual hotkeys if it drifts.
3. **PowerPoint bridge** (Phase 4, Windows only): read the real current slide from the running PowerPoint slideshow through COM automation (`SlideShowWindows(1).View.CurrentShowPosition`). Poll about 4 times per second through a small bundled PowerShell or `winax` helper. This makes slide jumps, backwards clicks and skipped slides exact. The same bridge can **import speaker notes from the open deck as the script**, so no separate script file is needed.

Google Slides in a browser uses level 2. The Google Slides import from the web plan can feed the script.

---

## 7. Hotkeys (global)

Uncommon combos so they never clash with slideshow keys:

| Key | Action |
|---|---|
| `Ctrl+Alt+G` | Start or stop prompting (show or hide overlay) |
| `Ctrl+Alt+P` | Pin or unpin panel |
| `Ctrl+Alt+Space` | Pause or resume auto-scroll |
| `Ctrl+Alt+→` / `←` | Next or previous script section |
| `Ctrl+Alt+↑` / `↓` | Scroll script |
| `Ctrl+Alt+=` / `-` | Font size |
| `Ctrl+Alt+C` | Quick recalibrate |
| `Ctrl+Alt+D` | Gaze-debug dot |
| `Ctrl+Alt+Q` | Quit |

All are rebindable in settings.

---

## 8. Portable packaging

- **electron-builder** `win.target: portable` (x64) produces a single `GazePrompter-<version>-portable.exe`.
- The MediaPipe model and WASM files are bundled in `extraResources` and loaded from disk, so there are no network calls.
- **Settings and calibration** are stored next to the `.exe` in `GazePrompter-data/` when that folder is writable (true USB portability), otherwise in `%APPDATA%\GazePrompter`.
- **Release:** a GitHub Actions `windows-latest` job on tag push builds the `.exe` and attaches it to a GitHub Release.

### Signing and "unknown publisher" warnings
- **v1:** unsigned. Windows SmartScreen will show "Windows protected your PC" → More info → Run anyway. Document this in the README with a screenshot.
- **Later:** sign the `.exe` to remove the warning. The options are a code-signing certificate (yearly cost) or Microsoft's Azure Trusted Signing (monthly, cheaper; check individual-developer eligibility at the time).
- Self-extracting portable `.exe` files occasionally trip antivirus false positives. Signing helps, and so does submitting the file to Microsoft Defender's false-positive portal.
- Locked-down work or school laptops may block unsigned `.exe` files completely. **The web app is the fallback there.**

---

## 9. Project structure (`apps/desktop`)

```
apps/desktop/
├─ package.json             # electron, electron-builder, uiohook-napi
├─ electron-builder.yml     # portable target, extraResources (model, wasm)
├─ src/
│  ├─ main/
│  │  ├─ index.ts           # app lifecycle, single-instance lock
│  │  ├─ windows.ts         # control, overlay, calibration windows
│  │  ├─ displays.ts        # pick laptop screen, watch layout changes
│  │  ├─ hotkeys.ts         # globalShortcut bindings
│  │  ├─ keyListener.ts     # uiohook-napi clicker mirroring
│  │  ├─ tray.ts
│  │  ├─ storage.ts         # portable-folder vs %APPDATA% settings
│  │  └─ powerpoint/
│  │     ├─ bridge.ts       # spawn helper, parse slide index and notes
│  │     └─ helper.ps1      # COM automation
│  ├─ preload/
│  │  └─ api.ts             # contextBridge: minimal typed IPC
│  └─ renderer/
│     ├─ control/           # script load, settings, status, camera preview
│     ├─ overlay/           # uses packages/core: gaze → placement → panel
│     └─ calibrate/         # reuses web calibration view
└─ resources/
   ├─ models/face_landmarker.task
   └─ wasm/                 # MediaPipe tasks-vision wasm files
```

---

## 10. Build phases

Start these after web Phase 2, once `packages/core` gaze and placement work.

**Phase D1: Overlay shell**
- Electron app, control window, transparent click-through overlay on the chosen display, always-on-top above a full-screen PowerPoint slideshow, content protection.
- *Done when:* a dummy panel stays visible over a PowerPoint slideshow, mouse clicks pass through, the panel is invisible in a Teams or Zoom screen share and in Snipping Tool, and PowerPoint keeps keyboard focus.

**Phase D2: Gaze in the overlay**
- Camera and core pipeline running in the overlay, calibration window, placement engine moving the panel, global hotkeys, tray.
- *Done when:* web Phase 2's acceptance tests pass with PowerPoint focused and slideshow running.

**Phase D3: Clicker sync and packaging**
- uiohook clicker mirroring, script sections, gaze scrolling, settings storage, portable build, GitHub Release workflow.
- *Done when:* the `.exe` runs from a USB stick on a second Windows laptop with no install, and a 10-slide talk with a real clicker keeps the script in step.

**Phase D4: PowerPoint bridge**
- Exact slide tracking through COM, speaker-notes import.
- *Done when:* jumping to slide 7 by typing `7 Enter` in the slideshow moves the script to slide 7's notes within 0.5 s.

**Later:** code signing, Tauri port for a smaller file, macOS build.

**Voice follow:** the script tracks your speech and stops when you stop. Shared with the web app; see `PLAN-voice.md`. The desktop app uses the bundled offline speech model.

---

## 11. Platform notes

- **Windows 10 (2004+) and 11 x64:** the v1 target.
- **macOS (later):** Electron supports transparent, always-on-top, click-through windows. Camera access needs a usage description and the user's permission. `setContentProtection` maps to the macOS sharing-type setting, which recent screen-capture APIs don't always respect, so test it with Zoom and Teams before promising it. There's no PowerPoint COM; AppleScript can read the current slide instead.
- **Linux:** not planned.

---

## 12. Testing

- All `packages/core` unit tests from the web plan apply as-is.
- **Overlay matrix:** PowerPoint slideshow (single display and extended to projector), PowerPoint presenter view, Google Slides presenting in Chrome full screen, a PDF in full screen; on Windows 10 and 11.
- **Capture exclusion:** Zoom, Teams and Google Meet screen share (whole screen and single window), OBS display capture, Snipping Tool.
- **Clicker:** two or three common presentation clickers plus keyboard; confirm keys still reach PowerPoint.
- **Portability:** run from USB on a clean machine and as a standard (non-admin) user; confirm nothing is left behind after closing, apart from the chosen data folder.
- **Rehearsal test:** a real 5-minute talk in PowerPoint; count unwanted moves, missed scrolls and script desyncs.

---

## 13. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Full-screen slideshow covers the overlay | `'screen-saver'` always-on-top level; re-assert on display and focus changes; test early (Phase D1) |
| Overlay steals focus from PowerPoint | `focusable: false`; never call `focus()` on the overlay; hotkeys are global |
| Screen-capture exclusion fails in some app | Test matrix in §12; README notes any app where it fails; fall back to sharing a single window instead of the whole screen |
| Clicker mirroring drifts (skipped or double presses) | Manual resync hotkeys; PowerPoint bridge in D4 for exact tracking |
| SmartScreen or antivirus warnings | README walkthrough; code signing later; web app as fallback |
| Work laptop blocks unsigned `.exe` | Web app fallback |
| Portable `.exe` slow to start (self-extract) | Acceptable for v1; Tauri port if it matters |
| Camera already in use by Teams or Zoom | Detect `NotReadableError`; tell the user to free the camera or use a second webcam. Windows normally allows only one app on a camera at a time, so test this specific case. |

> **Important:** the last row matters for online presentations. If you present *on* a Teams or Zoom call with the same webcam, Windows may not let both apps use it at once. Test this in Phase D2. Possible fixes are a second (cheap USB) webcam for the prompter, or routing through a virtual camera tool that can share one feed.

---

## 14. Privacy

The same promises as the web app apply. Camera frames are processed locally and never saved or sent. Scripts stay on the machine. The PowerPoint bridge only reads the slide index and notes, and only while prompting is on. The app makes no network calls.

---

## 15. Open decisions

- Default overlay display when a laptop has an external webcam mounted on the projector-side monitor.
- Whether data lives next to the `.exe` by default, or in `%APPDATA%` with a "portable mode" toggle.
- Whether to sign the `.exe` before sharing it with others.
