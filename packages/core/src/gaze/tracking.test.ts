/**
 * Tracking improvements (v0.3), tested on a simulated person whose gaze is the sum of head
 * direction and eye-in-head direction, like a real one. The old calibration (9 dots, head still)
 * is compared with the new one (follow the dot + point your nose) when the head moves afterwards.
 */
import { describe, expect, it } from 'vitest';
import {
  calibrationGrid,
  evaluateValidation,
  fitCalibration,
  fitStretch,
  mapAxis,
  predict,
  predictHead,
  type CalibrationSample,
} from './calibration';
import { F, FEATURE_COUNT } from './features';
import { chooseLag, dotAt, dropSaccades, makeDotPath, pursuitSamples, type PursuitFrame } from './pursuit';
import { DriftCorrector } from './drift';
import { CALIBRATION, PURSUIT } from '../config';
import { gauss, mulberry32 } from '../testUtils';

const VIEW = { w: 1600, h: 900 };
const ASPECT = VIEW.w / VIEW.h;
/** Screen width as seen from the chair (radians), about 30 degrees. */
const FOV_X = 0.52;
const FOV_Y = FOV_X / ASPECT;

interface Head {
  yaw: number;
  pitch: number;
}

/** Features for looking at (tx, ty) with the head turned by `head`. */
function person(tx: number, ty: number, head: Head, rand: () => number, noise = 1): number[] {
  const gx = (tx - 0.5) * FOV_X;
  const gy = (ty - 0.5) * FOV_Y;
  const ex = gx - head.yaw; // eye-in-head
  const ey = gy - head.pitch;
  const f = new Array<number>(FEATURE_COUNT).fill(0);
  const n = (s: number) => gauss(rand, s * noise);
  f[F.EX] = 0.45 * ex + 0.1 * ex * ex + n(0.004);
  f[F.EY] = 0.3 * ey + n(0.004);
  f[F.VR] = 0.5 + 0.6 * ey + n(0.02);
  f[F.BX] = 1.2 * ex + n(0.03);
  f[F.BY] = -1.0 * ey + n(0.03);
  f[F.YAW] = head.yaw + n(0.008);
  f[F.PITCH] = head.pitch + n(0.008);
  f[F.FX] = 0.5 - 0.35 * head.yaw + n(0.002);
  f[F.FY] = 0.45 + 0.3 * head.pitch + n(0.002);
  f[F.SCALE] = 0.2 + n(0.001);
  return f;
}

const still = (rand: () => number): Head => ({ yaw: gauss(rand, 0.004), pitch: gauss(rand, 0.004) });

/** The old calibration: 9 dots, head still. */
function oldCalibration(rand: () => number): CalibrationSample[] {
  const out: CalibrationSample[] = [];
  calibrationGrid().forEach((t, g) => {
    for (let k = 0; k < 25; k++) out.push({ features: person(t[0], t[1], still(rand), rand), target: t, group: g });
  });
  return out;
}

/** The new calibration: follow the moving dot (head nearly still), then point the nose at 5 dots. */
function newCalibration(rand: () => number, lagMs = 0): { train: CalibrationSample[]; head: CalibrationSample[] } {
  const path = makeDotPath(ASPECT);
  const frames: PursuitFrame[] = [];
  for (let t = 0; t < path.totalMs; t += 33) {
    const { p } = dotAt(path, t - lagMs);
    // People turn their heads a little towards what they follow.
    const head = { yaw: 0.08 * (p[0] - 0.5) * FOV_X + gauss(rand, 0.004), pitch: 0.08 * (p[1] - 0.5) * FOV_Y + gauss(rand, 0.004) };
    frames.push({ t, features: person(p[0], p[1], head, rand) });
  }
  const train = pursuitSamples(dropSaccades(frames, path), path, lagMs);
  const head: CalibrationSample[] = [];
  CALIBRATION.headPoints.forEach((t, g) => {
    for (let k = 0; k < 25; k++) {
      // Pointing the nose: the head does most of the turning, not perfectly.
      const h = { yaw: 0.85 * (t[0] - 0.5) * FOV_X + gauss(rand, 0.01), pitch: 0.8 * (t[1] - 0.5) * FOV_Y + gauss(rand, 0.01) };
      head.push({ features: person(t[0], t[1], h, rand), target: t, group: 200 + g });
    }
  });
  return { train, head };
}

/** Accuracy check at the 9 area centres, with the head shifted by `shift` (radians) from where it was. */
function check(rand: () => number, shift: Head): CalibrationSample[] {
  const out: CalibrationSample[] = [];
  CALIBRATION.validationPoints.forEach((t, g) => {
    for (let k = 0; k < 20; k++) {
      const h = { yaw: shift.yaw + gauss(rand, 0.004), pitch: shift.pitch + gauss(rand, 0.004) };
      out.push({ features: person(t[0], t[1], h, rand), target: t, group: 100 + g });
    }
  });
  return out;
}

describe('follow-the-dot path', () => {
  it('goes close to every edge and ends at the top centre', () => {
    const path = makeDotPath(ASPECT);
    const pts: [number, number][] = [];
    for (let t = 0; t <= path.totalMs; t += 20) pts.push(dotAt(path, t).p);
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    expect(Math.min(...xs)).toBeLessThanOrEqual(PURSUIT.margin + 1e-9);
    expect(Math.max(...xs)).toBeGreaterThanOrEqual(1 - PURSUIT.margin - 1e-9);
    expect(Math.min(...ys)).toBeLessThanOrEqual(PURSUIT.margin + 1e-9);
    expect(Math.max(...ys)).toBeGreaterThanOrEqual(1 - PURSUIT.margin - 1e-9);
    expect(dotAt(path, path.totalMs + 100).p).toEqual([0.5, PURSUIT.margin]);
    expect(path.totalMs).toBeGreaterThan(10000);
    expect(path.totalMs).toBeLessThan(22000);
  });

  it('moves smoothly (no jumps between frames)', () => {
    const path = makeDotPath(ASPECT);
    let prev = dotAt(path, 0).p;
    for (let t = 16; t <= path.totalMs; t += 16) {
      const p = dotAt(path, t).p;
      expect(Math.hypot(p[0] - prev[0], p[1] - prev[1])).toBeLessThan(0.03);
      prev = p;
    }
  });

  it('finds the delay between the dot and the eyes', () => {
    const rand = mulberry32(21);
    const path = makeDotPath(ASPECT);
    const frames: PursuitFrame[] = [];
    for (let t = 0; t < path.totalMs; t += 33) frames.push({ t, features: person(...dotAt(path, t - 133).p, still(rand), rand) });
    const lag = chooseLag(frames, path, (s) => {
      const m = fitCalibration(s, { aspect: ASPECT, designs: ['linear'], lambdas: [0.01] });
      return (f) => predict(m, f);
    });
    expect(Math.abs(lag - 133)).toBeLessThanOrEqual(34);
  });

  it('drops catch-up jumps', () => {
    const rand = mulberry32(4);
    const path = makeDotPath(ASPECT);
    const frames: PursuitFrame[] = [];
    for (let t = 0; t < path.totalMs; t += 33) frames.push({ t, features: person(...dotAt(path, t).p, still(rand), rand) });
    const jumpAt = 120;
    frames[jumpAt] = { ...frames[jumpAt], features: frames[jumpAt].features.map((v, i) => (i === F.EX ? v + 0.15 : v)) };
    const kept = dropSaccades(frames, path);
    expect(kept.length).toBeLessThan(frames.length);
    expect(kept.find((f) => f.t === frames[jumpAt].t)).toBeUndefined();
    expect(kept.length).toBeGreaterThan(frames.length * 0.6);
  });
});

describe('head movement', () => {
  const shifts: Head[] = [
    { yaw: 0.07, pitch: 0 },
    { yaw: -0.07, pitch: 0.03 },
    { yaw: 0, pitch: -0.05 },
  ];

  it('the new calibration stays accurate when the head turns afterwards; the old one did not', () => {
    const rand = mulberry32(7);
    const oldModel = fitCalibration(oldCalibration(rand), { aspect: ASPECT });
    const { train, head } = newCalibration(rand);
    const newModel = fitCalibration(train, { aspect: ASPECT, headSamples: head });

    let oldErr = 0;
    let newErr = 0;
    let newZone = 0;
    for (const s of shifts) {
      const val = check(rand, s);
      oldErr += evaluateValidation(oldModel, val, VIEW).meanErrorPctWidth / shifts.length;
      const m = evaluateValidation(newModel, val, VIEW);
      newErr += m.meanErrorPctWidth / shifts.length;
      newZone += m.zoneAccuracy / shifts.length;
    }
    console.log(`head turned after calibration: old ${oldErr.toFixed(1)}%, new ${newErr.toFixed(1)}% of width, new right area ${(newZone * 100).toFixed(0)}%`);
    // About 4 degrees of head turn throws the old model off; the new one barely notices.
    expect(newErr).toBeLessThan(oldErr / 2);
    expect(newErr).toBeLessThan(5);
    expect(newZone).toBeGreaterThan(0.9);
  });

  it('with the head still, the new calibration is at least as good as the old one', () => {
    const rand = mulberry32(17);
    const oldModel = fitCalibration(oldCalibration(rand), { aspect: ASPECT });
    const { train, head } = newCalibration(rand, 100);
    const newModel = fitCalibration(train.map((s) => s), { aspect: ASPECT, headSamples: head });
    const val = check(rand, { yaw: 0, pitch: 0 });
    const o = evaluateValidation(oldModel, val, VIEW);
    const n = evaluateValidation(newModel, val, VIEW);
    expect(n.meanErrorPctWidth).toBeLessThan(Math.max(o.meanErrorPctWidth * 1.3, 3));
    expect(n.meanErrXPct).toBeLessThan(4);
    expect(n.meanErrYPct).toBeLessThan(5);
  });

  it('learns to point with the head', () => {
    const rand = mulberry32(9);
    const { train, head } = newCalibration(rand);
    const model = fitCalibration(train, { aspect: ASPECT, headSamples: head });
    expect(model.head).not.toBeNull();
    // Point the nose at (0.8, 0.3) while looking there.
    const t: [number, number] = [0.8, 0.3];
    const h = { yaw: 0.85 * (t[0] - 0.5) * FOV_X, pitch: 0.8 * (t[1] - 0.5) * FOV_Y };
    const p = predictHead(model, person(t[0], t[1], h, mulberry32(1), 0))!;
    expect(Math.abs(p[0] - t[0])).toBeLessThan(0.08);
    expect(Math.abs(p[1] - t[1])).toBeLessThan(0.1);
  });
});

describe('reaching the edges', () => {
  it('undoes a squeeze towards the middle', () => {
    const targets = Array.from({ length: 200 }, (_, i) => 0.05 + (0.9 * i) / 199);
    const preds = targets.map((t) => 0.5 + 0.65 * (t - 0.5));
    const m = fitStretch(preds, targets);
    expect(mapAxis(m, 0.5 + 0.65 * (0.05 - 0.5))).toBeCloseTo(0.05, 2);
    expect(mapAxis(m, 0.5 + 0.65 * (0.95 - 0.5))).toBeCloseTo(0.95, 2);
    expect(mapAxis(m, 0.5)).toBeCloseTo(0.5, 2);
  });

  it('leaves a good fit alone and refuses nonsense', () => {
    const t = Array.from({ length: 100 }, (_, i) => i / 99);
    const same = fitStretch(t, t);
    expect(mapAxis(same, 0.3)).toBeCloseTo(0.3, 5);
    const flat = fitStretch(t.map(() => 0.5), t);
    expect(mapAxis(flat, 0.3)).toBeCloseTo(0.3, 5);
  });

  it('with noisy eyes, predictions still reach the edge areas', () => {
    const rand = mulberry32(13);
    const path = makeDotPath(ASPECT);
    const frames: PursuitFrame[] = [];
    for (let t = 0; t < path.totalMs; t += 33) frames.push({ t, features: person(...dotAt(path, t).p, still(rand), rand, 3) });
    const model = fitCalibration(pursuitSamples(frames, path, 0), { aspect: ASPECT });
    const left = predict(model, person(0.05, 0.5, { yaw: 0, pitch: 0 }, mulberry32(2), 0));
    const bottom = predict(model, person(0.5, 0.95, { yaw: 0, pitch: 0 }, mulberry32(2), 0));
    expect(left[0]).toBeLessThan(1 / 6);
    expect(bottom[1]).toBeGreaterThan(5 / 6);
  });
});

describe('drift correction', () => {
  it('learns a constant offset from known targets and ignores wild ones', () => {
    const d = new DriftCorrector(ASPECT);
    const truth: [number, number] = [0.06, -0.04];
    for (let i = 0; i < 300; i++) {
      const target: [number, number] = [0.3 + (i % 10) * 0.03, 0.2];
      const raw: [number, number] = [target[0] - truth[0], target[1] - truth[1]];
      d.observe(d.apply(raw), target, 0.02);
    }
    expect(d.offset[0]).toBeCloseTo(0.06, 2);
    expect(d.offset[1]).toBeCloseTo(-0.04, 2);
    const before = d.offset;
    expect(d.observe([0.1, 0.1], [0.9, 0.9], 0.5)).toBe(false);
    expect(d.offset).toEqual(before);
  });

  it('can be limited to observations close to the target (voice: you might be looking at the audience)', () => {
    const d = new DriftCorrector(ASPECT);
    expect(d.observe([0.3, 0.5], [0.5, 0.5], 0.5, 0.12)).toBe(false);
    expect(d.offset).toEqual([0, 0]);
    expect(d.observe([0.45, 0.5], [0.5, 0.5], 0.5, 0.12)).toBe(true);
    expect(d.offset[0]).toBeCloseTo(0.025, 5);
  });

  it('re-centres in one go and stays within limits', () => {
    const d = new DriftCorrector(ASPECT);
    expect(d.snap([[0.4, 0.3], [0.41, 0.31], [0.39, 0.29], [0.4, 0.3]], [0.5, 0.25])).toBe(true);
    expect(d.offset[0]).toBeCloseTo(0.1, 5);
    expect(d.offset[1]).toBeCloseTo(-0.05, 5);
    expect(d.snap([[0.4, 0.3]], [0.5, 0.25])).toBe(false);
    d.reset();
    for (let i = 0; i < 100; i++) d.observe(d.apply([0.5, 0.5]), [0.7, 0.5], 1);
    expect(d.offset[0]).toBeLessThanOrEqual(0.25);
  });
});
