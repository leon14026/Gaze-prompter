/**
 * "Follow the dot" calibration: a dot glides around the screen (pausing at turns) and the eyes
 * follow it. That gives hundreds of samples all over the screen, right out to the edges, in about
 * 15 seconds, instead of a few dozen at nine clicked dots.
 *
 * Eyes trail a moving target slightly, and the camera pipeline adds its own delay, so the
 * target for a frame is where the dot was `lag` ms earlier; `chooseLag` finds that delay.
 * Catch-up jumps (saccades) and the first moments of each stretch are dropped.
 */
import { F } from './features';
import { median } from '../geometry';
import { PURSUIT } from '../config';
import type { CalibrationSample } from './calibration';

export interface PathLeg {
  /** Start and end, normalised viewport coordinates. */
  from: [number, number];
  to: [number, number];
  /** Leg start time and duration (ms, from the start of the path). A pause has from == to. */
  t0: number;
  ms: number;
  pause: boolean;
}

export interface DotPath {
  legs: PathLeg[];
  totalMs: number;
}

/** Ease in and out so the eyes can keep up at the turns. */
function ease(u: number): number {
  return u < 0 ? 0 : u > 1 ? 1 : u * u * (3 - 2 * u);
}

/**
 * The path: a zigzag across the top, middle and bottom of the screen, close to the edges,
 * then back through the middle to the top centre (where the panel usually sits).
 */
export function makeDotPath(
  aspect: number,
  opts: { margin?: number; speed?: number; pauseMs?: number; points?: [number, number][] } = {},
): DotPath {
  const m = opts.margin ?? PURSUIT.margin;
  const speed = opts.speed ?? PURSUIT.speedWidthsPerSec;
  const pauseMs = opts.pauseMs ?? PURSUIT.pauseMs;
  const a = m;
  const z = 1 - m;
  const pts: [number, number][] = opts.points ?? [
    [a, a], [z, a], [z, 0.5], [a, 0.5], [a, z], [z, z], [0.5, 0.5], [0.5, a],
  ];
  const legs: PathLeg[] = [];
  let t = 0;
  const pause = (p: [number, number]) => {
    legs.push({ from: p, to: p, t0: t, ms: pauseMs, pause: true });
    t += pauseMs;
  };
  pause(pts[0]);
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1];
    const [x1, y1] = pts[i];
    // Distance in screen widths (a vertical move is shorter on a wide screen).
    const dist = Math.hypot(x1 - x0, (y1 - y0) / aspect);
    const ms = Math.max(400, (dist / speed) * 1000);
    legs.push({ from: pts[i - 1], to: pts[i], t0: t, ms, pause: false });
    t += ms;
    pause(pts[i]);
  }
  return { legs, totalMs: t };
}

/** Where the dot is `t` ms after the path started, and which leg it is on. */
export function dotAt(path: DotPath, t: number): { p: [number, number]; leg: number } {
  const legs = path.legs;
  if (t <= 0) return { p: legs[0].from, leg: 0 };
  for (let i = 0; i < legs.length; i++) {
    const L = legs[i];
    if (t < L.t0 + L.ms) {
      const u = ease((t - L.t0) / L.ms);
      return { p: [L.from[0] + (L.to[0] - L.from[0]) * u, L.from[1] + (L.to[1] - L.from[1]) * u], leg: i };
    }
  }
  const last = legs[legs.length - 1];
  return { p: last.to, leg: legs.length - 1 };
}

export interface PursuitFrame {
  /** ms since the path started (camera frame time). */
  t: number;
  features: number[];
}

/**
 * Drop frames where the eyes jump (catch-up saccades, glances) and the next one, plus the first
 * part of every leg while the eyes catch up with a dot that has just set off or stopped.
 */
export function dropSaccades(frames: PursuitFrame[], path: DotPath): PursuitFrame[] {
  if (frames.length < 5) return frames;
  const speed: number[] = [0];
  for (let i = 1; i < frames.length; i++) {
    const dt = Math.max(1, frames[i].t - frames[i - 1].t);
    const a = frames[i].features;
    const b = frames[i - 1].features;
    speed.push((Math.abs(a[F.EX] - b[F.EX]) + Math.abs(a[F.EY] - b[F.EY])) / dt);
  }
  const typical = median(speed.slice(1));
  const limit = Math.max(typical * PURSUIT.saccadeFactor, PURSUIT.saccadeFloor);
  const out: PursuitFrame[] = [];
  for (let i = 0; i < frames.length; i++) {
    if (speed[i] > limit || (i > 0 && speed[i - 1] > limit)) continue;
    const { leg } = dotAt(path, frames[i].t);
    if (frames[i].t - path.legs[leg].t0 < PURSUIT.settleMs) continue;
    out.push(frames[i]);
  }
  return out;
}

/** Turn frames into calibration samples, with the target taken `lag` ms earlier. One group per leg. */
export function pursuitSamples(frames: PursuitFrame[], path: DotPath, lag: number, groupBase = 0): CalibrationSample[] {
  return frames.map((f) => {
    const { p, leg } = dotAt(path, f.t - lag);
    return { features: f.features, target: p, group: groupBase + leg };
  });
}

/**
 * Find the delay between the dot and the eyes: fit a quick straight-line model for each
 * candidate lag and keep the one that explains the samples best.
 */
export function chooseLag(
  frames: PursuitFrame[],
  path: DotPath,
  fit: (samples: CalibrationSample[]) => (f: number[]) => [number, number],
  lags: readonly number[] = PURSUIT.lags,
): number {
  let best = lags[0];
  let bestErr = Infinity;
  for (const lag of lags) {
    const samples = pursuitSamples(frames, path, lag);
    let model: (f: number[]) => [number, number];
    try {
      model = fit(samples);
    } catch {
      continue;
    }
    const err =
      samples.reduce((a, s) => {
        const p = model(s.features);
        return a + Math.hypot(p[0] - s.target[0], p[1] - s.target[1]);
      }, 0) / samples.length;
    if (err < bestErr - 1e-6) {
      bestErr = err;
      best = lag;
    }
  }
  return best;
}
