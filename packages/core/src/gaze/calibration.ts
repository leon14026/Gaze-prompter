/**
 * Calibration: learns the mapping from eye/head features to a point on the screen.
 *
 * The user looks at known dots; for each we collect feature samples. We then fit
 * a ridge regression (one for x, one for y). Two designs are tried (linear, and
 * linear + a few quadratic eye terms) with several regularisation strengths, and
 * the combination with the lowest leave-one-point-out error is kept. All targets
 * are in normalised viewport coordinates (0..1), so a model is resolution-independent.
 */
import { solveLinearSystem } from './linalg';
import { F, FEATURE_COUNT, FEATURE_MIN_STD } from './features';
import { clamp, median, zoneOf, sameZone } from '../geometry';
import { CALIBRATION } from '../config';

export interface CalibrationSample {
  features: number[];
  /** Target in normalised viewport coordinates. */
  target: [number, number];
  /** Which calibration dot this sample belongs to. */
  group: number;
}

export type Design = 'linear' | 'quad';

export interface CalibrationModel {
  version: 1;
  design: Design;
  lambda: number;
  mean: number[];
  std: number[];
  wx: number[];
  wy: number[];
  /** Leave-one-point-out error, as a fraction of viewport width. */
  cvError: number;
  /** Viewport aspect ratio (width / height) used when fitting. */
  aspect: number;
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

function expand(z: number[], design: Design): number[] {
  const row = [1, ...z];
  if (design === 'quad') for (const [i, j] of QUAD_PAIRS) row.push(z[i] * z[j]);
  return row;
}

function computeStandardizer(samples: CalibrationSample[]): { mean: number[]; std: number[] } {
  const n = samples.length;
  const mean = new Array<number>(FEATURE_COUNT).fill(0);
  for (const s of samples) for (let i = 0; i < FEATURE_COUNT; i++) mean[i] += s.features[i];
  for (let i = 0; i < FEATURE_COUNT; i++) mean[i] /= n;
  const std = new Array<number>(FEATURE_COUNT).fill(0);
  for (const s of samples) for (let i = 0; i < FEATURE_COUNT; i++) std[i] += (s.features[i] - mean[i]) ** 2;
  for (let i = 0; i < FEATURE_COUNT; i++) std[i] = Math.max(Math.sqrt(std[i] / n), FEATURE_MIN_STD[i]);
  return { mean, std };
}

function standardize(f: number[], mean: number[], std: number[]): number[] {
  return f.map((v, i) => (v - mean[i]) / std[i]);
}

function fitWeights(
  samples: CalibrationSample[],
  mean: number[],
  std: number[],
  design: Design,
  lambda: number,
): { wx: number[]; wy: number[] } {
  const rows = samples.map((s) => expand(standardize(s.features, mean, std), design));
  const p = rows[0].length;
  const n = rows.length;
  const A: number[][] = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  const B: number[][] = Array.from({ length: p }, () => [0, 0]);

  for (let k = 0; k < n; k++) {
    const r = rows[k];
    const [tx, ty] = samples[k].target;
    for (let i = 0; i < p; i++) {
      const ri = r[i];
      for (let j = 0; j < p; j++) A[i][j] += ri * r[j];
      B[i][0] += ri * tx;
      B[i][1] += ri * ty;
    }
  }
  // Ridge penalty (not on the intercept), scaled by sample count so lambda is data-size independent.
  for (let i = 1; i < p; i++) A[i][i] += lambda * n;

  const sol = solveLinearSystem(A, B);
  return { wx: sol.map((r) => r[0]), wy: sol.map((r) => r[1]) };
}

export function predict(model: CalibrationModel, features: number[]): [number, number] {
  const row = expand(standardize(features, model.mean, model.std), model.design);
  let x = 0;
  let y = 0;
  for (let i = 0; i < row.length; i++) {
    x += model.wx[i] * row[i];
    y += model.wy[i] * row[i];
  }
  return [x, y];
}

/** Error between two normalised points, as a fraction of viewport width. */
function errorFracWidth(p: [number, number], t: [number, number], aspect: number): number {
  return Math.hypot(p[0] - t[0], (p[1] - t[1]) / aspect);
}

/**
 * Per dot, drop samples whose eye features are far from that dot's median
 * (blink onsets, saccades into the dot, glances away).
 */
export function trimOutliers(samples: CalibrationSample[], k = 3): CalibrationSample[] {
  const byGroup = new Map<number, CalibrationSample[]>();
  for (const s of samples) {
    const list = byGroup.get(s.group);
    if (list) list.push(s);
    else byGroup.set(s.group, [s]);
  }
  const eyeIdx = [F.EX, F.EY, F.BX, F.BY];
  const kept: CalibrationSample[] = [];
  for (const list of byGroup.values()) {
    if (list.length < 6) {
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
      const ok = eyeIdx.every((fi, j) => Math.abs(s.features[fi] - stats[j].med) <= k * stats[j].scale);
      if (ok) kept.push(s);
    }
  }
  return kept;
}

function groupsOf(samples: CalibrationSample[]): number[] {
  return [...new Set(samples.map((s) => s.group))];
}

/**
 * Leave-one-point-out cross-validation. Corner dots are never held out: they would
 * need extrapolation, which says little about interpolation inside the screen.
 */
function crossValidate(samples: CalibrationSample[], design: Design, lambda: number, aspect: number): number {
  const groups = groupsOf(samples);
  const targetOf = new Map<number, [number, number]>();
  for (const s of samples) targetOf.set(s.group, s.target);

  const xs = [...targetOf.values()].map((t) => t[0]);
  const ys = [...targetOf.values()].map((t) => t[1]);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const eps = 1e-6;
  const isCorner = (t: [number, number]) =>
    (Math.abs(t[0] - minX) < eps || Math.abs(t[0] - maxX) < eps) &&
    (Math.abs(t[1] - minY) < eps || Math.abs(t[1] - maxY) < eps);

  let holdout = groups.filter((g) => !isCorner(targetOf.get(g)!));
  if (holdout.length < 3) holdout = groups;

  let total = 0;
  let count = 0;
  for (const g of holdout) {
    const train = samples.filter((s) => s.group !== g);
    if (groupsOf(train).length < 4) continue;
    const { mean, std } = computeStandardizer(train);
    let weights: { wx: number[]; wy: number[] };
    try {
      weights = fitWeights(train, mean, std, design, lambda);
    } catch {
      return Infinity;
    }
    const model: CalibrationModel = {
      version: 1,
      design,
      lambda,
      mean,
      std,
      ...weights,
      cvError: 0,
      aspect,
    };
    const test = samples.filter((s) => s.group === g);
    const preds = test.map((s) => predict(model, s.features));
    const mx = median(preds.map((p) => p[0]));
    const my = median(preds.map((p) => p[1]));
    total += errorFracWidth([mx, my], targetOf.get(g)!, aspect);
    count++;
  }
  return count ? total / count : Infinity;
}

export interface FitOptions {
  /** Viewport width / height. */
  aspect: number;
  lambdas?: number[];
  designs?: Design[];
}

export function fitCalibration(rawSamples: CalibrationSample[], opts: FitOptions): CalibrationModel {
  const samples = trimOutliers(rawSamples);
  if (groupsOf(samples).length < 5) throw new Error('Not enough calibration points');
  const lambdas = opts.lambdas ?? [0.003, 0.01, 0.03, 0.1, 0.3];
  const designs = opts.designs ?? (['linear', 'quad'] as Design[]);

  let best: { design: Design; lambda: number; cv: number } | null = null;
  for (const design of designs) {
    for (const lambda of lambdas) {
      const cv = crossValidate(samples, design, lambda, opts.aspect);
      if (!best || cv < best.cv) best = { design, lambda, cv };
    }
  }
  if (!best || !Number.isFinite(best.cv)) throw new Error('Calibration fit failed');

  const { mean, std } = computeStandardizer(samples);
  const weights = fitWeights(samples, mean, std, best.design, best.lambda);
  return {
    version: 1,
    design: best.design,
    lambda: best.lambda,
    mean,
    std,
    ...weights,
    cvError: best.cv,
    aspect: opts.aspect,
  };
}

/** Basic structural check for a model loaded from storage. */
export function isValidModel(m: unknown): m is CalibrationModel {
  if (!m || typeof m !== 'object') return false;
  const o = m as Partial<CalibrationModel>;
  const arr = (a: unknown, len?: number): a is number[] =>
    Array.isArray(a) && a.every((v) => typeof v === 'number' && Number.isFinite(v)) && (len === undefined || a.length === len);
  const expected = 1 + FEATURE_COUNT + (o.design === 'quad' ? QUAD_PAIRS.length : 0);
  return (
    o.version === 1 &&
    (o.design === 'linear' || o.design === 'quad') &&
    arr(o.mean, FEATURE_COUNT) &&
    arr(o.std, FEATURE_COUNT) &&
    arr(o.wx, expected) &&
    arr(o.wy, expected) &&
    typeof o.aspect === 'number'
  );
}

/* ---------------------------------------------------------------------------------------- */
/* Validation                                                                               */
/* ---------------------------------------------------------------------------------------- */

export interface ValidationPointResult {
  target: [number, number];
  predicted: [number, number];
  errorPx: number;
}

export interface ValidationMetrics {
  meanErrorPx: number;
  /** Mean error as a percentage of viewport width. */
  meanErrorPctWidth: number;
  /** Fraction (0..1) of samples whose predicted 3x3 zone equals the target's zone. */
  zoneAccuracy: number;
  perPoint: ValidationPointResult[];
  rating: 'good' | 'ok' | 'poor';
}

export function evaluateValidation(
  model: CalibrationModel,
  samples: CalibrationSample[],
  viewport: { w: number; h: number },
): ValidationMetrics {
  const byGroup = new Map<number, CalibrationSample[]>();
  for (const s of samples) {
    const list = byGroup.get(s.group);
    if (list) list.push(s);
    else byGroup.set(s.group, [s]);
  }

  const perPoint: ValidationPointResult[] = [];
  let zoneHits = 0;
  let zoneTotal = 0;

  for (const list of byGroup.values()) {
    const target = list[0].target;
    const preds = list.map((s) => predict(model, s.features));
    const predicted: [number, number] = [median(preds.map((p) => p[0])), median(preds.map((p) => p[1]))];
    const errorPx = Math.hypot((predicted[0] - target[0]) * viewport.w, (predicted[1] - target[1]) * viewport.h);
    perPoint.push({ target, predicted, errorPx });

    const tz = zoneOf(target[0] * viewport.w, target[1] * viewport.h, viewport.w, viewport.h);
    for (const p of preds) {
      const pz = zoneOf(clamp(p[0], 0, 1) * viewport.w, clamp(p[1], 0, 1) * viewport.h, viewport.w, viewport.h);
      zoneTotal++;
      if (sameZone(tz, pz)) zoneHits++;
    }
  }

  const meanErrorPx = perPoint.length ? perPoint.reduce((a, p) => a + p.errorPx, 0) / perPoint.length : Infinity;
  const meanErrorPctWidth = (meanErrorPx / viewport.w) * 100;
  const rating =
    meanErrorPctWidth <= CALIBRATION.goodPct ? 'good' : meanErrorPctWidth <= CALIBRATION.okPct ? 'ok' : 'poor';

  return {
    meanErrorPx,
    meanErrorPctWidth,
    zoneAccuracy: zoneTotal ? zoneHits / zoneTotal : 0,
    perPoint,
    rating,
  };
}

/** The 9 training dots (normalised), in snake order. */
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
