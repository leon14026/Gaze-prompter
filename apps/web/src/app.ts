/**
 * App shell: the setup screen plus the transitions to calibration and presenting.
 */
import {
  DEFAULT_SETTINGS,
  GAZE,
  SETTING_LIMITS,
  estimateMinutes,
  parseScript,
  type PrompterSettings,
} from '@gazeprompter/core';
import { enterFullscreen, h, leaveFullscreen, settleViewport } from './dom';
import { runCalibration } from './calibrate';
import { startPresenting, type ExitReason, type PresentHandle } from './present';
import { SAMPLE_SCRIPT } from './sample';
import {
  clearCalibration,
  loadCalibration,
  loadScript,
  loadSettings,
  saveCalibration,
  saveScript,
  saveSettings,
  type StoredCalibration,
} from './storage';
import { GazeTracker, type GazeFrame } from './tracker';

type ChipTone = 'ok' | 'warn' | 'bad' | 'idle';

function chip(label: string, tone: ChipTone): HTMLElement {
  return h('span', { class: `chip ${tone}` }, label);
}

export function mountApp(root: HTMLElement): void {
  const tracker = new GazeTracker();
  let settings = loadSettings();
  let scriptText = loadScript() ?? SAMPLE_SCRIPT;
  let calibration: StoredCalibration | null = loadCalibration();
  let presenting: PresentHandle | null = null;
  let busy = false; // calibrating or starting

  /* ------------------------------------------------------------------ */
  /* Setup screen elements                                              */
  /* ------------------------------------------------------------------ */

  // Camera
  const camButton = h('button', { class: 'btn primary', type: 'button' }, 'Enable camera');
  const camStatus = h('p', { class: 'status', 'aria-live': 'polite' });
  const previewCanvas = h('canvas', { class: 'preview-canvas', width: 320, height: 240 });
  const chips = h('div', { class: 'chips' });
  const camStop = h('button', { class: 'btn ghost small', type: 'button' }, 'Turn camera off');
  const preview = h('div', { class: 'preview', hidden: true }, previewCanvas, chips, camStop);

  // Script
  const textarea = h('textarea', {
    class: 'script-input',
    rows: 12,
    spellcheck: 'false',
    'aria-label': 'Script text',
    placeholder: 'Paste your script here. Use "## Slide 1" headings to split it into sections.',
  });
  textarea.value = scriptText;
  const scriptStats = h('p', { class: 'muted' });
  const fileInput = h('input', { type: 'file', accept: '.md,.markdown,.txt,text/plain,text/markdown', hidden: true });
  const loadFileBtn = h('button', { class: 'btn small', type: 'button' }, 'Load a file…');
  const sampleBtn = h('button', { class: 'btn small ghost', type: 'button' }, 'Use sample script');

  // Calibration
  const calibButton = h('button', { class: 'btn primary', type: 'button' }, 'Calibrate (full screen)');
  const startButton = h('button', { class: 'btn primary big', type: 'button' }, 'Start presenting');
  const calibSummary = h('p', { class: 'muted' });
  const notice = h('p', { class: 'notice', role: 'alert', hidden: true });
  const forgetCalib = h('button', { class: 'btn ghost small', type: 'button' }, 'Forget calibration');

  const setupEl = h(
    'main',
    { class: 'setup' },
    h(
      'header',
      { class: 'hero' },
      h('h1', null, 'GazePrompter', h('span', { class: 'version' }, 'v0.1 early preview')),
      h(
        'p',
        { class: 'lede' },
        'An eye-tracking teleprompter. Your script appears wherever you look on the screen, and stays put while you read it. Runs in your browser. Nothing is uploaded.',
      ),
    ),
    notice,

    h(
      'section',
      { class: 'card' },
      h('h2', null, h('span', { class: 'step' }, '1'), 'Camera'),
      h(
        'p',
        { class: 'muted' },
        'The camera only tracks your face and eyes on this device. Video is never recorded or sent anywhere. Sit where you will present, with light on your face.',
      ),
      h('div', { class: 'row' }, camButton),
      camStatus,
      preview,
    ),

    h(
      'section',
      { class: 'card' },
      h('h2', null, h('span', { class: 'step' }, '2'), 'Script'),
      textarea,
      h('div', { class: 'row' }, loadFileBtn, sampleBtn, fileInput, scriptStats),
    ),

    h(
      'section',
      { class: 'card' },
      h('h2', null, h('span', { class: 'step' }, '3'), 'Calibrate, then present'),
      h(
        'p',
        { class: 'muted' },
        'You will look at 9 dots, clicking each, then do 4 quick accuracy checks. It takes about 40 seconds. Calibrate again if you move your seat or change monitors.',
      ),
      h('div', { class: 'row' }, calibButton, forgetCalib),
      calibSummary,
      h('div', { class: 'row' }, startButton),
    ),
  );

  const footer = h(
    'footer',
    { class: 'foot' },
    h('p', null, 'Works best in Chrome or Edge on a laptop or desktop with a webcam. Face tracking runs locally with MediaPipe.'),
    h(
      'p',
      null,
      h('a', { href: 'https://github.com/leon14026/Gaze-prompter', target: '_blank', rel: 'noopener' }, 'Source on GitHub'),
    ),
  );
  let settingsEl = buildSettings();
  setupEl.append(settingsEl, footer);

  // Hidden-but-rendered holder for the camera <video> (some browsers stop frame delivery for display:none).
  const camHolder = h('div', { class: 'cam-holder' }, tracker.video);
  root.append(setupEl, camHolder);

  /* ------------------------------------------------------------------ */
  /* Settings panel                                                     */
  /* ------------------------------------------------------------------ */

  function buildSettings(): HTMLElement {
    const rows: HTMLElement[] = [];
    const persist = () => saveSettings(settings);

    const slider = (
      label: string,
      key: keyof typeof SETTING_LIMITS,
      step: number,
      fmt: (v: number) => string,
    ): HTMLElement => {
      const { min, max } = SETTING_LIMITS[key];
      const out = h('output', null, fmt(settings[key]));
      const input = h('input', { type: 'range', min, max, step, value: settings[key] });
      input.addEventListener('input', () => {
        settings = { ...settings, [key]: Number(input.value) };
        out.textContent = fmt(settings[key]);
        persist();
      });
      return h('label', { class: 'setting' }, h('span', null, label), input, out);
    };

    const toggle = (label: string, key: 'gazeScroll' | 'showGazeDot' | 'showHud'): HTMLElement => {
      const input = h('input', { type: 'checkbox' });
      input.checked = settings[key];
      input.addEventListener('change', () => {
        settings = { ...settings, [key]: input.checked };
        persist();
      });
      return h('label', { class: 'setting toggle' }, input, h('span', null, label));
    };

    rows.push(
      slider('Text size', 'fontSize', 2, (v) => `${v}px`),
      slider('Panel width', 'panelWidth', 0.01, (v) => `${Math.round(v * 100)}%`),
      slider('Panel height', 'panelHeight', 0.01, (v) => `${Math.round(v * 100)}%`),
      slider('Panel opacity', 'panelOpacity', 0.02, (v) => `${Math.round(v * 100)}%`),
      slider('Look-away time before the panel moves', 'dwellMs', 50, (v) => `${(v / 1000).toFixed(2)}s`),
      toggle('Scroll automatically as I read', 'gazeScroll'),
      toggle('Show the gaze dot (for testing)', 'showGazeDot'),
      toggle('Show the status line', 'showHud'),
    );

    const reset = h('button', { class: 'btn ghost small', type: 'button' }, 'Reset to defaults');
    reset.addEventListener('click', () => {
      settings = { ...DEFAULT_SETTINGS };
      persist();
      const fresh = buildSettings();
      settingsEl.replaceWith(fresh);
      settingsEl = fresh;
    });

    return h('details', { class: 'card settings' }, h('summary', null, 'Settings'), ...rows, h('div', { class: 'row' }, reset));
  }
  /* ------------------------------------------------------------------ */
  /* Behaviour                                                         */
  /* ------------------------------------------------------------------ */

  function showNotice(text: string | null): void {
    if (text) {
      notice.textContent = text;
      notice.hidden = false;
    } else {
      notice.hidden = true;
    }
  }

  if (!window.isSecureContext) {
    showNotice('This page needs https:// (or localhost) to use the camera.');
  } else if (!navigator.mediaDevices?.getUserMedia) {
    showNotice('This browser cannot access the camera. Try Chrome or Edge.');
  }

  function refresh(): void {
    const cameraOn = tracker.status === 'running';
    const parsed = parseScript(scriptText);
    const hasScript = parsed.sections.length > 0;

    scriptStats.textContent = hasScript
      ? `${parsed.wordCount} words · about ${Math.max(1, Math.round(estimateMinutes(parsed.wordCount)))} min · ${parsed.sections.length} section${
          parsed.sections.length === 1 ? '' : 's'
        }`
      : 'No script yet';

    camButton.disabled = busy || tracker.status === 'starting' || cameraOn;
    camButton.textContent = cameraOn ? 'Camera on ✓' : tracker.status === 'starting' ? 'Starting…' : 'Enable camera';
    preview.hidden = !cameraOn;

    calibButton.disabled = busy || !cameraOn;
    forgetCalib.hidden = !calibration;

    if (calibration) {
      const when = new Date(calibration.savedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
      calibSummary.textContent = `Saved calibration: accuracy ${calibration.rating} (${calibration.meanErrorPctWidth.toFixed(
        1,
      )}% error, right area ${Math.round(calibration.zoneAccuracy * 100)}% of the time) · ${calibration.viewport.w}×${
        calibration.viewport.h} · ${when}`;
    } else {
      calibSummary.textContent = cameraOn ? 'Not calibrated yet.' : 'Turn the camera on first.';
    }

    startButton.disabled = busy || !cameraOn || !calibration || !hasScript;
    startButton.title = startButton.disabled
      ? !cameraOn
        ? 'Turn the camera on first'
        : !calibration
          ? 'Calibrate first'
          : !hasScript
            ? 'Add a script first'
            : ''
      : '';
  }

  // Camera -----------------------------------------------------------
  camButton.addEventListener('click', async () => {
    showNotice(null);
    camStatus.textContent = 'Starting…';
    refresh();
    try {
      await tracker.start((m) => {
        camStatus.textContent = m;
      });
      camStatus.textContent = '';
    } catch (e) {
      camStatus.textContent = '';
      showNotice(e instanceof Error ? e.message : 'Could not start the camera.');
    }
    refresh();
  });

  camStop.addEventListener('click', () => {
    tracker.stop();
    camStatus.textContent = '';
    refresh();
  });

  // Live preview + status chips (setup screen only) -------------------
  const ctx = previewCanvas.getContext('2d');
  let chipsAt = 0;
  tracker.on((f: GazeFrame) => {
    if (setupEl.hidden || preview.hidden || !ctx) return;
    drawPreview(ctx, f);
    if (f.t - chipsAt > 250) {
      chipsAt = f.t;
      updateChips(f);
    }
  });

  function drawPreview(c: CanvasRenderingContext2D, f: GazeFrame): void {
    const v = tracker.video;
    const w = previewCanvas.width;
    const hgt = previewCanvas.height;
    c.save();
    c.translate(w, 0);
    c.scale(-1, 1); // mirror like a mirror
    c.drawImage(v, 0, 0, w, hgt);
    c.restore();
    if (f.marks) {
      c.fillStyle = f.status === 'ok' ? '#34d399' : '#fbbf24';
      f.marks.forEach((p, i) => {
        const x = (1 - p.x) * w;
        const y = p.y * hgt;
        c.beginPath();
        c.arc(x, y, i < 2 ? 3.5 : 2, 0, Math.PI * 2);
        c.fill();
      });
    }
  }

  function updateChips(f: GazeFrame): void {
    const face =
      f.status === 'ok' || f.status === 'blink'
        ? chip('Face found', 'ok')
        : f.status === 'bad-geometry'
          ? chip('Eyes unclear', 'warn')
          : chip('No face', 'bad');

    const b = tracker.brightness;
    const light = b < 55 ? chip('Too dark', 'bad') : b < 85 ? chip('Dim light', 'warn') : b > 225 ? chip('Overexposed', 'warn') : chip('Light OK', 'ok');

    let dist: HTMLElement;
    if (f.interOcular <= 0) dist = chip('Distance ?', 'idle');
    else if (f.interOcular < GAZE.distance.tooFar) dist = chip('Move closer', 'warn');
    else if (f.interOcular > GAZE.distance.tooClose) dist = chip('Move back', 'warn');
    else dist = chip('Distance OK', 'ok');

    chips.replaceChildren(face, light, dist, chip(`${tracker.fps} fps · ${tracker.delegate ?? '…'}`, 'idle'));
  }

  // Script -----------------------------------------------------------
  let saveTimer = 0;
  textarea.addEventListener('input', () => {
    scriptText = textarea.value;
    refresh();
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => saveScript(scriptText), 400);
  });

  loadFileBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    if (file.size > 2_000_000) {
      showNotice('That file is too large for a script (limit 2 MB).');
      return;
    }
    try {
      scriptText = await file.text();
      textarea.value = scriptText;
      saveScript(scriptText);
      showNotice(null);
    } catch {
      showNotice('Could not read that file.');
    }
    refresh();
  });

  sampleBtn.addEventListener('click', () => {
    scriptText = SAMPLE_SCRIPT;
    textarea.value = scriptText;
    saveScript(scriptText);
    refresh();
  });

  // Calibration ------------------------------------------------------
  forgetCalib.addEventListener('click', () => {
    clearCalibration();
    calibration = null;
    refresh();
  });

  async function doCalibrate(): Promise<void> {
    if (busy || tracker.status !== 'running') return;
    busy = true;
    showNotice(null);
    refresh();
    // requestFullscreen must be the first await so it keeps the click's user activation.
    const fs = await enterFullscreen();
    setupEl.hidden = true;
    try {
      const outcome = await runCalibration(tracker, root);
      if (outcome) {
        calibration = {
          model: outcome.model,
          viewport: outcome.viewport,
          meanErrorPctWidth: outcome.metrics.meanErrorPctWidth,
          zoneAccuracy: outcome.metrics.zoneAccuracy,
          rating: outcome.metrics.rating,
          savedAt: Date.now(),
        };
        saveCalibration(calibration);
      }
      if (!fs && !outcome) showNotice('Your browser blocked full screen. Calibrating in a window works but is less accurate.');
    } catch (e) {
      showNotice(e instanceof Error ? e.message : 'Calibration failed.');
    } finally {
      await leaveFullscreen();
      setupEl.hidden = false;
      busy = false;
      refresh();
    }
  }
  calibButton.addEventListener('click', () => void doCalibrate());

  // Presenting -------------------------------------------------------
  async function doPresent(): Promise<void> {
    if (busy || !calibration || tracker.status !== 'running') return;
    busy = true;
    showNotice(null);
    refresh();
    const fs = await enterFullscreen();
    await settleViewport();

    const aspect = window.innerWidth / window.innerHeight;
    const wanted = calibration.model.aspect;
    if (Math.abs(aspect - wanted) / wanted > 0.06) {
      await leaveFullscreen();
      busy = false;
      showNotice(
        `Your screen shape is different from when you calibrated (${calibration.viewport.w}×${calibration.viewport.h}). Please calibrate again on this screen.`,
      );
      refresh();
      return;
    }
    if (!fs) showNotice('Full screen was blocked, so gaze positions may be off. Allow full screen for best results.');

    setupEl.hidden = true;
    presenting = startPresenting(root, {
      tracker,
      model: calibration.model,
      script: parseScript(scriptText),
      settings,
      onSettingsChange: (s: PrompterSettings) => {
        settings = s;
        saveSettings(s);
      },
      onExit: (reason) => void endPresenting(reason),
    });
  }
  startButton.addEventListener('click', () => void doPresent());

  async function endPresenting(reason: ExitReason): Promise<void> {
    if (!presenting) return;
    presenting.stop();
    presenting = null;
    setupEl.hidden = false;
    busy = false;

    if (reason === 'recalibrate') {
      // Already fullscreen from presenting; go straight to calibration.
      refresh();
      void doCalibrate();
      return;
    }
    await leaveFullscreen();
    if (reason === 'camera-lost') showNotice(tracker.error ?? 'The camera stopped. Turn it back on to continue.');
    refresh();
  }

  // Developer hook for end-to-end tests: open the page with ?debug to reach the tracker from the console.
  if (new URLSearchParams(window.location.search).has('debug')) {
    (window as unknown as { __gp: { tracker: GazeTracker } }).__gp = { tracker };
  }

  refresh();
}
