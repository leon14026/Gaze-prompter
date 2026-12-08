/**
 * Calibration: learns the mapping from eye/head features to a point on the screen.
 *
 * Samples come from three steps (see apps/web/src/calibrate.ts): following a moving dot with
 * the eyes, pointing the nose at a few dots (which varies head pose, so the model learns that
 * head movement is not eye movement), and a separate accuracy check.
 *
 * The eye model is a ridge regression (one for x, one for y). Two designs (linear, and linear +
 * a few quadratic eye terms) and several regularisation strengths are tried; the combination
 * with the lowest leave-one-group-out error is kept, refitted once without outlier samples, and
 * then "stretched" per axis so that predictions are not pulled in towards the middle of the
 * screen (ridge regression shrinks them, which made the edge zones hard to reach).
 *
 * A second, small model maps head pose alone to the screen, for "point with your head" mode.
 * All targets are in normalised viewport coordinates (0..1), so a model is resolution-independent.
 */
import { solveLinearSystem } from './linalg';
import { F, FEATURE_COUNT, FEATURE_MIN_STD } from './features';
import { clamp, median, zoneOf, sameZone } from '../geometry';
import { CALIBRATION } from '../config';

export interface CalibrationSample {
  features: number[];
  /** Target in normalised viewport coordinates. */
  target: [number, number];
  /** Which dot, or which stretch of the moving dot's path, this sample belongs to. */
  group: number;
}

export type Design = 'linear' | 'quad';

/** Piecewise-linear map for one axis: `from` (increasing) maps to `to`; extrapolated past the ends. */
export interface AxisMap {
  from: number[];
  to: number[];
}

/** Head pose (and position) to screen, for pointing with the head. */
export interface HeadModel {
  idx: number[];
  mean: number[];
  std: number[];
  wx: number[];
  wy: number[];
  /** Typical error on the pointing samples, as a fraction of viewport width. */
  fitError: number;
}

export interface CalibrationModel {
  version: 2;
  design: Design;
  lambda: number;
  mean: number[];
  std: number[];
  wx: number[];
  wy: number[];
  /** Applied after the regression, so the screen edges are reachable. */
  stretch: { x: AxisMap; y: AxisMap };
  /** Leave-one-group-out error, as a fraction of viewport width. */
  cvError: number;
  /** Viewport aspect ratio (width / height) used when fitting. */
  aspect: number;
  head: HeadModel | null;
}

/** Quadratic terms: squares and cross products of the two eye-gaze feature pairs. */
const QUAD_PAIRS: [number, number][] = [
  [F.EX, F.EX],
  [F.EY, F.EY],
  [F.EX, F.EY],
  [F.BX, F.BX],
  [F.BY, F.BY],
  [F.BX, F.BY],
];

/** Features the head-pointing model uses. */
const HEAD_IDX = [F.YAW, F.PITCH, F.FX, F.FY];

function expand(z: number[], design: Design): number[] {
  const row = [1, ...z];
  if (design === 'quad') for (const [i, j] of QUAD_PAIRS) row.push(z[i] * z[j]);
  return row;
}

function computeStandardizer(rows: number[][], minStd: readonly number[]): { mean: number[]; std: number[] } {
  const n = rows.length;
  const p = minStd.length;
  const mean = new Array<number>(p).fill(0);
  for (const r of rows) for (let i = 0; i < p; i++) mean[i] += r[i];
  for (let i = 0; i < p; i++) mean[i] /= n;
  const std = new Array<number>(p).fill(0);
  for (const r of rows) for (let i = 0; i < p; i++) std[i] += (r[i] - mean[i]) ** 2;
  for (let i = 0; i < p; i++) std[i] = Math.max(Math.sqrt(std[i] / n), minStd[i]);
  return { mean, std };
}

function standardize(f: number[], mean: number[], std: number[]): number[] {
  return mean.map((m, i) => (f[i] - m) / std[i]);
}

/** Ridge regression for two outputs; column 0 (the intercept) is not penalised. */
function ridge(rows: number[][], targets: [number, number][], lambda: number): { wx: number[]; wy: number[] } {
  const p = rows[0].length;
  const n = rows.length;
  const A: number[][] = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  const B: number[][] = Array.from({ length: p }, () => [0, 0]);
  for (let k = 0; k < n; k++) {
    const r = rows[k];
    const [tx, ty] = targets[k];
    for (let i = 0; i < p; i++) {
      const ri = r[i];
      const Ai = A[i];
      for (let j = 0; j < p; j++) Ai[j] += ri * r[j];
      B[i][0] += ri * tx;
      B[i][1] += ri * ty;
    }
  }
  // Scaled by sample count so lambda is data-size independent.
  for (let i = 1; i < p; i++) A[i][i] += lambda * n;
  const sol = solveLinearSystem(A, B);
  return { wx: sol.map((r) => r[0]), wy: sol.map((r) => r[1]) };
}

interface EyeFit {
  design: Design;
  lambda: number;
  mean: number[];
  std: number[];
  wx: number[];
  wy: number[];
}

function fitEye(samples: CalibrationSample[], design: Design, lambda: number): EyeFit {
  const { mean, std } = computeStandardizer(
    samples.map((s) => s.features),
    FEATURE_MIN_STD,
  );
  const rows = samples.map((s) => expand(standardize(s.features, mean, std), design));
  return { design, lambda, mean, std, ...ridge(rows, samples.map((s) => s.target), lambda) };
}

function predictEye(m: EyeFit, features: number[]): [number, number] {
  const row = expand(standardize(features, m.mean, m.std), m.design);
  let x = 0;
  let y = 0;
  for (let i = 0; i < row.length; i++) {
    x += m.wx[i] * row[i];
    y += m.wy[i] * row[i];
  }
  return [x, y];
}

export function mapAxis(m: AxisMap, v: number): number {
  const { from, to } = m;
  const n = from.length;
  if (n < 2) return v;
  let i = 0;
  if (v >= from[n - 1]) i = n - 2;
  else if (v > from[0]) while (i < n - 2 && v > from[i + 1]) i++;
  const span = from[i + 1] - from[i];
  return span > 1e-9 ? to[i] + ((v - from[i]) / span) * (to[i + 1] - to[i]) : to[i];
}

const IDENTITY: AxisMap = { from: [0, 1], to: [0, 1] };

/** Where the eye model says you are looking (normalised viewport coordinates, may leave 0..1). */
export function predict(model: CalibrationModel, features: number[]): [number, number] {
  const [x, y] = predictEye(model, features);
  return [mapAxis(model.stretch.x, x), mapAxis(model.stretch.y, y)];
}

/** Where your head points (head-pointing mode), or null if this calibration has no head model. */
export function predictHead(model: CalibrationModel, features: number[]): [number, number] | null {
  const h = model.head;
  if (!h) return null;
  const z = h.idx.map((fi, k) => (features[fi] - h.mean[k]) / h.std[k]);
  let x = h.wx[0];
  let y = h.wy[0];
  for (let k = 0; k < z.length; k++) {
    x += h.wx[k + 1] * z[k];
    y += h.wy[k + 1] * z[k];
  }
  return [x, y];
}

/** Error between two normalised points, as a fraction of viewport width. */
function errorFracWidth(p: [number, number], t: [number, number], aspect: number): number {
  return Math.hypot(p[0] - t[0], (p[1] - t[1]) / aspect);
}

function byGroup(samples: CalibrationSample[]): Map<number, CalibrationSample[]> {
  const m = new Map<number, CalibrationSample[]>();
  for (const s of samples) {
    const list = m.get(s.group);
    if (list) list.push(s);
    else m.set(s.group, [s]);
  }
  return m;
}

function singleTarget(list: CalibrationSample[]): boolean {
  const [x, y] = list[0].target;
  return list.every((s) => Math.abs(s.target[0] - x) < 1e-9 && Math.abs(s.target[1] - y) < 1e-9);
}

/**
 * For dots held still: drop samples whose eye features are far from that dot's median
 * (blink onsets, glances away). Moving-dot samples are cleaned by `dropSaccades` instead.
 */
export function trimOutliers(samples: CalibrationSample[], k = 3): CalibrationSample[] {
  const eyeIdx = [F.EX, F.EY, F.BX, F.BY];
  const kept: CalibrationSample[] = [];
  for (const list of byGroup(samples).values()) {
    if (list.length < 6 || !singleTarget(list)) {
      kept.push(...list);
      continue;
    }
    const stats = eyeIdx.map((i) => {
      const vals = list.map((s) => s.features[i]);
      const med = median(vals);
      const mad = median(vals.map((v) => Math.abs(v - med)));
      return { med, scale: Math.max(1.4826 * mad, FEATURE_MIN_STD[i]) };
    });
    for (const s of list) {
      if (eyeIdx.every((fi, j) => Math.abs(s.features[fi] - stats[j].med) <= k * stats[j].scale)) kept.push(s);
    }
  }
  return kept;
}

/**
 * Leave-one-group-out cross-validation. Corner dots are never held out: they would need
 * extrapolation, which says little about the rest of the screen. A held-still dot is scored by
 * its median prediction; a stretch of the moving path by the mean error of its samples.
 */
function crossValidate(samples: CalibrationSample[], design: Design, lambda: number, aspect: number): number {
  const groups = byGroup(samples);
  const xs = samples.map((s) => s.target[0]);
  const ys = samples.map((s) => s.target[1]);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const eps = 1e-6;
  const isCorner = (list: CalibrationSample[]) => {
    if (!singleTarget(list)) return false;
    const t = list[0].target;
    return (Math.abs(t[0] - minX) < eps || Math.abs(t[0] - maxX) < eps) && (Math.abs(t[1] - minY) < eps || Math.abs(t[1] - maxY) < eps);
  };
  let holdout = [...groups.entries()].filter(([, l]) => !isCorner(l)).map(([g]) => g);
  if (holdout.length < 3) holdout = [...groups.keys()];

  let total = 0;
  let count = 0;
  for (const g of holdout) {
    const train = samples.filter((s) => s.group !== g);
    if (byGroup(train).size < 4) continue;
    let m: EyeFit;
    try {
      m = fitEye(train, design, lambda);
    } catch {
      return Infinity;
    }
    const test = groups.get(g)!;
    const preds = test.map((s) => predictEye(m, s.features));
    if (singleTarget(test)) {
      total += errorFracWidth([median(preds.map((p) => p[0])), median(preds.map((p) => p[1]))], test[0].target, aspect);
    } else {
      total += preds.reduce((a, p, i) => a + errorFracWidth(p, test[i].target, aspect), 0) / preds.length;
    }
    count++;
  }
  return count ? total / count : Infinity;
}

/**
 * Per axis: compare predictions with targets in a few bands and build a monotonic map that
 * undoes any squeeze towards the middle. Falls back to a straight-line fit, or to no change.
 */
export function fitStretch(preds: number[], targets: number[], bands = 5): AxisMap {
  const n = preds.length;
  if (n < bands * 4) return IDENTITY;
  const order = targets.map((t, i) => [t, i] as const).sort((a, b) => a[0] - b[0]);
  const from: number[] = [];
  const to: number[] = [];
  for (let b = 0; b < bands; b++) {
    const part = order.slice(Math.floor((b * n) / bands), Math.floor(((b + 1) * n) / bands));
    if (part.length < 3) continue;
    from.push(median(part.map(([, i]) => preds[i])));
    to.push(median(part.map(([t]) => t)));
  }
  const increasing = (a: number[]) => a.every((v, i) => i === 0 || v > a[i - 1] + 1e-4);
  if (from.length >= 3 && increasing(from) && increasing(to)) {
    // Keep the outer segments from bending wildly when extrapolating.
    return { from, to };
  }
  // Straight line: target = a + b * pred.
  const mp = preds.reduce((a, v) => a + v, 0) / n;
  const mt = targets.reduce((a, v) => a + v, 0) / n;
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < n; i++) {
    sxy += (preds[i] - mp) * (targets[i] - mt);
    sxx += (preds[i] - mp) ** 2;
  }
  const b = sxx > 1e-9 ? sxy / sxx : 1;
  if (!(b > 0.5 && b < 3)) return IDENTITY;
  return { from: [0, 1], to: [mt + (0 - mp) * b, mt + (1 - mp) * b] };
}

function fitHead(samples: CalibrationSample[], aspect: number): HeadModel | null {
  if (byGroup(samples).size < 4) return null;
  const minStd = HEAD_IDX.map((i) => FEATURE_MIN_STD[i]);
  const sub = samples.map((s) => HEAD_IDX.map((i) => s.features[i]));
  const { mean, std } = computeStandardizer(sub, minStd);
  const rows = sub.map((v) => [1, ...standardize(v, mean, std)]);
  let w: { wx: number[]; wy: number[] };
  try {
    w = ridge(rows, samples.map((s) => s.target), 0.01);
  } catch {
    return null;
  }
  const model: HeadModel = { idx: [...HEAD_IDX], mean, std, ...w, fitError: 0 };
  const errs = samples.map((s) => {
    const z = HEAD_IDX.map((fi, k) => (s.features[fi] - mean[k]) / std[k]);
    const p: [number, number] = [w.wx[0], w.wy[0]];
    z.forEach((v, k) => {
      p[0] += w.wx[k + 1] * v;
      p[1] += w.wy[k + 1] * v;
    });
    return errorFracWidth(p, s.target, aspect);
  });
  model.fitError = median(errs);
  return model;
}

export interface FitOptions {
  /** Viewport width / height. */
  aspect: number;
  lambdas?: number[];
  designs?: Design[];
  /** Samples from pointing the nose at dots (used for the eye model too, and for head pointing). */
  headSamples?: CalibrationSample[];
}

export function fitCalibration(rawSamples: CalibrationSample[], opts: FitOptions): CalibrationModel {
  const headSamples = trimOutliers(opts.headSamples ?? []);
  const samples = [...trimOutliers(rawSamples), ...headSamples];
  if (byGroup(samples).size < 5) throw new Error('Not enough calibration points');
  const lambdas = opts.lambdas ?? [0.001, 0.003, 0.01, 0.03, 0.1, 0.3];
  const designs = opts.designs ?? (['linear', 'quad'] as Design[]);

  let best: { design: Design; lambda: number; cv: number } | null = null;
  for (const design of designs) {
    for (const lambda of lambdas) {
      const cv = crossValidate(samples, design, lambda, opts.aspect);
      if (!best || cv < best.cv) best = { design, lambda, cv };
    }
  }
  if (!best || !Number.isFinite(best.cv)) throw new Error('Calibration fit failed');

  // Fit, drop samples the fit says were somewhere else (a missed catch-up, a glance away), refit.
  let fit = fitEye(samples, best.design, best.lambda);
  const errs = samples.map((s) => errorFracWidth(predictEye(fit, s.features), s.target, opts.aspect));
  const med = median(errs);
  const mad = median(errs.map((e) => Math.abs(e - med)));
  const limit = med + Math.max(4 * 1.4826 * mad, 0.03);
  const clean = samples.filter((_, i) => errs[i] <= limit);
  if (clean.length >= samples.length * 0.6 && byGroup(clean).size >= 5) fit = fitEye(clean, best.design, best.lambda);

  const used = clean.length >= samples.length * 0.6 ? clean : samples;
  const preds = used.map((s) => predictEye(fit, s.features));
  const stretch = {
    x: fitStretch(preds.map((p) => p[0]), used.map((s) => s.target[0])),
    y: fitStretch(preds.map((p) => p[1]), used.map((s) => s.target[1])),
  };

  return {
    version: 2,
    design: fit.design,
    lambda: fit.lambda,
    mean: fit.mean,
    std: fit.std,
    wx: fit.wx,
    wy: fit.wy,
    stretch,
    cvError: best.cv,
    aspect: opts.aspect,
    head: fitHead(headSamples, opts.aspect),
  };
}

/** Basic structural check for a model loaded from storage. Older (version 1) models are rejected. */
export function isValidModel(m: unknown): m is CalibrationModel {
  if (!m || typeof m !== 'object') return false;
  const o = m as Partial<CalibrationModel>;
  const arr = (a: unknown, len?: number): a is number[] =>
    Array.isArray(a) && a.every((v) => typeof v === 'number' && Number.isFinite(v)) && (len === undefined || a.length === len);
  const axis = (a: unknown) => {
    const x = a as Partial<AxisMap> | undefined;
    return !!x && arr(x.from) && arr(x.to) && x.from.length === x.to.length && x.from.length >= 2;
  };
  const expected = 1 + FEATURE_COUNT + (o.design === 'quad' ? QUAD_PAIRS.length : 0);
  const head = o.head;
  const headOk =
    head === null ||
    (!!head && arr(head.idx) && arr(head.mean, head.idx.length) && arr(head.std, head.idx.length) && arr(head.wx, head.idx.length + 1) && arr(head.wy, head.idx.length + 1));
  return (
    o.version === 2 &&
    (o.design === 'linear' || o.design === 'quad') &&
    arr(o.mean, FEATURE_COUNT) &&
    arr(o.std, FEATURE_COUNT) &&
    arr(o.wx, expected) &&
    arr(o.wy, expected) &&
    !!o.stretch &&
    axis(o.stretch.x) &&
    axis(o.stretch.y) &&
    typeof o.aspect === 'number' &&
    headOk
  );
}

/* ---------------------------------------------------------------------------------------- */
/* Validation                                                                               */
/* ---------------------------------------------------------------------------------------- */

export interface ValidationPointResult {
  target: [number, number];
  predicted: [number, number];
  errorPx: number;
  /** Left-right error as % of viewport width, up-down error as % of viewport height. */
  errXPct: number;
  errYPct: number;
  /** Fraction of this dot's samples that landed in the right 3x3 area. */
  zoneHit: number;
}

export interface ValidationMetrics {
  meanErrorPx: number;
  /** Mean error as a percentage of viewport width. */
  meanErrorPctWidth: number;
  /** Mean left-right error (% of width) and up-down error (% of height). */
  meanErrXPct: number;
  meanErrYPct: number;
  /** Fraction (0..1) of samples whose predicted 3x3 zone equals the target's zone. */
  zoneAccuracy: number;
  perPoint: ValidationPointResult[];
  rating: 'good' | 'ok' | 'poor';
}

export function evaluateValidation(
  model: CalibrationModel,
  samples: CalibrationSample[],
  viewport: { w: number; h: number },
  predictor: (features: number[]) => [number, number] = (f) => predict(model, f),
): ValidationMetrics {
  const perPoint: ValidationPointResult[] = [];
  let zoneHits = 0;
  let zoneTotal = 0;

  for (const list of byGroup(samples).values()) {
    const target = list[0].target;
    const preds = list.map((s) => predictor(s.features));
    const predicted: [number, number] = [median(preds.map((p) => p[0])), median(preds.map((p) => p[1]))];
    const errorPx = Math.hypot((predicted[0] - target[0]) * viewport.w, (predicted[1] - target[1]) * viewport.h);

    const tz = zoneOf(target[0] * viewport.w, target[1] * viewport.h, viewport.w, viewport.h);
    let hits = 0;
    for (const p of preds) {
      const pz = zoneOf(clamp(p[0], 0, 1) * viewport.w, clamp(p[1], 0, 1) * viewport.h, viewport.w, viewport.h);
      if (sameZone(tz, pz)) hits++;
    }
    zoneHits += hits;
    zoneTotal += preds.length;
    perPoint.push({
      target,
      predicted,
      errorPx,
      errXPct: Math.abs(predicted[0] - target[0]) * 100,
      errYPct: Math.abs(predicted[1] - target[1]) * 100,
      zoneHit: preds.length ? hits / preds.length : 0,
    });
  }

  const mean = (f: (p: ValidationPointResult) => number) =>
    perPoint.length ? perPoint.reduce((a, p) => a + f(p), 0) / perPoint.length : Infinity;
  const meanErrorPx = mean((p) => p.errorPx);
  const meanErrorPctWidth = (meanErrorPx / viewport.w) * 100;
  const rating =
    meanErrorPctWidth <= CALIBRATION.goodPct ? 'good' : meanErrorPctWidth <= CALIBRATION.okPct ? 'ok' : 'poor';

  return {
    meanErrorPx,
    meanErrorPctWidth,
    meanErrXPct: mean((p) => p.errXPct),
    meanErrYPct: mean((p) => p.errYPct),
    zoneAccuracy: zoneTotal ? zoneHits / zoneTotal : 0,
    perPoint,
    rating,
  };
}

/** The 9 dots of the old click-each-dot calibration (normalised), in snake order. Kept for tests. */
export function calibrationGrid(margin: number = CALIBRATION.gridMargin): [number, number][] {
  const a = margin;
  const b = 0.5;
  const c = 1 - margin;
  return [
    [a, a], [b, a], [c, a],
    [c, b], [b, b], [a, b],
    [a, c], [b, c], [c, c],
  ];
}
