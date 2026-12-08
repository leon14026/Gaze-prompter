/**
 * Tunable thresholds. Everything that needs hands-on tuning lives here.
 */

/** User-facing settings (persisted by the web app). */
export interface PrompterSettings {
  /** Script font size in px. */
  fontSize: number;
  /** Panel width as a fraction of the viewport width. */
  panelWidth: number;
  /** Panel height as a fraction of the viewport height. */
  panelHeight: number;
  /** Panel background opacity, 0.3 - 1. */
  panelOpacity: number;
  /** How long a look at a new zone must be held before the panel moves (ms), counted from when the eyes settle. */
  dwellMs: number;
  /** After the panel moves, how long it ignores new looks elsewhere (ms). Stops it chasing your eyes. */
  moveCooldownMs: number;
  /** Scroll the script automatically when you read near the bottom of the panel. */
  gazeScroll: boolean;
  /** Draw the estimated gaze point (debugging aid). */
  showGazeDot: boolean;
  /** Show the small status readout. */
  showHud: boolean;
  /** What moves the panel: where your eyes look, or where your head points. */
  pointer: 'eyes' | 'head';
  /** Scroll the script by following your voice instead of your gaze. */
  voiceFollow: boolean;
  /** With voice following and slides: change the slide when you start the next slide's part of the script. */
  autoSlides: boolean;
  /** 'on-device' keeps audio on this computer. 'cloud' uses the browser maker's speech service. */
  voiceEngine: 'on-device' | 'cloud';
  /** Where the word you are saying sits in the panel (fraction from the top). */
  readingLine: number;
  /** Quiet for this long and the script stops (ms). */
  stopDelayMs: number;
  /** How readily the script jumps or moves on weak evidence. */
  followSensitivity: 'low' | 'medium' | 'high';
  /** Dim the words you have already said. */
  dimSpoken: boolean;
}

export const DEFAULT_SETTINGS: PrompterSettings = {
  fontSize: 34,
  panelWidth: 0.38,
  panelHeight: 0.46,
  panelOpacity: 0.86,
  dwellMs: 200,
  moveCooldownMs: 600,
  gazeScroll: true,
  showGazeDot: false,
  showHud: true,
  pointer: 'eyes',
  voiceFollow: false,
  autoSlides: false,
  voiceEngine: 'on-device',
  readingLine: 0.33,
  stopDelayMs: 300,
  followSensitivity: 'medium',
  dimSpoken: true,
};

export const SETTING_LIMITS = {
  fontSize: { min: 18, max: 72 },
  panelWidth: { min: 0.25, max: 0.7 },
  panelHeight: { min: 0.25, max: 0.8 },
  panelOpacity: { min: 0.3, max: 1 },
  dwellMs: { min: 100, max: 1500 },
  moveCooldownMs: { min: 200, max: 2000 },
  readingLine: { min: 0.2, max: 0.5 },
  stopDelayMs: { min: 200, max: 800 },
} as const;

/** Merge possibly-partial/untrusted stored settings into a valid settings object. */
export function sanitizeSettings(input: unknown): PrompterSettings {
  const out: PrompterSettings = { ...DEFAULT_SETTINGS };
  if (!input || typeof input !== 'object') return out;
  const src = input as Record<string, unknown>;
  for (const key of Object.keys(SETTING_LIMITS) as (keyof typeof SETTING_LIMITS)[]) {
    const v = src[key];
    if (typeof v === 'number' && Number.isFinite(v)) {
      const { min, max } = SETTING_LIMITS[key];
      out[key] = Math.min(max, Math.max(min, v));
    }
  }
  for (const key of ['gazeScroll', 'showGazeDot', 'showHud', 'voiceFollow', 'autoSlides', 'dimSpoken'] as const) {
    if (typeof src[key] === 'boolean') out[key] = src[key] as boolean;
  }
  if (src.voiceEngine === 'on-device' || src.voiceEngine === 'cloud') out.voiceEngine = src.voiceEngine;
  if (src.pointer === 'eyes' || src.pointer === 'head') out.pointer = src.pointer;
  if (src.followSensitivity === 'low' || src.followSensitivity === 'medium' || src.followSensitivity === 'high') {
    out.followSensitivity = src.followSensitivity;
  }
  return out;
}

/** Automatic slide changes by voice. A wrong guess is seen by the audience, so it must be confirmed. */
export const AUTO_SLIDE = {
  /** Going forward: change once this many words of the new part have been said... */
  forwardWords: 2,
  /** ...or once the speaker is still in it after this long (ms), for very short parts. */
  forwardConfirmMs: 400,
  /** Going back is rare, so it needs more evidence. */
  backWords: 4,
  backConfirmMs: 1000,
  /** After you press a slide key yourself, voice does not change the slide for this long (ms). */
  graceMs: 3000,
} as const;

/** Gaze pipeline constants. */
export const GAZE = {
  /** One-Euro filter on the gaze point (px). Lower minCutoff = smoother but laggier. */
  filter: { minCutoff: 0.8, beta: 0.004, dCutoff: 1.0 },
  /** Fixation (I-DT) detector. Dispersion is a fraction of viewport width. */
  fixation: { minDurationMs: 140, dispersionFrac: 0.05, maxWindowMs: 1500 },
  /** Face considered lost after this long without a usable sample. */
  faceLostMs: 400,
  /** Blink detection thresholds. */
  blink: { eyeOpenRatio: 0.1, blendshape: 0.55 },
  /** Advisory distance thresholds (inter-ocular distance / image width). */
  distance: { tooFar: 0.11, tooClose: 0.4 },
} as const;

/** Calibration protocol. */
export const CALIBRATION = {
  /** 3x3 grid, as fractions of the viewport. Snake order keeps eye travel short. */
  gridMargin: 0.1,
  /** Accuracy check: the middle of each of the 9 screen areas, so every area gets a score. */
  validationPoints: [
    [1 / 6, 1 / 6], [0.5, 1 / 6], [5 / 6, 1 / 6],
    [5 / 6, 0.5], [0.5, 0.5], [1 / 6, 0.5],
    [1 / 6, 5 / 6], [0.5, 5 / 6], [5 / 6, 5 / 6],
  ] as [number, number][],
  /** "Point your nose at the dot": centre, left, right, up, down. */
  headPoints: [
    [0.5, 0.5], [0.1, 0.5], [0.9, 0.5], [0.5, 0.12], [0.5, 0.88],
  ] as [number, number][],
  /** Time at each accuracy-check dot, and how much of the start to ignore (eyes travelling). */
  collectMs: 1300,
  discardMs: 500,
  /** Time at each nose-pointing dot (the head moves slower than the eyes). */
  headCollectMs: 1700,
  headDiscardMs: 750,
  /** Minimum usable samples at a point, or it is repeated. */
  minSamples: 10,
  /** Minimum usable samples from the moving dot. */
  minPursuitSamples: 120,
  /** Error (as % of viewport width) thresholds for the accuracy rating. */
  goodPct: 7,
  okPct: 12,
} as const;

/** "Follow the dot" calibration. */
export const PURSUIT = {
  /** How close to the screen edges the dot goes (fraction of the viewport). */
  margin: 0.05,
  /** Dot speed in screen widths per second (about 9 degrees/s on a laptop at arm's length). */
  speedWidthsPerSec: 0.3,
  /** Pause at each turn (ms). */
  pauseMs: 550,
  /** Ignore the start of each leg while the eyes catch up (ms). */
  settleMs: 250,
  /** Eye speed above this many times the typical speed counts as a jump. */
  saccadeFactor: 4,
  saccadeFloor: 0.004,
  /** Candidate delays between the dot and the eyes (ms). */
  lags: [0, 33, 67, 100, 133, 167, 200],
} as const;

/** Live drift correction while presenting. */
export const DRIFT = {
  /** Observations further off than this (fraction of width) are ignored as not believable. */
  maxResidual: 0.25,
  /** A re-centre can fix up to this much. */
  maxSnap: 0.35,
  /** Largest total horizontal offset (vertical may be 1.5x this). */
  maxOffset: 0.25,
  /** Per-frame weight while you speak the highlighted word (about 1.5 s to settle at 30 fps). */
  voiceWeight: 0.02,
  /**
   * Voice only teaches when your gaze is already near the word: within this distance (fraction of
   * width). Talking while you look at the audience or the slides must not drag the estimate onto the panel.
   */
  voiceMaxResidual: 0.12,
  /** Per-frame weight while you read inside the panel, without voice. */
  readWeight: 0.006,
  /** Weight of a click on a word. */
  clickWeight: 0.6,
  /** Re-centre (G): wait, then collect for this long (ms). */
  recenterWaitMs: 350,
  recenterCollectMs: 900,
} as const;

/** Placement engine. */
export const PLACEMENT = {
  /** Extra margin around the panel in which gaze still counts as "reading" (px). */
  panelMarginPx: 40,
  /** A candidate zone is forgotten if no fixation confirms it for this long (ms). */
  candidateStaleMs: 450,
  /** Gap kept between the panel and the viewport edge (px). */
  edgeGapPx: 16,
} as const;

/** Gaze-driven scrolling. */
export const SCROLL = {
  /** Reading below this fraction of the panel height starts a scroll. */
  triggerFraction: 0.68,
  /** ...if held this long (ms). */
  holdMs: 450,
  /** The line you were reading is brought to this fraction of the panel. */
  targetFraction: 0.3,
  cooldownMs: 800,
} as const;
