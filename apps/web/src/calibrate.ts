/**
 * Full-screen calibration: 9 training dots, then 4 validation dots at other
 * positions. For each dot you click it (so we know you're looking at it) and we
 * collect ~1 s of eye samples. Validation tells you how accurate the result is.
 */
import {
  CALIBRATION,
  calibrationGrid,
  evaluateValidation,
  fitCalibration,
  type CalibrationModel,
  type CalibrationSample,
  type ValidationMetrics,
} from '@gazeprompter/core';
import { h, svgEl, settleViewport, sleep } from './dom';
import type { GazeTracker } from './tracker';

export interface CalibrationOutcome {
  model: CalibrationModel;
  metrics: ValidationMetrics;
  viewport: { w: number; h: number };
}

class Cancelled extends Error {}

type Verdict = 'use' | 'redo' | 'cancel';

export async function runCalibration(tracker: GazeTracker, host: HTMLElement): Promise<CalibrationOutcome | null> {
  await settleViewport();

  const overlay = h('div', { class: 'calib' });
  host.appendChild(overlay);

  let cancelFn: (() => void) | null = null;
  const cancelled = new Promise<never>((_, reject) => {
    cancelFn = () => reject(new Cancelled());
  });
  cancelled.catch(() => undefined); // avoid unhandled-rejection noise; each await below races it

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') cancelFn?.();
  };
  const onFs = () => {
    if (!document.fullscreenElement) cancelFn?.();
  };
  window.addEventListener('keydown', onKey);
  document.addEventListener('fullscreenchange', onFs);

  const race = <T>(p: Promise<T>) => Promise.race([p, cancelled]) as Promise<T>;

  try {
    for (;;) {
      const outcome = await attempt(tracker, overlay, race);
      if (outcome.verdict === 'use') return outcome.result;
      if (outcome.verdict === 'cancel') return null;
      // 'redo': go round again
    }
  } catch (e) {
    if (e instanceof Cancelled) return null;
    throw e;
  } finally {
    window.removeEventListener('keydown', onKey);
    document.removeEventListener('fullscreenchange', onFs);
    overlay.remove();
  }
}

type Race = <T>(p: Promise<T>) => Promise<T>;

async function attempt(
  tracker: GazeTracker,
  overlay: HTMLElement,
  race: Race,
): Promise<{ verdict: Verdict; result: CalibrationOutcome }> {
  const grid = calibrationGrid();
  const msg = h('div', { class: 'calib-msg' });
  const count = h('div', { class: 'calib-count' });
  const hint = h('div', { class: 'calib-hint' }, 'Esc to cancel');
  overlay.replaceChildren(msg, count, hint);

  const train: CalibrationSample[] = [];
  for (let i = 0; i < grid.length; i++) {
    count.textContent = `Point ${i + 1} of ${grid.length}`;
    const samples = await collectPoint(tracker, overlay, msg, grid[i], i, race);
    train.push(...samples);
  }

  const viewport = { w: window.innerWidth, h: window.innerHeight };
  const aspect = viewport.w / viewport.h;

  msg.textContent = 'Working out your eye model…';
  await race(sleep(50));
  let model: CalibrationModel;
  try {
    model = fitCalibration(train, { aspect });
  } catch (e) {
    return race(showFailure(overlay, e instanceof Error ? e.message : 'Calibration failed.'));
  }

  const val: CalibrationSample[] = [];
  const points = CALIBRATION.validationPoints;
  for (let i = 0; i < points.length; i++) {
    count.textContent = `Accuracy check ${i + 1} of ${points.length}`;
    const samples = await collectPoint(tracker, overlay, msg, points[i], 100 + i, race, 'Accuracy check: look at the dot and click it');
    val.push(...samples);
  }

  const metrics = evaluateValidation(model, val, viewport);
  const result: CalibrationOutcome = { model, metrics, viewport };
  const verdict = await race(showResults(overlay, result));
  return { verdict, result };
}

/** Show one dot, wait for a click, collect samples for a moment. Repeats if the eyes weren't visible. */
async function collectPoint(
  tracker: GazeTracker,
  overlay: HTMLElement,
  msg: HTMLElement,
  point: [number, number],
  group: number,
  race: Race,
  prompt = 'Look at the dot, then click it',
): Promise<CalibrationSample[]> {
  const dot = h('button', {
    class: 'calib-dot',
    type: 'button',
    'aria-label': 'Calibration point',
    style: { left: `${point[0] * 100}%`, top: `${point[1] * 100}%` },
  });
  overlay.appendChild(dot);

  try {
    for (;;) {
      dot.className = 'calib-dot waiting';
      dot.style.removeProperty('--collect-ms');
      msg.textContent = prompt;

      await race(
        new Promise<void>((resolve) => {
          const done = () => {
            dot.removeEventListener('click', done);
            window.removeEventListener('keydown', onSpace);
            resolve();
          };
          const onSpace = (e: KeyboardEvent) => {
            if (e.key === ' ' || e.key === 'Enter') {
              e.preventDefault();
              done();
            }
          };
          dot.addEventListener('click', done);
          window.addEventListener('keydown', onSpace);
          dot.focus({ preventScroll: true });
        }),
      );

      dot.style.setProperty('--collect-ms', `${CALIBRATION.collectMs}ms`);
      dot.className = 'calib-dot collecting';
      msg.textContent = 'Keep looking at the dot…';

      const samples: CalibrationSample[] = [];
      const t0 = performance.now();
      const off = tracker.on((f) => {
        const dt = f.t - t0;
        if (dt < CALIBRATION.discardMs || dt > CALIBRATION.collectMs) return;
        if (f.status === 'ok' && f.features) samples.push({ features: f.features, target: point, group });
      });
      try {
        await race(sleep(CALIBRATION.collectMs + 60));
      } finally {
        off();
      }

      if (samples.length >= CALIBRATION.minSamples) return samples;

      msg.textContent =
        "I couldn't see your eyes clearly. Face the screen with good light on your face, then try this dot again.";
      dot.className = 'calib-dot retry';
      await race(sleep(1800));
    }
  } finally {
    dot.remove();
  }
}

const RATING_TEXT: Record<ValidationMetrics['rating'], { title: string; body: string }> = {
  good: { title: 'Accuracy: good', body: 'The script should follow your gaze reliably.' },
  ok: {
    title: 'Accuracy: okay',
    body: 'Usable. If the panel moves when it should not, redo the calibration, sitting still.',
  },
  poor: {
    title: 'Accuracy: low',
    body: 'Try again with light on your face (not behind you), the camera at eye level, about 50 to 60 cm away, and your head still.',
  },
};

function showResults(overlay: HTMLElement, outcome: CalibrationOutcome): Promise<Verdict> {
  const { metrics, viewport } = outcome;
  const text = RATING_TEXT[metrics.rating];

  // Visualise the check: green ring = where you were asked to look, orange cross = where we think you looked.
  const svg = svgEl('svg', { class: 'calib-svg', viewBox: `0 0 ${viewport.w} ${viewport.h}` });
  for (const p of metrics.perPoint) {
    const tx = p.target[0] * viewport.w;
    const ty = p.target[1] * viewport.h;
    const px = Math.min(Math.max(p.predicted[0], -0.05), 1.05) * viewport.w;
    const py = Math.min(Math.max(p.predicted[1], -0.05), 1.05) * viewport.h;
    svg.append(
      svgEl('line', { x1: tx, y1: ty, x2: px, y2: py, class: 'calib-link' }),
      svgEl('circle', { cx: tx, cy: ty, r: 16, class: 'calib-target' }),
      svgEl('path', { d: `M${px - 10} ${py - 10}L${px + 10} ${py + 10}M${px + 10} ${py - 10}L${px - 10} ${py + 10}`, class: 'calib-pred' }),
    );
  }

  return new Promise<Verdict>((resolve) => {
    const finish = (v: Verdict) => resolve(v);
    const useLabel = metrics.rating === 'poor' ? 'Use anyway' : 'Use this calibration';
    const card = h(
      'div',
      { class: `calib-card rating-${metrics.rating}` },
      h('h2', null, text.title),
      h(
        'p',
        { class: 'calib-stats' },
        `Typical error: about ${Math.round(metrics.meanErrorPx)} px (${metrics.meanErrorPctWidth.toFixed(1)}% of screen width). `,
        `The right screen area was identified ${Math.round(metrics.zoneAccuracy * 100)}% of the time.`,
      ),
      h('p', null, text.body),
      h('p', { class: 'calib-legend' }, 'Green ring = where you looked. Orange cross = where it thinks you looked.'),
      h(
        'div',
        { class: 'calib-actions' },
        h('button', { class: 'btn primary', type: 'button', onClick: () => finish('use') }, useLabel),
        h('button', { class: 'btn', type: 'button', onClick: () => finish('redo') }, 'Redo'),
        h('button', { class: 'btn ghost', type: 'button', onClick: () => finish('cancel') }, 'Cancel'),
      ),
    );
    overlay.replaceChildren(svg, card);
  });
}

function showFailure(overlay: HTMLElement, reason: string): Promise<{ verdict: Verdict; result: CalibrationOutcome }> {
  return new Promise((resolve) => {
    const fake = null as unknown as CalibrationOutcome;
    const card = h(
      'div',
      { class: 'calib-card rating-poor' },
      h('h2', null, "That didn't work"),
      h('p', null, reason),
      h('p', null, 'Make sure your face is well lit and visible to the camera for the whole calibration.'),
      h(
        'div',
        { class: 'calib-actions' },
        h('button', { class: 'btn primary', type: 'button', onClick: () => resolve({ verdict: 'redo', result: fake }) }, 'Try again'),
        h('button', { class: 'btn ghost', type: 'button', onClick: () => resolve({ verdict: 'cancel', result: fake }) }, 'Cancel'),
      ),
    );
    overlay.replaceChildren(card);
  });
}
