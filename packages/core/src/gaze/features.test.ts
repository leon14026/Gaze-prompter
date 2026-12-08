import { describe, expect, it } from 'vitest';
import { F, FEATURE_COUNT, LANDMARK, extractFeatures, type FaceFrame, type Landmark } from './features';

const W = 640;
const H = 480;

/** A synthetic frontal face on a 640x480 image, with controllable iris offsets (px). */
function makeFrame(opts: { irisDx?: number; irisDy?: number; lidOpen?: number; blendshapes?: Record<string, number>; matrix?: number[] } = {}): FaceFrame {
  const { irisDx = 0, irisDy = 0, lidOpen = 12 } = opts;
  const lm: Landmark[] = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5 }));
  const set = (i: number, x: number, y: number) => {
    lm[i] = { x: x / W, y: y / H };
  };

  // Subject's right eye (image-left): corners 60px apart.
  set(LANDMARK.R_OUTER, 200, 240);
  set(LANDMARK.R_INNER, 260, 240);
  set(LANDMARK.R_UP, 230, 240 - lidOpen);
  set(LANDMARK.R_LOW, 230, 240 + lidOpen);
  set(LANDMARK.RIGHT_IRIS, 230 + irisDx, 240 + irisDy);

  // Subject's left eye (image-right).
  set(LANDMARK.L_INNER, 380, 240);
  set(LANDMARK.L_OUTER, 440, 240);
  set(LANDMARK.L_UP, 410, 240 - lidOpen);
  set(LANDMARK.L_LOW, 410, 240 + lidOpen);
  set(LANDMARK.LEFT_IRIS, 410 + irisDx, 240 + irisDy);

  set(LANDMARK.NOSE_BRIDGE, 320, 235);
  return { landmarks: lm, width: W, height: H, blendshapes: opts.blendshapes ?? null, matrix: opts.matrix ?? null };
}

describe('extractFeatures', () => {
  it('returns a full vector for a centred gaze', () => {
    const r = extractFeatures(makeFrame());
    expect(r.status).toBe('ok');
    expect(r.features).toHaveLength(FEATURE_COUNT);
    const f = r.features!;
    expect(f[F.EX]).toBeCloseTo(0, 6);
    expect(f[F.EY]).toBeCloseTo(0, 6);
    expect(f[F.VR]).toBeCloseTo(0.5, 6);
    expect(f[F.FX]).toBeCloseTo(0.5, 6);
    expect(f[F.FY]).toBeCloseTo(235 / H, 6);
    expect(r.interOcular).toBeCloseTo(240 / W, 6);
  });

  it('measures iris offset in eye widths, with the same sign for both eyes', () => {
    const f = extractFeatures(makeFrame({ irisDx: 6, irisDy: 4 })).features!;
    expect(f[F.EX]).toBeCloseTo(6 / 60, 6); // 6px / 60px eye width, towards image-right
    expect(f[F.EY]).toBeCloseTo(4 / 60, 6); // towards image-down
    expect(f[F.VR]).toBeCloseTo((4 + 12) / 24, 6);
  });

  it('moves in the opposite direction for the opposite shift', () => {
    const f = extractFeatures(makeFrame({ irisDx: -6, irisDy: -4 })).features!;
    expect(f[F.EX]).toBeCloseTo(-0.1, 6);
    expect(f[F.EY]).toBeCloseTo(-4 / 60, 6);
  });

  it('flags a blink from lid closure', () => {
    const r = extractFeatures(makeFrame({ lidOpen: 1 }));
    expect(r.status).toBe('blink');
    expect(r.features).toBeNull();
  });

  it('flags a blink from blendshapes', () => {
    const r = extractFeatures(makeFrame({ blendshapes: { eyeBlinkLeft: 0.9, eyeBlinkRight: 0.8 } }));
    expect(r.status).toBe('blink');
  });

  it('derives blendshape gaze with consistent left/right pairing', () => {
    // Looking towards the subject's right: left eye "in", right eye "out".
    const right = extractFeatures(makeFrame({ blendshapes: { eyeLookInLeft: 0.6, eyeLookOutRight: 0.6 } })).features!;
    expect(right[F.BX]).toBeCloseTo(0.6, 6);
    const left = extractFeatures(makeFrame({ blendshapes: { eyeLookOutLeft: 0.4, eyeLookInRight: 0.4 } })).features!;
    expect(left[F.BX]).toBeCloseTo(-0.4, 6);
    const up = extractFeatures(makeFrame({ blendshapes: { eyeLookUpLeft: 0.5, eyeLookUpRight: 0.5 } })).features!;
    expect(up[F.BY]).toBeCloseTo(0.5, 6);
  });

  it('computes yaw and pitch from the transform matrix (column-major forward axis)', () => {
    const yaw = (20 * Math.PI) / 180;
    // Forward axis = third column = indices 8, 9, 10.
    const m = [1, 0, 0, 0, 0, 1, 0, 0, Math.sin(yaw), 0, Math.cos(yaw), 0, 0, 0, 0, 1];
    const f = extractFeatures(makeFrame({ matrix: m })).features!;
    expect(f[F.YAW]).toBeCloseTo(yaw, 6);
    expect(f[F.PITCH]).toBeCloseTo(0, 6);

    const pitch = (-10 * Math.PI) / 180;
    const m2 = [1, 0, 0, 0, 0, 1, 0, 0, 0, Math.sin(pitch), Math.cos(pitch), 0, 0, 0, 0, 1];
    expect(extractFeatures(makeFrame({ matrix: m2 })).features![F.PITCH]).toBeCloseTo(pitch, 6);
  });

  it('does not wrap yaw if the model z axis points away from the camera', () => {
    const m = [1, 0, 0, 0, 0, 1, 0, 0, 0.1, 0, -0.995, 0, 0, 0, 0, 1];
    const yaw = extractFeatures(makeFrame({ matrix: m })).features![F.YAW];
    expect(Math.abs(yaw)).toBeLessThan(0.2);
  });

  it('rejects a frame without iris landmarks', () => {
    const frame = makeFrame();
    frame.landmarks = Array.from(frame.landmarks as Landmark[]).slice(0, 468);
    expect(extractFeatures(frame).status).toBe('no-face');
  });
});
