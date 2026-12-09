/**
 * Eye crops for the training-data recorder: a small, straightened, grayscale picture of each
 * eye, cut from the camera image using the face landmarks. Only made while recording.
 *
 * Each crop is EYE_W x EYE_H pixels, centred between the eye corners, rotated so the corners are
 * level, and EYE_SPAN times as wide as the corner-to-corner distance (so lids and brows show).
 */
import type { NormPoint } from './tracker';

export const EYE_W = 60;
export const EYE_H = 36;
export const EYE_SPAN = 1.6;
/** Bytes per frame: right eye then left eye (the person's right and left), one byte per pixel. */
export const EYES_BYTES = EYE_W * EYE_H * 2;

let canvas: HTMLCanvasElement | null = null;

/**
 * `marks` is the tracker's [rightIris, leftIris, rightOuter, rightInner, leftInner, leftOuter],
 * in normalised image coordinates. Returns null if the source has no picture yet.
 */
export function cropEyes(source: CanvasImageSource, srcW: number, srcH: number, marks: NormPoint[]): Uint8Array | null {
  if (!srcW || !srcH || marks.length < 6) return null;
  canvas ??= Object.assign(document.createElement('canvas'), { width: EYE_W, height: EYE_H });
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  const out = new Uint8Array(EYES_BYTES);
  const eyes: [NormPoint, NormPoint][] = [
    [marks[2], marks[3]],
    [marks[4], marks[5]],
  ];
  for (let e = 0; e < 2; e++) {
    const [a, b] = eyes[e];
    const ax = a.x * srcW;
    const ay = a.y * srcH;
    const bx = b.x * srcW;
    const by = b.y * srcH;
    // Always measure from the image-left corner to the image-right corner, so crops are not mirrored.
    const [lx, ly, rx, ry] = ax <= bx ? [ax, ay, bx, by] : [bx, by, ax, ay];
    const dist = Math.hypot(rx - lx, ry - ly);
    if (dist < 2) return null;
    const angle = Math.atan2(ry - ly, rx - lx);
    const scale = EYE_W / (dist * EYE_SPAN);
    const cx = (lx + rx) / 2;
    const cy = (ly + ry) / 2;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, EYE_W, EYE_H);
    // Canvas transform: move the eye centre to the crop centre, undo the tilt, scale.
    ctx.translate(EYE_W / 2, EYE_H / 2);
    ctx.scale(scale, scale);
    ctx.rotate(-angle);
    ctx.translate(-cx, -cy);
    try {
      ctx.drawImage(source, 0, 0, srcW, srcH);
    } catch {
      return null;
    }
    const px = ctx.getImageData(0, 0, EYE_W, EYE_H).data;
    const base = e * EYE_W * EYE_H;
    for (let i = 0, j = 0; j < EYE_W * EYE_H; i += 4, j++) {
      out[base + j] = Math.round(0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]);
    }
  }
  return out;
}
