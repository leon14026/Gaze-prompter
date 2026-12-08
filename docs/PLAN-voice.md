# GazePrompter — Voice Follow Plan

An add-on feature for both the web app (`PLAN.md`) and the desktop app (`PLAN-desktop.md`). The teleprompter listens as you speak, follows your place in the script word by word, and **stops exactly where you stop**. When you pause, ad-lib or take a question, the script holds still. When you pick up again, it carries on from the right word.

English only for v1.

> **Status (web v0.2):** built and tested with a *simulated* recogniser only (real speech and microphones are untested). Implemented: the script normaliser, phonetic matching, the incremental local aligner with near/far search and a repeated-phrase guard, an energy-based voice-activity detector, reading-line scrolling, `V` / `R` hotkeys, a status badge, a "Next slide" prompt, and optional automatic slide changes when you start the next slide's part (`AutoSlide` in `packages/core/src/prompter/autoslide.ts`, wired in `apps/web/src/present.ts`; `A` hotkey) (`packages/core/src/voice/`, `apps/web/src/voice/`). Speech recognition is the browser's on-device Web Speech API (Chrome/Edge 139+) with an opt-in cloud mode. **Not built:** the offline WASM recogniser fallback (Vosk / sherpa-onnx) for other browsers and the desktop app, and a neural VAD.

---

## 1. Goals and non-goals

**Goals**
- Scroll position is driven by **where you are in the script**, not by a speed setting.
- Stops within about 0.5 s of you going silent, with the last spoken word still on the reading line.
- Survives the real presentation mess: ad-libs, skipped sentences, repeated phrases, "um", audience questions.
- Runs on-device by default, so no audio leaves the laptop.
- Works together with gaze. **Voice controls scrolling; gaze controls where the panel sits.**

**Non-goals (v1)**
- Languages other than English.
- A full transcript or captions for the audience.
- Auto-advancing PowerPoint slides from voice. This is optional and off by default in the web app only; see §8.

---

## 2. How it behaves (what the presenter sees)

- The script panel has a **reading line** about one third of the way down.
- Words you've already said are dimmed, the current word is highlighted, and upcoming text is full brightness.
- As you speak, the text glides up so the current word stays on the reading line.
- **You stop talking:** within about 0.5 s the scroll eases to a halt. The last word you said stays on the reading line.
- **You ad-lib:** nothing moves, because the words don't match the script. When you rejoin the script, it catches up.
- **You skip a sentence or paragraph:** once a few words clearly match later text, it jumps there with a short smooth scroll.
- **It loses you:** a small "listening…" badge turns amber. Look at the line you're on and press the re-anchor hotkey, or just keep talking and it searches wider.

---

## 3. Architecture

Lives in `packages/core/src/voice/` so both apps share it.

```
Mic ─► AudioWorklet (16 kHz mono) ─┬─► VAD (speech / silence)
                                   └─► ASR engine (streaming words + partials)
                                                │
Script tokens ──────────────────────────► Aligner (where am I?)
                                                │  position + confidence
VAD state ─────────────────────────────► Scroll controller ─► Script panel
Gaze fixation (re-anchor) ─────────────────────┘
```

```
packages/core/src/voice/
├─ mic.ts            # getUserMedia + AudioWorklet resampling to 16 kHz mono
├─ vad.ts            # voice activity detection
├─ engines/
│  ├─ engine.ts      # common interface: start(), stop(), onWords(partial|final)
│  ├─ webSpeech.ts   # browser Web Speech API, on-device mode
│  └─ wasmAsr.ts     # offline streaming model in a Web Worker
├─ normalize.ts      # text → comparable tokens (numbers, contractions, ...)
├─ phonetic.ts       # sound-alike keys for fuzzy matching
├─ aligner.ts        # tracks position in the script
└─ scrollVoice.ts    # turns position + VAD into smooth scrolling and stopping
```

---

## 4. Speech recognition engine

The engine sits behind one interface so it can be swapped. Phase V0 is a short spike to pick the default using real recordings.

| Option | Where | Pros | Cons |
|---|---|---|---|
| **Web Speech API, on-device** (`processLocally: true`) | Web app in Chrome/Edge 139+ | Built into the browser, no model to ship, good accuracy, streaming partial results | Language pack must be installed first (`SpeechRecognition.install`); experimental API, so check behaviour per browser version; not reliable inside Electron |
| **Offline WASM model** (e.g. sherpa-onnx streaming English, or Vosk) | Desktop app; fallback for web | Works everywhere including Electron; fully offline; some support biasing toward known words | Ship a model of roughly 40–80 MB; more CPU; needs a Web Worker |
| Web Speech API, cloud mode | Web app only, opt-in | Most accurate, nothing to download | Sends audio to the browser vendor's servers; needs internet. **Off by default**, with a clear privacy notice if turned on |

**Plan:**
- **Web app:** on-device Web Speech first. If it's unavailable, offer the WASM model.
- **Desktop app:** WASM model, bundled in the `.exe`.
- **Bias toward the script where the engine allows it**, using hotwords or a word list built from the script's vocabulary. This is a big accuracy win for names, jargon and product terms such as "Dazzl" or "Gulabari".

**Mic settings:** request `echoCancellation`, `noiseSuppression` and `autoGainControl`. Recommend a headset or lapel mic in the README. Laptop mics in a big room will be weaker.

---

## 5. Knowing when you've stopped (VAD)

Stopping fast and cleanly is the headline feature, so speech detection doesn't wait for the recognizer.

- **Voice activity detection** runs on raw audio every 10–30 ms. Start with an energy-plus-spectral detector that auto-calibrates to room noise during the first 2 s. Upgrade to a small neural VAD (e.g. Silero VAD via onnxruntime-web) if testing shows false triggers from room noise.
- **States:** `SPEAKING` → (silence ≥ 300 ms) → `PAUSING` → (silence ≥ 1.5 s) → `IDLE`.
- **Hangover:** short gaps between words (under 300 ms) don't count as stopping.

**What each state does to scrolling**

| State | Scroll behaviour |
|---|---|
| `SPEAKING` | Follow the aligner's position |
| `PAUSING` | Ease to a stop at the last *confirmed* word, and never coast past it |
| `IDLE` | Fully frozen; badge shows "paused" |

Because scrolling is driven by *position* rather than *speed*, it physically can't run ahead of the last word recognised. Stopping is the default, not something it has to detect.

---

## 6. Following your place (the aligner)

### 6.1 Prepare the script
- Split into tokens, keeping a map from each token back to its character range in the panel for highlighting.
- **Normalise** both script and speech the same way:
  - lowercase, strip punctuation
  - expand numbers and symbols, e.g. "2026" → "twenty twenty six", "%" → "percent", "$5" → "five dollars"
  - expand contractions, e.g. "don't" ↔ "do not"
  - common abbreviations, e.g. "e.g.", "vs", "Dr"
- Store a **phonetic key** per token (Double Metaphone) so "there/their" and slight mis-hearings still match.
- Skip cue tags (`[PAUSE]`, `[CLICK]`) and headings.

### 6.2 Track position
- Keep a pointer `p`: index of the last confirmed script word.
- On each new recognised word (partial or final), look in a **search window** from `p − 10` to `p + 60` words.
- Score candidate positions by aligning the **last 4–6 spoken words** against the script with a small local-alignment algorithm (Smith-Waterman style):
  - exact match: +3
  - phonetic match: +2
  - filler words ("um", "uh", "like", "so") cost nothing
  - substitution, insertion or deletion: −1
- **Advance** `p` only when the best score clears a confidence threshold *and* beats the runner-up by a margin.
  - Small forward steps (1–3 words) need a low threshold, so following is smooth.
  - **Jumps** (more than 8 words ahead) need at least 4 consecutive matching words.
  - **Backwards** moves (you repeated a phrase) need at least 4 consecutive matches and are limited to 10 words.
- **Partial results** move the highlight quickly. Only **final** results permanently commit `p`, so the recognizer revising a partial result can't drag the script around.

### 6.3 Losing and finding your place
- **No confident match for about 8 spoken words:** assume an ad-lib. Hold position, and the badge turns amber.
- **Still lost after about 20 words:** widen the search to the whole current slide section, then to the next section.
- **Re-anchor options:**
  - Hotkey `R` (desktop `Ctrl+Alt+R`): sets `p` to the line you're **looking at** in the panel, using the gaze fixation. This is the voice/gaze combo.
  - Clicking a word in the web presenter view.
  - Slide change: `p` jumps to the start of that slide's section.

### 6.4 Repeated phrases
A script may say "our goal is" three times. The forward-biased window around `p` plus the 4-word rule for jumps keep it from snapping to the wrong copy. Add unit tests for this specifically.

---

## 7. Scrolling and display

- Target scroll offset puts token `p` on the reading line. A critically damped spring moves toward the target, so motion is smooth with no overshoot.
- Speed limit for jumps: large jumps animate over about 250 ms rather than snapping.
- **Highlighting:** past words at 45% opacity, current word underlined or highlighted, next 1–2 lines fully bright.
- **Look-ahead:** always keep at least 3 lines visible below the reading line.
- **Latency target:** under 500 ms from saying a word to its highlight. Measured in Phase V2.

---

## 8. Working with gaze and slides

**Modes** (settings and a hotkey):

| Mode | Scrolling | Panel placement |
|---|---|---|
| Gaze | Gaze (as in `PLAN.md` §6) | Gaze |
| **Voice** (default when mic allowed) | Voice | Gaze |
| Voice + pinned | Voice | Fixed zone |
| Manual | Keys and clicker only | Gaze or pinned |

- In Voice mode, gaze-driven scrolling is turned off so the two never fight. Gaze still places the panel and powers re-anchoring.
- **Slide cue:** when `p` reaches the last few words of a slide's section, show a small "→ next slide" chip.
- **Auto-advance slides** (web app only, because it controls the slides): an optional setting, off by default. It advances when the last sentence of a section is finished and a pause follows. The desktop app never presses keys for PowerPoint.

---

## 9. Desktop-specific notes

- The mic is captured in the overlay renderer, alongside the camera.
- **Mic sharing with Teams or Zoom:** Windows normally lets several apps use the same microphone at once (unlike the camera; see `PLAN-desktop.md` §13). Confirm this in testing, including with Teams' "exclusive mode" audio settings.
- Engine: bundled WASM model in `extraResources`, loaded from disk in a Worker.
- Global hotkeys: `Ctrl+Alt+V` cycles modes, `Ctrl+Alt+R` re-anchors.

---

## 10. Privacy

- **Default: fully on-device.** No audio or text is uploaded, and nothing is saved.
- Cloud recognition (web app only) is opt-in, with a one-time notice that audio goes to the browser vendor's service.
- A visible mic indicator in the panel whenever listening.
- The dev-only recording tool (§11) saves audio **only** when explicitly turned on, and only locally.

---

## 11. Testing

**Test set** (build in Phase V0)
- 6–10 recordings of you reading real scripts (5 min each): calm reading, fast reading, with ad-libs, with skipped paragraphs, with repeated phrases, in a noisy room, with a laptop mic and with a headset.
- Each paired with its script and hand-marked timestamps for a few checkpoints.

**Metrics**

| Metric | Target |
|---|---|
| Position error while speaking | ≤ 2 words median |
| Time to stop after silence | ≤ 500 ms |
| Overshoot after stopping | 0 words past the last spoken word |
| False advances during ad-libs | < 1 per minute |
| Recovery after a skipped paragraph | ≤ 6 words |
| Word-to-highlight latency | < 500 ms |

**Unit tests:** normalisation (numbers, contractions), phonetic matching, aligner on scripted word streams (ad-lib, skip, repeat, filler), VAD state machine with synthetic audio levels.

A replay harness feeds recorded audio through the whole pipeline in CI or locally, so tuning changes can be measured instead of guessed.

---

## 12. Build phases

**V0: Engine spike**
- Record the test set. Run on-device Web Speech and one WASM engine on it. Compare accuracy, latency and CPU on your laptop.
- *Done when:* the default engine for web and desktop is chosen, with numbers.

**V1: Listen and highlight**
- Mic capture, engine adapter, normalisation, basic aligner (forward steps only), word highlighting. No scrolling yet.
- *Done when:* reading the script aloud highlights the right word with under 2 words error.

**V2: Scroll and stop**
- VAD, scroll controller, reading line, stop-on-silence.
- *Done when:* the stop and overshoot targets in §11 are met on the calm-reading recordings.

**V3: Robustness**
- Jumps, repeats, lost/re-found logic, gaze re-anchor, script vocabulary biasing.
- *Done when:* all §11 targets are met on the full test set.

**V4: Integrate and polish**
- Modes and hotkeys in both apps, slide cue chip, optional web auto-advance, privacy indicator, settings, desktop bundling.
- *Done when:* a real 5-minute rehearsal in each app runs with no manual scrolling.

**Later:** more languages; speaking-pace feedback ("you're rushing"); rehearsal report showing skipped and ad-libbed sections.

---

## 13. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Recognition weak with laptop mic in a large room | Headset or lapel mic recommendation; script vocabulary biasing; aligner tolerates mis-heard words |
| Scroll jumps to the wrong repeated phrase | Forward-biased window; 4-word rule for jumps; dedicated tests |
| Recognizer revises partial results and the script jitters | Partials move only the highlight; only finals commit position |
| Audience question or applause picked up | Non-matching speech never advances; long silence freezes; `Space` mutes listening |
| On-device Web Speech unavailable or changes (experimental API) | Engine interface; WASM fallback |
| CPU load from camera + ASR together | Worker threads; lower camera rate (15 fps) while voice mode is on; measure in V0 |
| Proper nouns and jargon mis-heard | Vocabulary biasing; phonetic matching |

---

## 14. Settings

- Mode (Gaze / Voice / Voice + pinned / Manual)
- Engine (auto / on-device browser / offline model / cloud, web only)
- Reading line position (20–50% from top)
- Stop delay (200–800 ms, default 300)
- Follow sensitivity (low / medium / high, maps to aligner thresholds)
- Dim spoken words (on/off)
- Auto-advance slides (web only, default off)
