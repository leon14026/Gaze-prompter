/**
 * App shell: the setup screen plus the transitions to calibration and presenting.
 */
import {
  DEFAULT_SETTINGS,
  GAZE,
  SETTING_LIMITS,
  estimateMinutes,
  includeHiddenFor,
  notesToScript,
  parseScript,
  sectionForSlide,
  type PrompterSettings,
} from '@gazeprompter/core';
import { enterFullscreen, h, leaveFullscreen, settleViewport } from './dom';
import { runCalibration } from './calibrate';
import { runRecording, type Recording } from './record';
import { startPresenting, type ExitReason, type PresentHandle } from './present';
import { SAMPLE_SCRIPT } from './sample';
import { SlideDeck } from './slides/pdf';
import { readPptxNotes, type PptxNotes } from './slides/pptx';
import { clearDeck, loadDeck, saveDeck } from './slides/store';
import { SlideLink, openAudienceWindow } from './slides/sync';
import {
  clearCalibration,
  hasOutdatedCalibration,
  loadCalibration,
  loadScript,
  loadSettings,
  saveCalibration,
  saveScript,
  saveSettings,
  type StoredCalibration,
} from './storage';
import { GazeTracker, type GazeFrame } from './tracker';
import { createVoiceCheck } from './voice/check';
import { useFakeVoice } from './voice/session';

const MAX_PDF_BYTES = 200_000_000;

type ChipTone = 'ok' | 'warn' | 'bad' | 'idle';

function chip(label: string, tone: ChipTone): HTMLElement {
  return h('span', { class: `chip ${tone}` }, label);
}

export function mountApp(root: HTMLElement): void {
  const tracker = new GazeTracker();
  let settings = loadSettings();
  let scriptText = loadScript() ?? SAMPLE_SCRIPT;
  let calibration: StoredCalibration | null = loadCalibration();
  let outdatedCalibration = !calibration && hasOutdatedCalibration();
  let presenting: PresentHandle | null = null;
  let busy = false; // calibrating or starting
  let deck: SlideDeck | null = null;
  const link = new SlideLink();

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

  // Slides
  const pdfInput = h('input', {
    type: 'file',
    accept: 'application/pdf,.pdf,.pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation',
    multiple: true,
    hidden: true,
  });
  const pdfLoadBtn = h('button', { class: 'btn small', type: 'button' }, 'Load slides…');
  const notesText = h('span', null);
  const notesUndo = h('button', { class: 'btn small ghost', type: 'button', hidden: true }, 'Undo');
  const notesStatus = h('p', { class: 'status notes-status', 'aria-live': 'polite', hidden: true }, notesText, ' ', notesUndo);
  const pdfExampleBtn = h('button', { class: 'btn small ghost', type: 'button' }, 'Use example slides');
  const pdfRemoveBtn = h('button', { class: 'btn small ghost', type: 'button', hidden: true }, 'Remove slides');
  const pdfInfo = h('p', { class: 'muted' });
  const pdfCheck = h('p', { class: 'status' });
  const pdfThumb = h('canvas', { class: 'pdf-thumb', hidden: true, 'aria-label': 'First slide preview' });
  const audBtn = h('button', { class: 'btn small', type: 'button' }, 'Open audience window');
  const audChip = h('span', { class: 'chip idle' }, 'Audience window: not open');
  const audStatus = h('p', { class: 'status', 'aria-live': 'polite' });
  const slidesBox = h('div', { class: 'slides-box', hidden: true }, pdfThumb, h('div', null, pdfInfo, pdfCheck));

  // Voice
  const voiceToggle = h('input', { type: 'checkbox' });
  const autoSlidesToggle = h('input', { type: 'checkbox' });
  const autoSlidesHint = h('p', { class: 'status', 'aria-live': 'polite', hidden: true });
  const engineDevice = h('input', { type: 'radio', name: 'voice-engine', value: 'on-device' });
  const engineCloud = h('input', { type: 'radio', name: 'voice-engine', value: 'cloud' });
  const cloudNote = h(
    'p',
    { class: 'notice', hidden: true },
    'Cloud mode sends your microphone audio to your browser maker’s speech service (Google for Chrome, Microsoft for Edge) while you present. On-device mode keeps it on this computer.',
  );
  const voiceCheck = createVoiceCheck(() => settings);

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
      h('h1', null, 'GazePrompter', h('span', { class: 'version' }, 'v0.5 early preview')),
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
      h('h2', null, h('span', { class: 'step' }, '3'), 'Slides ', h('span', { class: 'optional' }, 'optional')),
      h(
        'p',
        { class: 'muted' },
        'Load your slides as a PDF. You see the current and next slide here, the audience sees the current one in a second window, and the script jumps to each slide’s part. Slides stay in this browser.',
      ),
      h(
        'p',
        { class: 'muted small' },
        h('strong', null, 'From Google Slides: '),
        'File → Download → PDF Document for the slides, and File → Download → Microsoft PowerPoint (.pptx) for your speaker notes. Select both files together: the notes become your script, one “## Slide N” part per slide.',
      ),
      h('div', { class: 'row' }, pdfLoadBtn, pdfExampleBtn, pdfRemoveBtn, pdfInput),
      notesStatus,
      slidesBox,
      h('div', { class: 'row' }, audBtn, audChip),
      audStatus,
    ),

    h(
      'section',
      { class: 'card' },
      h('h2', null, h('span', { class: 'step' }, '4'), 'Voice ', h('span', { class: 'optional' }, 'optional')),
      h(
        'p',
        { class: 'muted' },
        'The script follows what you say, English only. It stops when you stop, and finds your place again if you skip ahead or ad-lib. Needs Chrome or Edge.',
      ),
      h('label', { class: 'setting toggle' }, voiceToggle, h('span', null, 'Follow my voice while presenting')),
      h(
        'label',
        { class: 'setting toggle sub' },
        autoSlidesToggle,
        h('span', null, 'Also change the slides as I speak (needs slides)'),
      ),
      autoSlidesHint,
      h(
        'div',
        { class: 'radio-group', role: 'radiogroup', 'aria-label': 'Speech recognition' },
        h('label', { class: 'setting toggle' }, engineDevice, h('span', null, 'On-device (private, recommended)')),
        h('label', { class: 'setting toggle' }, engineCloud, h('span', null, 'Cloud (works in more browsers)')),
      ),
      cloudNote,
      voiceCheck.el,
    ),

    h(
      'section',
      { class: 'card' },
      h('h2', null, h('span', { class: 'step' }, '5'), 'Calibrate, then present'),
      h(
        'p',
        { class: 'muted' },
        'Follow a moving dot with your eyes, point your nose at 5 dots, then look at 9 dots for an accuracy check. About 40 seconds, one click. Calibrate again if you change seat or monitor; for small shifts press G while presenting.',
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
      ' | ',
      h('a', { href: './licences.html', target: '_blank', rel: 'noopener' }, 'Licences'),
    ),
  );
  let settingsEl = buildSettings();
  setupEl.append(settingsEl);

  // Training-data recorder: only with ?collect in the address (see ml/README.md).
  const urlParams = new URLSearchParams(location.search);
  const collectMode = urlParams.has('collect');
  const recPerson = h('input', { type: 'text', placeholder: 'Who is this? (initials)', maxlength: 24 });
  const recNotes = h('input', { type: 'text', placeholder: 'Lighting, glasses, camera position…', maxlength: 160 });
  const recConsent = h('input', { type: 'checkbox' });
  const recBtn = h('button', { class: 'btn primary', type: 'button' }, 'Record a session (about 2 minutes)');
  const recStatus = h('p', { class: 'status', 'aria-live': 'polite' });
  const recDownload = h('a', { class: 'btn small', hidden: true }, 'Download again');
  let lastRecording: Recording | null = null;
  if (collectMode) {
    setupEl.append(
      h(
        'section',
        { class: 'card record-card' },
        h('h2', null, 'Training data for the gaze model'),
        h(
          'p',
          { class: 'muted' },
          'Records small grayscale pictures of your eyes (60×36 pixels each), the face-tracking numbers and where you were looking, while you click dots, follow a dot and move your head. Nothing is uploaded: you get a .zip file and decide where it goes.',
        ),
        h(
          'p',
          { class: 'muted small' },
          'Record several sessions: different times of day, lamps on and off, glasses on and off, sitting closer and further. Keep the files private (not in the public GitHub repo).',
        ),
        h('div', { class: 'row' }, recPerson, recNotes),
        h(
          'label',
          { class: 'setting toggle' },
          recConsent,
          h('span', null, 'The person being recorded agrees to this recording and to it being used to train the model.'),
        ),
        h('div', { class: 'row' }, recBtn, recDownload),
        recStatus,
      ),
    );
    recConsent.addEventListener('change', () => refresh());
    recBtn.addEventListener('click', () => void doRecord());
  }
  setupEl.append(footer);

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

    const toggle = (label: string, key: 'gazeScroll' | 'showGazeDot' | 'showHud' | 'dimSpoken'): HTMLElement => {
      const input = h('input', { type: 'checkbox' });
      input.checked = settings[key];
      input.addEventListener('change', () => {
        settings = { ...settings, [key]: input.checked };
        persist();
      });
      return h('label', { class: 'setting toggle' }, input, h('span', null, label));
    };

    const sensitivity = (): HTMLElement => {
      const sel = h('select', null);
      const options: [PrompterSettings['followSensitivity'], string][] = [
        ['low', 'Careful: only jumps when sure'],
        ['medium', 'Balanced'],
        ['high', 'Eager: follows ad-libs quickly'],
      ];
      for (const [value, label] of options) sel.appendChild(h('option', { value }, label));
      sel.value = settings.followSensitivity;
      sel.addEventListener('change', () => {
        settings = { ...settings, followSensitivity: sel.value as PrompterSettings['followSensitivity'] };
        persist();
      });
      return h('label', { class: 'setting' }, h('span', null, 'Voice following sensitivity'), sel);
    };

    const pointer = (): HTMLElement => {
      const sel = h('select', null);
      const options: [PrompterSettings['pointer'], string][] = [
        ['eyes', 'My eyes (where I look)'],
        ['head', 'My head (where my nose points)'],
      ];
      for (const [value, label] of options) sel.appendChild(h('option', { value }, label));
      sel.value = settings.pointer;
      sel.addEventListener('change', () => {
        settings = { ...settings, pointer: sel.value as PrompterSettings['pointer'] };
        persist();
      });
      return h('label', { class: 'setting' }, h('span', null, 'Move the panel with'), sel);
    };

    rows.push(
      pointer(),
      slider('Text size', 'fontSize', 2, (v) => `${v}px`),
      slider('Panel width', 'panelWidth', 0.01, (v) => `${Math.round(v * 100)}%`),
      slider('Panel height', 'panelHeight', 0.01, (v) => `${Math.round(v * 100)}%`),
      slider('Panel opacity', 'panelOpacity', 0.02, (v) => `${Math.round(v * 100)}%`),
      slider('Look-away time before the panel moves', 'dwellMs', 50, (v) => `${(v / 1000).toFixed(2)}s`),
      slider('Pause after the panel moves', 'moveCooldownMs', 50, (v) => `${(v / 1000).toFixed(2)}s`),
      slider('Reading line (voice)', 'readingLine', 0.01, (v) => `${Math.round(v * 100)}% from the top`),
      slider('Wait after I stop talking (voice)', 'stopDelayMs', 50, (v) => `${(v / 1000).toFixed(2)}s`),
      sensitivity(),
      toggle('Dim words I have already said', 'dimSpoken'),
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
      syncVoiceCard();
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
    recBtn.disabled = busy || !cameraOn || !recConsent.checked;
    forgetCalib.hidden = !calibration;

    if (calibration) {
      const when = new Date(calibration.savedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
      calibSummary.textContent = `Saved calibration: accuracy ${calibration.rating} (${calibration.meanErrorPctWidth.toFixed(
        1,
      )}% error${
        calibration.meanErrXPct !== undefined && calibration.meanErrYPct !== undefined
          ? `: left–right ${calibration.meanErrXPct.toFixed(1)}%, up–down ${calibration.meanErrYPct.toFixed(1)}%`
          : ''
      }, right area ${Math.round(calibration.zoneAccuracy * 100)}% of the time) · ${calibration.viewport.w}×${
        calibration.viewport.h} · ${when}`;
    } else {
      calibSummary.textContent = outdatedCalibration
        ? 'Calibration has changed in this version (it now handles head movement): please calibrate once more.'
        : cameraOn
          ? 'Not calibrated yet.'
          : 'Turn the camera on first.';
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

  // Voice ------------------------------------------------------------
  function syncVoiceCard(): void {
    voiceToggle.checked = settings.voiceFollow;
    autoSlidesToggle.checked = settings.autoSlides;
    paintAutoSlidesHint();
    engineDevice.checked = settings.voiceEngine === 'on-device';
    engineCloud.checked = settings.voiceEngine === 'cloud';
    cloudNote.hidden = settings.voiceEngine !== 'cloud';
    voiceCheck.refresh();
  }
  voiceToggle.addEventListener('change', () => {
    settings = { ...settings, voiceFollow: voiceToggle.checked };
    saveSettings(settings);
    // Turning voice on fetches the speech model right away, so it is ready by the time you present.
    if (settings.voiceFollow) voiceCheck.refresh(true);
  });
  autoSlidesToggle.addEventListener('change', () => {
    settings = { ...settings, autoSlides: autoSlidesToggle.checked };
    saveSettings(settings);
    paintAutoSlidesHint();
  });
  /** Says what automatic slide changes need, and whether this script and deck are ready for them. */
  function paintAutoSlidesHint(): void {
    autoSlidesHint.hidden = !settings.autoSlides;
    if (!settings.autoSlides) return;
    let text: string;
    let tone = 'status';
    if (!deck) {
      text = 'Load your slides in step 3 first. Until then this does nothing.';
      tone = 'status warn';
    } else {
      const parsed = parseScript(scriptText);
      let matched = 0;
      for (let p = 1; p <= deck.pageCount; p++) if (sectionForSlide(parsed, p) !== null) matched++;
      if (matched === 0) {
        text = 'Put “## Slide 1”, “## Slide 2”… headings in your script so it knows which slide each part belongs to.';
        tone = 'status warn';
      } else {
        text = `The slide changes when you start that slide’s part of the script (${matched} of ${deck.pageCount} slides). Needs voice following. Press A while presenting to switch it on or off.`;
      }
    }
    autoSlidesHint.textContent = text;
    autoSlidesHint.className = tone;
  }
  for (const input of [engineDevice, engineCloud]) {
    input.addEventListener('change', () => {
      if (!input.checked) return;
      settings = { ...settings, voiceEngine: input.value === 'cloud' ? 'cloud' : 'on-device' };
      saveSettings(settings);
      cloudNote.hidden = settings.voiceEngine !== 'cloud';
      voiceCheck.stop();
      voiceCheck.refresh();
    });
  }
  syncVoiceCard();

  // Slides -----------------------------------------------------------
  function refreshSlides(): void {
    paintAutoSlidesHint();
    const has = deck !== null;
    pdfRemoveBtn.hidden = !has;
    slidesBox.hidden = !has;
    audBtn.disabled = !has;
    pdfLoadBtn.textContent = has ? 'Replace slides…' : 'Load slides…';
    if (!deck) {
      pdfInfo.textContent = '';
      pdfCheck.textContent = '';
      pdfCheck.className = 'status';
      return;
    }
    const n = deck.pageCount;
    pdfInfo.textContent = `${deck.name} · ${n} slide${n === 1 ? '' : 's'}`;

    const parsed = parseScript(scriptText);
    const marked = parsed.sections.some((sec) => sec.slide !== null || sec.title !== '');
    let matched = 0;
    for (let p = 1; p <= n; p++) if (sectionForSlide(parsed, p) !== null) matched++;
    const beyond = parsed.sections.filter((sec) => sec.slide !== null && sec.slide > n).length;

    let text: string;
    let tone = 'status';
    if (!marked) {
      text = 'Tip: put “## Slide 1”, “## Slide 2”… headings in your script so it jumps with your slides.';
    } else if (beyond > 0) {
      text = `Your script has ${beyond} section${beyond === 1 ? '' : 's'} for slides past the end (the PDF has ${n} pages).`;
      tone = 'status warn';
    } else if (matched === n) {
      text = '✓ Every slide has a matching part in your script.';
    } else {
      text = `${matched} of ${n} slides have a matching part in your script. The script stays put on the others.`;
      tone = 'status warn';
    }
    pdfCheck.textContent = text;
    pdfCheck.className = tone;
  }

  async function drawThumb(): Promise<void> {
    if (!deck) return;
    const d = deck;
    try {
      await d.renderFit(1, pdfThumb, 320, 180);
      pdfThumb.hidden = deck !== d;
    } catch {
      pdfThumb.hidden = true;
    }
  }

  function adoptDeck(next: SlideDeck | null): void {
    const old = deck;
    deck = next;
    old?.destroy();
    pdfThumb.hidden = true;
    refreshSlides();
    void drawThumb();
    void pollAudience();
  }

  /** Open a PDF from a file or from the app itself, keep it for the audience window, and show it. */
  async function openPdf(read: () => Promise<ArrayBuffer>, name: string): Promise<boolean> {
    showNotice(null);
    audStatus.textContent = '';
    pdfInfo.textContent = 'Opening…';
    slidesBox.hidden = false;
    try {
      const data = await read();
      const id = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const next = await SlideDeck.open(data, name, id);
      try {
        await saveDeck({ id, name, data, savedAt: Date.now() });
      } catch {
        showNotice('The slides work here, but this browser would not store them, so the audience window cannot open them (private mode or no space).');
      }
      adoptDeck(next);
      return true;
    } catch (e) {
      showNotice(e instanceof Error ? e.message : 'Could not open that PDF.');
      refreshSlides();
      return false;
    }
  }

  pdfLoadBtn.addEventListener('click', () => pdfInput.click());
  pdfInput.addEventListener('change', async () => {
    const files = Array.from(pdfInput.files ?? []);
    pdfInput.value = '';
    if (!files.length) return;
    const isPptx = (f: File) => /\.pptx$/i.test(f.name) || f.type.includes('presentationml');
    const pdf = files.find((f) => !isPptx(f) && (/\.pdf$/i.test(f.name) || f.type === 'application/pdf'));
    const pptx = files.find(isPptx);
    if (!pdf && !pptx) {
      showNotice('Choose a PDF of your slides and/or a PowerPoint (.pptx) file with your speaker notes.');
      return;
    }
    if ([pdf, pptx].some((f) => f && f.size > MAX_PDF_BYTES)) {
      showNotice('That file is larger than 200 MB. Export it again with smaller images.');
      return;
    }
    // Read the notes first, so a broken .pptx does not leave half an import.
    let notes: PptxNotes | null = null;
    if (pptx) {
      try {
        notes = await readPptxNotes(await pptx.arrayBuffer());
      } catch (e) {
        showNotice(e instanceof Error ? e.message : 'Could not read that PowerPoint file.');
        return;
      }
    }
    if (pdf && !(await openPdf(() => pdf.arrayBuffer(), pdf.name))) return;
    if (notes && pptx) importNotes(notes, pptx.name, !!pdf);
  });

  /** Replace the script with the speaker notes, one "## Slide N" part per slide. Undo puts the old script back. */
  let scriptBeforeNotes: string | null = null;
  function importNotes(notes: PptxNotes, fileName: string, withPdf: boolean): void {
    const pages = deck ? deck.pageCount : null;
    const includeHidden = includeHiddenFor(notes.slides, pages);
    const r = notesToScript(notes.slides, { includeHidden, deckTitle: notes.title || fileName.replace(/\.pptx$/i, '') });
    notesStatus.hidden = false;
    if (!r.hasNotes) {
      notesText.textContent = `${fileName} has no speaker notes, so your script was not changed.`;
      notesStatus.className = 'status notes-status warn';
      notesUndo.hidden = true;
      return;
    }
    scriptBeforeNotes = scriptText;
    scriptText = r.text;
    textarea.value = scriptText;
    saveScript(scriptText);
    showNotice(null);

    const parts = [`Your script now holds the speaker notes from ${fileName}: ${r.slides} slide${r.slides === 1 ? '' : 's'}.`];
    if (r.withoutNotes.length) {
      const list = r.withoutNotes.length > 6 ? `${r.withoutNotes.slice(0, 6).join(', ')}…` : r.withoutNotes.join(', ');
      parts.push(`Slide${r.withoutNotes.length === 1 ? '' : 's'} ${list} had no notes.`);
    }
    const skipped = notes.slides.filter((s) => s.hidden).length;
    if (skipped && !includeHidden) parts.push(`${skipped} skipped slide${skipped === 1 ? ' was' : 's were'} left out.`);
    let tone = 'status notes-status';
    if (pages !== null && pages !== r.slides) {
      parts.push(`The PDF has ${pages} pages but the notes file has ${r.slides} slides: check they are the same deck.`);
      tone += ' warn';
    } else if (!withPdf && !deck) {
      parts.push('Now load the PDF of the same slides for the pictures.');
    }
    notesText.textContent = parts.join(' ');
    notesStatus.className = tone;
    notesUndo.hidden = false;
    refresh();
    refreshSlides();
  }

  notesUndo.addEventListener('click', () => {
    if (scriptBeforeNotes === null) return;
    scriptText = scriptBeforeNotes;
    scriptBeforeNotes = null;
    textarea.value = scriptText;
    saveScript(scriptText);
    notesText.textContent = 'Your previous script is back.';
    notesStatus.className = 'status notes-status';
    notesUndo.hidden = true;
    refresh();
    refreshSlides();
  });

  pdfExampleBtn.addEventListener('click', async () => {
    pdfExampleBtn.disabled = true;
    const ok = await openPdf(async () => {
      const res = await fetch(new URL('example-slides.pdf', document.baseURI));
      if (!res.ok) throw new Error('Could not load the example slides. Check your connection and try again.');
      return res.arrayBuffer();
    }, 'Example slides.pdf');
    pdfExampleBtn.disabled = false;
    if (ok && scriptText !== SAMPLE_SCRIPT) {
      audStatus.textContent = 'Example slides loaded. They match the sample script: use “Use sample script” in step 2.';
    }
  });

  pdfRemoveBtn.addEventListener('click', () => {
    void clearDeck().catch(() => undefined);
    adoptDeck(null);
    audStatus.textContent = '';
  });

  audBtn.addEventListener('click', async () => {
    if (!deck) return;
    audStatus.textContent = 'Opening…';
    const { win, placed } = await openAudienceWindow();
    if (!win) {
      audStatus.textContent = 'Your browser blocked the new window. Allow pop-ups for this site, then try again.';
      return;
    }
    audStatus.textContent = placed
      ? 'Opened on your other screen. Click that window and press F for full screen.'
      : 'Opened. Drag that window onto the projector or second screen, click it and press F for full screen.';
    void pollAudience();
  });

  async function pollAudience(): Promise<void> {
    if (!deck || presenting) return;
    const ok = await link.ping(600);
    audChip.className = `chip ${ok ? 'ok' : 'idle'}`;
    audChip.textContent = ok ? 'Audience window: connected' : 'Audience window: not open';
  }
  window.setInterval(() => {
    if (!setupEl.hidden) void pollAudience();
  }, 2500);

  // A fresh audience window asks for the current slide; before presenting, that is the first one.
  link.on((m) => {
    if (m.type === 'hello' && deck && !presenting) {
      link.send({ type: 'state', deckId: deck.id, page: 1, black: false });
      void pollAudience();
    }
  });

  // Slides saved last time.
  void loadDeck()
    .then((stored) => (stored ? SlideDeck.open(stored.data, stored.name, stored.id) : null))
    .then((d) => {
      if (d) adoptDeck(d);
    })
    .catch(() => undefined);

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
    refreshSlides();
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
    refreshSlides();
  });

  sampleBtn.addEventListener('click', () => {
    scriptText = SAMPLE_SCRIPT;
    textarea.value = scriptText;
    saveScript(scriptText);
    refresh();
    refreshSlides();
  });

  // Calibration ------------------------------------------------------
  forgetCalib.addEventListener('click', () => {
    clearCalibration();
    calibration = null;
    outdatedCalibration = false;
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
          meanErrXPct: outcome.metrics.meanErrXPct,
          meanErrYPct: outcome.metrics.meanErrYPct,
          zoneAccuracy: outcome.metrics.zoneAccuracy,
          rating: outcome.metrics.rating,
          savedAt: Date.now(),
        };
        saveCalibration(calibration);
        outdatedCalibration = false;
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

  async function doRecord(): Promise<void> {
    if (busy || tracker.status !== 'running' || !recConsent.checked) return;
    busy = true;
    showNotice(null);
    refresh();
    const fs = await enterFullscreen();
    setupEl.hidden = true;
    try {
      const rec = await runRecording(tracker, root, {
        quick: urlParams.get('collect') === 'quick',
        person: recPerson.value,
        notes: recNotes.value,
      });
      if (!rec) {
        recStatus.textContent = 'Stopped. Nothing was saved.';
      } else {
        lastRecording = rec;
        const url = URL.createObjectURL(rec.zip);
        recDownload.setAttribute('href', url);
        recDownload.setAttribute('download', rec.fileName);
        recDownload.hidden = false;
        recDownload.click();
        const mb = (rec.zip.size / 1e6).toFixed(1);
        recStatus.textContent =
          rec.framesWithEyes < rec.frames * 0.5
            ? `Recorded ${rec.frames} frames in ${rec.seconds} s, but your eyes were only seen in ${rec.framesWithEyes}. Check the light on your face and record again. (${rec.fileName}, ${mb} MB)`
            : `Saved ${rec.fileName}: ${rec.framesWithEyes} frames with eyes in ${rec.seconds} s (${mb} MB). Thank you! Another session in different light helps most.`;
      }
      if (!fs) showNotice('Full screen was blocked. Recording in a window still works.');
    } catch (e) {
      showNotice(e instanceof Error ? e.message : 'Recording failed.');
    } finally {
      await leaveFullscreen();
      setupEl.hidden = false;
      busy = false;
      refresh();
    }
  }
  void lastRecording;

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

    voiceCheck.stop();
    setupEl.hidden = true;
    presenting = startPresenting(root, {
      tracker,
      model: calibration.model,
      script: parseScript(scriptText),
      deck,
      link,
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
    void pollAudience();
    // Settings changed with hotkeys while presenting (text size, panel speed) should show on the sliders.
    const fresh = buildSettings();
    if (settingsEl instanceof HTMLDetailsElement && fresh instanceof HTMLDetailsElement) fresh.open = settingsEl.open;
    settingsEl.replaceWith(fresh);
    settingsEl = fresh;
    syncVoiceCard();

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
  // Add &fakevoice to drive the speech recogniser and microphone level by hand.
  const params = new URLSearchParams(window.location.search);
  if (params.has('debug')) {
    const hook: Record<string, unknown> = { tracker };
    if (params.has('fakevoice')) {
      const fv = useFakeVoice();
      hook.fake = {
        say: (words: string[], final = false) => fv.engine.say(words, final),
        level: (db: number) => fv.levels.push(db),
        fail: (message: string) => fv.engine.fail(message),
      };
    }
    (window as unknown as { __gp: Record<string, unknown> }).__gp = hook;
  }

  refresh();
  refreshSlides();
}
