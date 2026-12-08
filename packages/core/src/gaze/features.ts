/**
 * Turns one frame of MediaPipe FaceLandmarker output into a small numeric
 * feature vector describing where the eyes point relative to the head, plus
 * head pose. The calibration regression then maps this vector to a screen point.
 *
 * Landmark indices follow MediaPipe's 478-point face mesh (468 face points +
 * 10 iris points). Indices 468 and 473 are the two iris centres.
 */

export interface Landmark {
  x: number;
  y: number;
  z?: number;
}

export interface FaceFrame {
  /** 478 landmarks, x/y normalised to the image. */
  landmarks: ArrayLike<Landmark>;
  /** 4x4 facial transformation matrix, column-major (16 numbers), if available. */
  matrix?: ArrayLike<number> | null;
  /** Blendshape scores by name (eyeBlinkLeft, eyeLookInLeft, ...), if available. */
  blendshapes?: Record<string, number> | null;
  /** Image size in px, so geometry is computed in true (not stretched) pixels. */
  width: number;
  height: number;
}

export const LANDMARK = {
  RIGHT_IRIS: 468,
  LEFT_IRIS: 473,
  NOSE_BRIDGE: 168,
  /** Subject's right eye appears on the image-left: outer corner 33, inner corner 133. */
  R_OUTER: 33,
  R_INNER: 133,
  R_UP: 159,
  R_LOW: 145,
  /** Subject's left eye appears on the image-right: inner corner 362, outer corner 263. */
  L_INNER: 362,
  L_OUTER: 263,
  L_UP: 386,
  L_LOW: 374,
} as const;

/** Order of the feature vector. */
export const FEATURE_NAMES = ['ex', 'ey', 'vr', 'bx', 'by', 'yaw', 'pitch', 'fx', 'fy', 'scale'] as const;
export const FEATURE_COUNT = FEATURE_NAMES.length;

/** Index of each feature in the vector. */
export const F = {
  /** Iris offset along the eye axis (horizontal), in eye widths. */
  EX: 0,
  /** Iris offset across the eye axis (vertical), in eye widths. */
  EY: 1,
  /** Iris position between upper and lower lid, 0 (top) .. 1 (bottom). */
  VR: 2,
  /** Horizontal gaze from blendshapes (eyeLookIn/Out). */
  BX: 3,
  /** Vertical gaze from blendshapes (eyeLookUp/Down). */
  BY: 4,
  YAW: 5,
  PITCH: 6,
  /** Nose-bridge position in the camera image (normalised). */
  FX: 7,
  FY: 8,
  /** Face size in the image (eye-corner distance / image width): grows as you lean in. */
  SCALE: 9,
} as const;

/** Smallest meaningful variation per feature; stops calibration amplifying pure noise. */
// Head pose and position get generous floors: if calibration saw them barely change, a small change later
// must not be read as a big one. Face size barely changes in calibration, so its floor is the largest.
export const FEATURE_MIN_STD: readonly number[] = [0.005, 0.005, 0.02, 0.02, 0.02, 0.03, 0.03, 0.02, 0.02, 0.03];

export type FeatureStatus = 'ok' | 'no-face' | 'blink' | 'bad-geometry';

export interface FeatureResult {
  status: FeatureStatus;
  /** Feature vector (only present when status is 'ok'). */
  features: number[] | null;
  /** Distance between the outer eye corners, as a fraction of image width. */
  interOcular: number;
  /** Mean eye opening (height / width) of both eyes. */
  eyeOpen: number;
}

interface Pt {
  x: number;
  y: number;
}

interface EyeSpec {
  /** Corner appearing on the image-left, then image-right (so axis u points image-right). */
  left: number;
  right: number;
  up: number;
  low: number;
  iris: number;
}

const RIGHT_EYE: EyeSpec = {
  left: LANDMARK.R_OUTER,
  right: LANDMARK.R_INNER,
  up: LANDMARK.R_UP,
  low: LANDMARK.R_LOW,
  iris: LANDMARK.RIGHT_IRIS,
};

const LEFT_EYE: EyeSpec = {
  left: LANDMARK.L_INNER,
  right: LANDMARK.L_OUTER,
  up: LANDMARK.L_UP,
  low: LANDMARK.L_LOW,
  iris: LANDMARK.LEFT_IRIS,
};

interface EyeFeat {
  ex: number;
  ey: number;
  vr: number;
  open: number;
  /** Eye width in px: shrinks for the far eye when the head turns. */
  width: number;
}

function eyeFeatures(lm: ArrayLike<Landmark>, W: number, H: number, s: EyeSpec): EyeFeat | null {
  const pt = (i: number): Pt => ({ x: lm[i].x * W, y: lm[i].y * H });
  const a = pt(s.left);
  const b = pt(s.right);
  const ux = b.x - a.x;
  const uy = b.y - a.y;
  const w = Math.hypot(ux, uy);
  if (!(w > 4)) return null;

  // Unit vectors: u along the eye (towards image-right), v perpendicular (towards image-down).
  const uhx = ux / w;
  const uhy = uy / w;
  const vhx = -uhy;
  const vhy = uhx;

  const cx = (a.x + b.x) / 2;
  const cy = (a.y + b.y) / 2;
  const iris = pt(s.iris);
  const up = pt(s.up);
  const low = pt(s.low);

  const along = (p: Pt) => (p.x - cx) * uhx + (p.y - cy) * uhy;
  const across = (p: Pt) => (p.x - cx) * vhx + (p.y - cy) * vhy;

  const ex = along(iris) / w;
  const viris = across(iris);
  const vu = across(up);
  const vl = across(low);
  const opening = vl - vu;
  const open = opening / w;
  const vr = open > 0.02 ? (viris - vu) / opening : 0.5;

  return { ex, ey: viris / w, vr, open, width: w };
}

/** Facing direction from the 4x4 transform: yaw/pitch in radians. */
function headAngles(matrix: ArrayLike<number> | null | undefined): [number, number] {
  if (!matrix || matrix.length < 16) return [0, 0];
  // Third column (indices 8, 9, 10) is the face's forward axis in camera space.
  let fx = matrix[8];
  let fy = matrix[9];
  let fz = matrix[10];
  const n = Math.hypot(fx, fy, fz);
  if (!(n > 1e-9)) return [0, 0];
  fx /= n;
  fy /= n;
  fz /= n;
  // |fz| avoids a +/-pi wrap whichever way the model's z axis points.
  return [Math.atan2(fx, Math.abs(fz)), Math.atan2(fy, Math.hypot(fx, fz))];
}

export interface FeatureOptions {
  /** Eye opening ratio below which we call it a blink. */
  blinkOpenRatio: number;
  /** Blink blendshape score above which we call it a blink. */
  blinkBlendshape: number;
}

const DEFAULT_FEATURE_OPTIONS: FeatureOptions = { blinkOpenRatio: 0.1, blinkBlendshape: 0.55 };

export function extractFeatures(frame: FaceFrame, options: Partial<FeatureOptions> = {}): FeatureResult {
  const opts = { ...DEFAULT_FEATURE_OPTIONS, ...options };
  const { landmarks: lm, width: W, height: H } = frame;
  const empty = (status: FeatureStatus, interOcular = 0, eyeOpen = 0): FeatureResult => ({
    status,
    features: null,
    interOcular,
    eyeOpen,
  });

  if (!lm || lm.length < 478 || !(W > 0) || !(H > 0)) return empty('no-face');

  const right = eyeFeatures(lm, W, H, RIGHT_EYE);
  const left = eyeFeatures(lm, W, H, LEFT_EYE);
  const interOcular = Math.hypot(
    (lm[LANDMARK.R_OUTER].x - lm[LANDMARK.L_OUTER].x) * W,
    (lm[LANDMARK.R_OUTER].y - lm[LANDMARK.L_OUTER].y) * H,
  ) / W;
  if (!right || !left) return empty('bad-geometry', interOcular);

  const eyeOpen = (right.open + left.open) / 2;
  const bs = frame.blendshapes ?? null;
  const g = (name: string) => (bs && typeof bs[name] === 'number' ? bs[name] : 0);

  const blinking =
    Math.min(right.open, left.open) < opts.blinkOpenRatio ||
    Math.max(g('eyeBlinkLeft'), g('eyeBlinkRight')) > opts.blinkBlendshape;
  if (blinking) return empty('blink', interOcular, eyeOpen);

  // Horizontal blendshape gaze towards the subject's right: the left eye looking "in"
  // pairs with the right eye looking "out" (and vice versa). Sign is arbitrary but consistent.
  const bx =
    (g('eyeLookInLeft') + g('eyeLookOutRight') - g('eyeLookOutLeft') - g('eyeLookInRight')) / 2;
  const by =
    (g('eyeLookUpLeft') + g('eyeLookUpRight') - g('eyeLookDownLeft') - g('eyeLookDownRight')) / 2;

  const [yaw, pitch] = headAngles(frame.matrix);
  const nose = lm[LANDMARK.NOSE_BRIDGE];

  // Trust each eye by how well it is seen: a narrower (turned-away) or half-closed eye counts for less.
  const trust = (e: EyeFeat) => e.width * Math.min(1, Math.max(0.2, e.open / 0.25));
  const wr = trust(right);
  const wl = trust(left);
  const mix = (a: number, b: number) => (a * wr + b * wl) / (wr + wl);

  const features = [
    mix(right.ex, left.ex),
    mix(right.ey, left.ey),
    mix(right.vr, left.vr),
    bx,
    by,
    yaw,
    pitch,
    nose.x,
    nose.y,
    interOcular,
  ];

  if (features.some((v) => !Number.isFinite(v))) return empty('bad-geometry', interOcular, eyeOpen);
  return { status: 'ok', features, interOcular, eyeOpen };
}
