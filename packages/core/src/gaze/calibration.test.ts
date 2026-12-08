import { describe, expect, it } from 'vitest';
import {
  calibrationGrid,
  evaluateValidation,
  fitCalibration,
  isValidModel,
  predict,
  trimOutliers,
  type CalibrationSample,
} from './calibration';
import { F, FEATURE_COUNT } from './features';
import { CALIBRATION } from '../config';
import { gauss, mulberry32 } from '../testUtils';

/** Synthetic "eye" that maps a screen target to features, with noise and a mild nonlinearity. */
function featuresFor(tx: number, ty: number, rand: () => number, noiseScale = 1): number[] {
  const f = new Array<number>(FEATURE_COUNT).fill(0);
  const dx = tx - 0.5;
  const dy = ty - 0.5;
  f[F.EX] = 0.3 * dx + 0.02 * dy + 0.08 * dx * dx + gauss(rand, 0.004 * noiseScale);
  f[F.EY] = 0.2 * dy - 0.01 * dx + gauss(rand, 0.004 * noiseScale);
  f[F.VR] = 0.5 + 0.35 * dy + gauss(rand, 0.02 * noiseScale);
  f[F.BX] = 0.5 * dx + gauss(rand, 0.03 * noiseScale);
  f[F.BY] = -0.4 * dy + gauss(rand, 0.03 * noiseScale);
  f[F.YAW] = 0.05 * dx + gauss(rand, 0.01 * noiseScale);
  f[F.PITCH] = 0.04 * dy + gauss(rand, 0.01 * noiseScale);
  f[F.FX] = 0.5 + gauss(rand, 0.003 * noiseScale);
  f[F.FY] = 0.45 + gauss(rand, 0.003 * noiseScale);
  return f;
}

function collect(targets: [number, number][], perPoint: number, rand: () => number, groupOffset = 0, noiseScale = 1) {
  const out: CalibrationSample[] = [];
  targets.forEach((t, gi) => {
    for (let k = 0; k < perPoint; k++) {
      out.push({ features: featuresFor(t[0], t[1], rand, noiseScale), target: t, group: groupOffset + gi });
    }
  });
  return out;
}

const VIEW = { w: 1920, h: 1080 };
const ASPECT = VIEW.w / VIEW.h;

describe('calibration', () => {
  it('builds a 3x3 grid inside the margins', () => {
    const g = calibrationGrid(0.1);
    expect(g).toHaveLength(9);
    for (const [x, y] of g) {
      expect(x).toBeGreaterThanOrEqual(0.1 - 1e-9);
      expect(x).toBeLessThanOrEqual(0.9 + 1e-9);
      expect(y).toBeGreaterThanOrEqual(0.1 - 1e-9);
      expect(y).toBeLessThanOrEqual(0.9 + 1e-9);
    }
    expect(new Set(g.map((p) => p.join(','))).size).toBe(9);
  });

  it('fits a model that generalises to unseen interior points', () => {
    const rand = mulberry32(42);
    const train = collect(calibrationGrid(), 25, rand);
    const model = fitCalibration(train, { aspect: ASPECT });
    expect(isValidModel(model)).toBe(true);

    const val = collect(CALIBRATION.validationPoints, 25, rand, 100);
    const m = evaluateValidation(model, val, VIEW);
    expect(m.meanErrorPctWidth).toBeLessThan(3);
    expect(m.zoneAccuracy).toBeGreaterThan(0.9);
    expect(m.rating).toBe('good');
    expect(m.perPoint).toHaveLength(9);
  });

  it('predict() recovers the targets it was trained on', () => {
    const rand = mulberry32(5);
    const train = collect(calibrationGrid(), 30, rand);
    const model = fitCalibration(train, { aspect: ASPECT });
    const [x, y] = predict(model, featuresFor(0.5, 0.5, mulberry32(9), 0));
    expect(x).toBeCloseTo(0.5, 1);
    expect(y).toBeCloseTo(0.5, 1);
  });

  it('survives noisy data and a handful of wild samples (blinks, glances)', () => {
    const rand = mulberry32(11);
    const train = collect(calibrationGrid(), 25, rand, 0, 2);
    // Inject wild samples into several groups.
    for (let g = 0; g < 9; g += 2) {
      for (let k = 0; k < 3; k++) {
        const f = featuresFor(0.5, 0.5, rand);
        f[F.EX] += 0.4;
        f[F.EY] -= 0.3;
        train.push({ features: f, target: train.find((s) => s.group === g)!.target, group: g });
      }
    }
    const trimmed = trimOutliers(train);
    expect(trimmed.length).toBeLessThan(train.length);

    const model = fitCalibration(train, { aspect: ASPECT });
    const val = collect(CALIBRATION.validationPoints, 25, rand, 100, 2);
    const m = evaluateValidation(model, val, VIEW);
    expect(m.meanErrorPctWidth).toBeLessThan(6);
  });

  it('rates pure noise as poor', () => {
    const rand = mulberry32(3);
    // Features unrelated to the targets.
    const train: CalibrationSample[] = [];
    calibrationGrid().forEach((t, g) => {
      for (let k = 0; k < 20; k++) {
        train.push({ features: featuresFor(rand(), rand(), rand), target: t, group: g });
      }
    });
    const model = fitCalibration(train, { aspect: ASPECT });
    const val: CalibrationSample[] = [];
    CALIBRATION.validationPoints.forEach((t, g) => {
      for (let k = 0; k < 20; k++) val.push({ features: featuresFor(rand(), rand(), rand), target: t, group: 100 + g });
    });
    const m = evaluateValidation(model, val, VIEW);
    expect(m.rating).not.toBe('good');
  });

  it('refuses to fit with too few distinct points', () => {
    const rand = mulberry32(2);
    const train = collect(calibrationGrid().slice(0, 3), 20, rand);
    expect(() => fitCalibration(train, { aspect: ASPECT })).toThrow();
  });

  it('round-trips through JSON', () => {
    const rand = mulberry32(8);
    const model = fitCalibration(collect(calibrationGrid(), 20, rand), { aspect: ASPECT });
    const copy = JSON.parse(JSON.stringify(model));
    expect(isValidModel(copy)).toBe(true);
    const f = featuresFor(0.3, 0.7, mulberry32(1), 0);
    expect(predict(copy, f)).toEqual(predict(model, f));
  });

  it('isValidModel rejects junk', () => {
    expect(isValidModel(null)).toBe(false);
    expect(isValidModel({})).toBe(false);
    expect(isValidModel({ version: 1, design: 'linear', mean: [], std: [], wx: [], wy: [], aspect: 1 })).toBe(false);
    // A real version-1 model from v0.2 has no stretch and 9 features: it must be redone.
    const rand = mulberry32(8);
    const v2 = fitCalibration(collect(calibrationGrid(), 20, rand), { aspect: ASPECT });
    expect(isValidModel({ ...v2, version: 1 })).toBe(false);
    expect(isValidModel({ ...v2, stretch: undefined })).toBe(false);
  });
});
