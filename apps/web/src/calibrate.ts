/**
 * Full-screen calibration, about 40 seconds and one click:
 *
 *  1. Follow the dot: a dot glides around the screen, out to the edges, and you follow it with
 *     your eyes. Hundreds of samples everywhere, including the edge areas.
 *  2. Point your nose at 5 dots. This moves your head while you look at known places, so the
 *     model learns that turning your head is not looking somewhere else, and it also learns
 *     head pointing (an alternative way to move the panel).
 *  3. Accuracy check: one dot in the middle of each of the 9 screen areas.
 *
 * The result screen shows the error per area and split into left-right and up-down.
 */
import {
  CALIBRATION,
  chooseLag,
  dotAt,
  dropSaccades,
  evaluateValidation,
  fitCalibration,
  makeDotPath,
  predict,
  pursuitSamples,
  type CalibrationModel,
  type CalibrationSample,
  type PursuitFrame,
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
class TooFew extends Error {}

type Verdict = 'use' | 'redo' | 'cancel';
type Phase = 'intro' | 'pursuit' | 'head' | 'check' | 'fitting' | 'result';

export async function runCalibration(tracker: GazeTracker, host: HTMLElement): Promise<CalibrationOutcome | null> {
  await settleViewport();

  const overlay = h('div', { class: 'calib' });
  host.appendChild(overlay);

  let cancelFn: (() => void) | null = null;
  const cancelled = new Promise<never>((_, reject) => {
    cancelFn = () => reject(new Cancelled());
  });
  cancelled.catch(() => undefined); // each await below races it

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

interface Ui {
  overlay: HTMLElement;
  msg: HTMLElement;
  count: HTMLElement;
  dot: HTMLElement;
  phase(p: Phase): void;
  place(p: [number, number]): void;
}

function makeUi(overlay: HTMLElement): Ui {
  const msg = h('div', { class: 'calib-msg' });
  const count = h('div', { class: 'calib-count' });
  const hint = h('div', { class: 'calib-hint' }, 'Esc to cancel');
  const dot = h('button', { class: 'calib-dot', type: 'button', 'aria-label': 'Calibration dot', hidden: true });
  overlay.replaceChildren(msg, count, dot, hint);
  return {
    overlay,
    msg,
    count,
    dot,
    phase(p) {
      overlay.dataset.phase = p;
    },
    place([x, y]) {
      dot.style.left = `${x * 100}%`;
      dot.style.top = `${y * 100}%`;
    },
  };
}

async function attempt(
  tracker: GazeTracker,
  overlay: HTMLElement,
  race: Race,
): Promise<{ verdict: Verdict; result: CalibrationOutcome }> {
  const ui = makeUi(overlay);
  const viewport = { w: window.innerWidth, h: window.innerHeight };
  const aspect = viewport.w / viewport.h;
  const path = makeDotPath(aspect);

  try {
    // 1. Follow the dot.
    ui.phase('intro');
    ui.place(dotAt(path, 0).p);
    ui.dot.hidden = false;
    ui.dot.className = 'calib-dot waiting';
    ui.msg.textContent = 'Follow the dot with your eyes as it moves. Keep your head fairly still.';
    ui.count.textContent = 'Click the dot or press Space to start';
    await race(clickOrSpace(ui.dot));

    ui.phase('pursuit');
    ui.dot.className = 'calib-dot moving';
    ui.msg.textContent = 'Follow the dot';
    const frames = await race(followDot(tracker, ui, path));
    const clean = dropSaccades(frames, path);
    if (clean.length < CALIBRATION.minPursuitSamples) throw new TooFew();

    // 2. Point your nose at the dots.
    ui.phase('head');
    ui.dot.hidden = true;
    ui.msg.textContent = 'Now point your nose at each dot, like a pointer, and keep looking at it.';
    ui.count.textContent = '';
    await race(sleep(2200));
    const head: CalibrationSample[] = [];
    const hp = CALIBRATION.headPoints;
    for (let i = 0; i < hp.length; i++) {
      ui.count.textContent = `Point your nose · ${i + 1} of ${hp.length}`;
      head.push(...(await holdDot(tracker, ui, hp[i], 200 + i, race, CALIBRATION.headCollectMs, CALIBRATION.headDiscardMs)));
    }

    // Fit.
    ui.phase('fitting');
    ui.dot.hidden = true;
    ui.msg.textContent = 'Working out your eye model…';
    ui.count.textContent = '';
    await race(sleep(50));
    const lag = chooseLag(clean, path, (s) => {
      const m = fitCalibration(s, { aspect, designs: ['linear'], lambdas: [0.01] });
      return (f) => predict(m, f);
    });
    let model: CalibrationModel;
    try {
      model = fitCalibration(pursuitSamples(clean, path, lag), { aspect, headSamples: head });
    } catch (e) {
      return race(showFailure(overlay, e instanceof Error ? e.message : 'Calibration failed.'));
    }

    // 3. Accuracy check.
    ui.phase('check');
    ui.msg.textContent = 'Face the screen normally again. Look at each dot.';
    ui.count.textContent = '';
    await race(sleep(1500));
    const val: CalibrationSample[] = [];
    const vp = CALIBRATION.validationPoints;
    for (let i = 0; i < vp.length; i++) {
      ui.count.textContent = `Accuracy check · ${i + 1} of ${vp.length}`;
      val.push(...(await holdDot(tracker, ui, vp[i], 100 + i, race, CALIBRATION.collectMs, CALIBRATION.discardMs)));
    }

    const metrics = evaluateValidation(model, val, viewport);
    const result: CalibrationOutcome = { model, metrics, viewport };
    ui.phase('result');
    const verdict = await race(showResults(overlay, result));
    return { verdict, result };
  } catch (e) {
    if (e instanceof TooFew) {
      return race(
        showFailure(overlay, "I couldn't see your eyes clearly while the dot moved. Face the screen with light on your face, then try again."),
      );
    }
    throw e;
  }
}

function clickOrSpace(target: HTMLElement): Promise<void> {
  return new Promise<void>((resolve) => {
    const done = () => {
      target.removeEventListener('click', done);
      window.removeEventListener('keydown', onSpace);
      resolve();
    };
    const onSpace = (e: KeyboardEvent) => {
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        done();
      }
    };
    target.addEventListener('click', done);
    window.addEventListener('keydown', onSpace);
    target.focus({ preventScroll: true });
  });
}

/** Move the dot along the path and collect every good frame, timed from the start of the path. */
function followDot(tracker: GazeTracker, ui: Ui, path: ReturnType<typeof makeDotPath>): Promise<PursuitFrame[]> {
  return new Promise((resolve) => {
    const frames: PursuitFrame[] = [];
    const t0 = performance.now();
    const off = tracker.on((f) => {
      const t = f.t - t0;
      if (t < 0 || t > path.totalMs) return;
      if (f.status === 'ok' && f.features) frames.push({ t, features: f.features });
    });
    let raf = 0;
    const step = () => {
      const t = performance.now() - t0;
      ui.place(dotAt(path, t).p);
      ui.count.textContent = `${Math.max(0, Math.ceil((path.totalMs - t) / 1000))} s`;
      if (t >= path.totalMs + 80 || !ui.overlay.isConnected) {
        off();
        resolve(frames);
        return;
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    void raf;
  });
}

/** Show a still dot, collect samples after the eyes (or head) have arrived. Repeats if the face was not seen. */
async function holdDot(
  tracker: GazeTracker,
  ui: Ui,
  point: [number, number],
  group: number,
  race: Race,
  collectMs: number,
  discardMs: number,
): Promise<CalibrationSample[]> {
  const prompt = ui.msg.textContent;
  for (;;) {
    ui.place(point);
    ui.dot.hidden = false;
    ui.dot.style.setProperty('--collect-ms', `${collectMs}ms`);
    // Restart the shrink animation.
    ui.dot.className = 'calib-dot';
    void ui.dot.offsetWidth;
    ui.dot.className = 'calib-dot collecting';

    const samples: CalibrationSample[] = [];
    const t0 = performance.now();
    const off = tracker.on((f) => {
      const dt = f.t - t0;
      if (dt < discardMs || dt > collectMs) return;
      if (f.status === 'ok' && f.features) samples.push({ features: f.features, target: point, group });
    });
    try {
      await race(sleep(collectMs + 60));
    } finally {
      off();
    }
    if (samples.length >= CALIBRATION.minSamples) {
      ui.msg.textContent = prompt;
      return samples;
    }
    ui.msg.textContent = "I couldn't see your eyes clearly. Face the camera with light on your face; this dot will repeat.";
    ui.dot.className = 'calib-dot retry';
    await race(sleep(1800));
    ui.msg.textContent = prompt;
  }
}

const RATING_TEXT: Record<ValidationMetrics['rating'], { title: string; body: string }> = {
  good: { title: 'Accuracy: good', body: 'The script should follow your gaze reliably.' },
  ok: {
    title: 'Accuracy: okay',
    body: 'Usable. Press G while presenting to re-centre if the panel drifts, or redo this with more light on your face.',
  },
  poor: {
    title: 'Accuracy: low',
    body: 'Try again with light on your face (not behind you), the camera at eye level, about 50 to 60 cm away. Or switch Settings → “Move the panel with” to your head.',
  },
};

/** One line of advice based on which direction is worse. */
function directionAdvice(m: ValidationMetrics): string {
  if (m.meanErrYPct > m.meanErrXPct * 1.5 && m.meanErrYPct > 6) {
    return 'Up–down is the weaker direction. Raise the camera to eye level and light your face from the front; eyelids hide vertical eye movement.';
  }
  if (m.meanErrXPct > m.meanErrYPct * 1.5 && m.meanErrXPct > 6) {
    return 'Left–right is the weaker direction. Sit centred in front of the camera, with both eyes evenly lit.';
  }
  return '';
}

function showResults(overlay: HTMLElement, outcome: CalibrationOutcome): Promise<Verdict> {
  const { metrics, viewport, model } = outcome;
  const text = RATING_TEXT[metrics.rating];
  const W = viewport.w;
  const H = viewport.h;

  // Each of the 9 areas, coloured by how often it was recognised; ring = where you looked, cross = estimate.
  const svg = svgEl('svg', { class: 'calib-svg', viewBox: `0 0 ${W} ${H}` });
  for (const p of metrics.perPoint) {
    const col = Math.min(2, Math.floor(p.target[0] * 3));
    const row = Math.min(2, Math.floor(p.target[1] * 3));
    const tone = p.zoneHit >= 0.8 ? 'good' : p.zoneHit >= 0.5 ? 'ok' : 'poor';
    svg.append(
      svgEl('rect', { x: (col * W) / 3 + 3, y: (row * H) / 3 + 3, width: W / 3 - 6, height: H / 3 - 6, rx: 10, class: `calib-zone ${tone}` }),
    );
    const label = svgEl('text', { x: (col * W) / 3 + 14, y: (row * H) / 3 + 30, class: 'calib-zone-label' });
    label.textContent = `${Math.round(p.zoneHit * 100)}%`;
    svg.append(label);
  }
  for (const p of metrics.perPoint) {
    const tx = p.target[0] * W;
    const ty = p.target[1] * H;
    const px = Math.min(Math.max(p.predicted[0], -0.05), 1.05) * W;
    const py = Math.min(Math.max(p.predicted[1], -0.05), 1.05) * H;
    svg.append(
      svgEl('line', { x1: tx, y1: ty, x2: px, y2: py, class: 'calib-link' }),
      svgEl('circle', { cx: tx, cy: ty, r: 16, class: 'calib-target' }),
      svgEl('path', { d: `M${px - 10} ${py - 10}L${px + 10} ${py + 10}M${px + 10} ${py - 10}L${px - 10} ${py + 10}`, class: 'calib-pred' }),
    );
  }

  const advice = directionAdvice(metrics);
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
        `Typical error: ${metrics.meanErrorPctWidth.toFixed(1)}% of screen width (about ${Math.round(metrics.meanErrorPx)} px). `,
        `Left–right ${metrics.meanErrXPct.toFixed(1)}% · up–down ${metrics.meanErrYPct.toFixed(1)}%. `,
        `The right area was recognised ${Math.round(metrics.zoneAccuracy * 100)}% of the time.`,
      ),
      advice ? h('p', { class: 'calib-advice' }, advice) : null,
      h('p', null, text.body),
      model.head ? h('p', { class: 'calib-legend' }, 'Head pointing is also set up (Settings → Move the panel with).') : null,
      h('p', { class: 'calib-legend' }, 'Each area shows how often it was recognised. Ring = where you looked, cross = the estimate.'),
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
