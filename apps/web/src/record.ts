/**
 * Training-data recorder (open the app with `?collect`). A full-screen session of about two
 * minutes records, for every camera frame, small grayscale eye crops, the face-tracking numbers
 * and where on the screen the person was looking:
 *
 *  1. Click the dots: 20 dots at random places; you look at each and click it. People look at
 *     what they click, so these are the most reliable labels.
 *  2. Follow the dot: a dot glides along a random path.
 *  3. Move your head: look at a dot while slowly moving your head around.
 *
 * Nothing is uploaded. The result is a .zip the person downloads (see ml/README.md for the format).
 */
import { zipSync, strToU8 } from 'fflate';
import { dotAt, makeDotPath } from '@gazeprompter/core';
import { h, settleViewport, sleep } from './dom';
import { EYE_H, EYE_SPAN, EYE_W, EYES_BYTES } from './eyecrop';
import type { GazeFrame, GazeTracker } from './tracker';

export interface RecordOptions {
  /** Short sessions for tests. */
  quick?: boolean;
  /** Free text: who, lighting, glasses, camera position. */
  person: string;
  notes: string;
}

export interface Recording {
  zip: Blob;
  fileName: string;
  frames: number;
  framesWithEyes: number;
  seconds: number;
}

type Phase = 'click' | 'pursuit' | 'head';

interface FrameRow {
  i: number;
  t: number;
  phase: Phase;
  /** Dot (or the click target) in normalised viewport coordinates, null between dots. */
  target: [number, number] | null;
  /** Which dot or leg this belongs to. */
  item: number;
  status: string;
  features: number[] | null;
  marks: { x: number; y: number }[] | null;
  pose: number[] | null;
  /** Index into eyes.u8 (frame-sized blocks), or -1. */
  eye: number;
  /** True for frames the trainer should use as labelled (set after the session). */
  use: boolean;
}

class Cancelled extends Error {}

/** Random places spread over the whole screen: one per cell of a 5x4 grid, jittered, shuffled. */
function spreadDots(n: number, margin = 0.04): [number, number][] {
  const cols = 5;
  const rows = 4;
  const cells: [number, number][] = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) cells.push([c, r]);
  for (let i = cells.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [cells[i], cells[j]] = [cells[j], cells[i]];
  }
  const span = 1 - 2 * margin;
  return cells.slice(0, n).map(([c, r]) => [
    margin + ((c + 0.15 + 0.7 * Math.random()) / cols) * span,
    margin + ((r + 0.15 + 0.7 * Math.random()) / rows) * span,
  ]);
}

export async function runRecording(tracker: GazeTracker, host: HTMLElement, opts: RecordOptions): Promise<Recording | null> {
  await settleViewport();
  const overlay = h('div', { class: 'calib record' });
  const msg = h('div', { class: 'calib-msg' });
  const count = h('div', { class: 'calib-count' });
  const dot = h('button', { class: 'calib-dot waiting', type: 'button', 'aria-label': 'Dot', hidden: true });
  overlay.append(msg, count, dot, h('div', { class: 'calib-hint' }, 'Esc to stop without saving'));
  host.appendChild(overlay);

  const rows: FrameRow[] = [];
  const eyes: Uint8Array[] = [];
  const clicks = new Map<number, number>();
  let phase: Phase = 'click';
  let target: [number, number] | null = null;
  let item = -1;
  const t0 = performance.now();

  let cancel: (() => void) | null = null;
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => reject(new Cancelled());
  });
  cancelled.catch(() => undefined);
  const race = <T>(p: Promise<T>) => Promise.race([p, cancelled]) as Promise<T>;
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') cancel?.();
  };
  window.addEventListener('keydown', onKey);

  const place = (p: [number, number]) => {
    dot.style.left = `${p[0] * 100}%`;
    dot.style.top = `${p[1] * 100}%`;
  };

  const wasCapturing = tracker.captureEyes;
  tracker.captureEyes = true;
  const off = tracker.on((f: GazeFrame) => {
    let eye = -1;
    if (f.eyes && f.eyes.length === EYES_BYTES) {
      eye = eyes.length;
      eyes.push(f.eyes);
    }
    rows.push({
      i: rows.length,
      t: Math.round((f.t - t0) * 10) / 10,
      phase,
      target: target ? [target[0], target[1]] : null,
      item,
      status: f.status,
      features: f.features,
      marks: f.marks,
      pose: f.pose ?? null,
      eye,
      use: false,
    });
  });

  const quick = !!opts.quick;
  try {
    // ---- 1. Click the dots ----
    overlay.dataset.phase = 'click';
    msg.textContent = 'Look at each dot and click it. Take your time; keep your eyes on the dot as you click.';
    count.textContent = 'Click the dot to begin';
    const dots = spreadDots(quick ? 6 : 20);
    for (let d = 0; d < dots.length; d++) {
      phase = 'click';
      item = d;
      target = dots[d];
      place(target);
      dot.hidden = false;
      dot.className = 'calib-dot waiting';
      if (d > 0) count.textContent = `Dot ${d + 1} of ${dots.length}`;
      await race(waitClick(dot));
      clicks.set(d, performance.now() - t0);
      target = null;
      dot.hidden = true;
      await race(sleep(250));
    }

    // ---- 2. Follow the dot ----
    msg.textContent = 'Now follow the dot with your eyes.';
    count.textContent = '';
    await race(sleep(1200));
    const aspect = window.innerWidth / window.innerHeight;
    const path = makeDotPath(aspect, { points: spreadDots(quick ? 4 : 9, 0.05), pauseMs: 400 });
    phase = 'pursuit';
    overlay.dataset.phase = 'pursuit';
    dot.hidden = false;
    dot.className = 'calib-dot moving';
    const p0 = performance.now();
    await race(
      new Promise<void>((resolve) => {
        const step = () => {
          const t = performance.now() - p0;
          const at = dotAt(path, t);
          target = at.p;
          item = at.leg;
          place(at.p);
          count.textContent = `${Math.max(0, Math.ceil((path.totalMs - t) / 1000))} s`;
          if (t >= path.totalMs || !overlay.isConnected) {
            resolve();
            return;
          }
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    );
    target = null;
    dot.hidden = true;

    // ---- 3. Move your head ----
    const headDots = spreadDots(quick ? 1 : 3, 0.15);
    for (let k = 0; k < headDots.length; k++) {
      phase = 'head';
      overlay.dataset.phase = 'record-head';
      item = k;
      msg.textContent = 'Keep looking at the dot and slowly move your head around: left, right, up, down, closer, further.';
      count.textContent = `Move your head · ${k + 1} of ${headDots.length}`;
      place(headDots[k]);
      dot.hidden = false;
      dot.className = 'calib-dot';
      target = headDots[k];
      await race(sleep(quick ? 2500 : 6000));
      target = null;
      dot.hidden = true;
      await race(sleep(300));
    }
  } catch (e) {
    if (e instanceof Cancelled) return null;
    throw e;
  } finally {
    off();
    tracker.captureEyes = wasCapturing;
    window.removeEventListener('keydown', onKey);
    overlay.remove();
  }

  // Which frames carry a trustworthy label.
  for (const r of rows) {
    if (r.eye < 0 || r.status !== 'ok') continue;
    if (r.phase === 'click') {
      const c = clicks.get(r.item);
      r.use = c !== undefined && r.t >= c - 700 && r.t <= c + 50;
    } else if (r.phase === 'pursuit') {
      r.use = r.target !== null;
    } else {
      // Head: skip the first moments while the eyes find the dot.
      const first = rows.find((x) => x.phase === 'head' && x.item === r.item);
      r.use = r.target !== null && !!first && r.t - first.t > 600;
    }
  }

  const eyeBlob = new Uint8Array(eyes.length * EYES_BYTES);
  eyes.forEach((e, k) => eyeBlob.set(e, k * EYES_BYTES));
  const created = new Date();
  const seconds = Math.round((performance.now() - t0) / 1000);
  const meta = {
    format: 'gazeprompter-recording',
    version: 1,
    app: 'GazePrompter',
    createdAt: created.toISOString(),
    person: opts.person.trim(),
    notes: opts.notes.trim(),
    seconds,
    viewport: { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio },
    screen: { w: window.screen.width, h: window.screen.height },
    camera: { w: tracker.video.videoWidth, h: tracker.video.videoHeight },
    eyeCrop: { w: EYE_W, h: EYE_H, span: EYE_SPAN, channels: 1, order: ['right', 'left'], file: 'eyes.u8' },
    features: ['ex', 'ey', 'vr', 'bx', 'by', 'yaw', 'pitch', 'fx', 'fy', 'scale'],
    marks: ['rightIris', 'leftIris', 'rightOuter', 'rightInner', 'leftInner', 'leftOuter'],
    frames: rows.length,
    framesWithEyes: eyes.length,
    labelled: rows.filter((r) => r.use).length,
    clicks: Object.fromEntries(clicks),
  };
  const round = (v: number) => Math.round(v * 1e5) / 1e5;
  const jsonl = rows
    .map((r) =>
      JSON.stringify({
        ...r,
        target: r.target?.map(round) ?? null,
        features: r.features?.map(round) ?? null,
        marks: r.marks?.map((m) => [round(m.x), round(m.y)]) ?? null,
        pose: r.pose?.map(round) ?? null,
      }),
    )
    .join('\n');
  const zip = zipSync({
    'session.json': strToU8(JSON.stringify(meta, null, 2)),
    'frames.jsonl': strToU8(jsonl),
    'eyes.u8': [eyeBlob, { level: 6 }],
  });
  const stamp = created.toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
  const who = opts.person.trim().replace(/[^A-Za-z0-9]+/g, '').slice(0, 12);
  return {
    zip: new Blob([zip], { type: 'application/zip' }),
    fileName: `gazeprompter-data-${who ? `${who}-` : ''}${stamp}.zip`,
    frames: rows.length,
    framesWithEyes: eyes.length,
    seconds,
  };
}

function waitClick(el: HTMLElement): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      el.removeEventListener('click', done);
      resolve();
    };
    el.addEventListener('click', done);
  });
}
