/**
 * Live drift correction. After calibration, shifting in your seat moves every gaze estimate by
 * roughly the same amount, which leaves the panel stuck in the wrong place. Whenever we know
 * where you are looking (the word you are saying, the text you are reading, a word you click,
 * or the re-centre dot) the difference is folded into a small offset that is added to every
 * estimate. Coordinates are normalised to the viewport (0..1).
 */
import { DRIFT } from '../config';
import { clamp, median } from '../geometry';

export class DriftCorrector {
  private ox = 0;
  private oy = 0;

  /** Viewport width / height, so a vertical error is measured in the same units as a horizontal one. */
  constructor(private aspect = 16 / 9) {}

  setAspect(aspect: number): void {
    this.aspect = aspect;
  }

  get offset(): [number, number] {
    return [this.ox, this.oy];
  }

  apply(p: [number, number]): [number, number] {
    return [p[0] + this.ox, p[1] + this.oy];
  }

  /**
   * `seen` is the corrected estimate, `target` where you were really looking; `weight` (0..1) is
   * how much to trust this one observation. Returns false if it was too far off to be believable.
   */
  observe(seen: [number, number], target: [number, number], weight: number, maxResidual: number = DRIFT.maxResidual): boolean {
    const dx = target[0] - seen[0];
    const dy = target[1] - seen[1];
    if (Math.hypot(dx, dy / this.aspect) > maxResidual) return false;
    this.ox = clamp(this.ox + weight * dx, -DRIFT.maxOffset, DRIFT.maxOffset);
    this.oy = clamp(this.oy + weight * dy, -DRIFT.maxOffset * 1.5, DRIFT.maxOffset * 1.5);
    return true;
  }

  /** Re-centre from several estimates taken while you looked at one known point. */
  snap(seen: [number, number][], target: [number, number]): boolean {
    if (seen.length < 3) return false;
    const mx = median(seen.map((p) => p[0]));
    const my = median(seen.map((p) => p[1]));
    const dx = target[0] - mx;
    const dy = target[1] - my;
    if (Math.hypot(dx, dy / this.aspect) > DRIFT.maxSnap) return false;
    this.ox = clamp(this.ox + dx, -DRIFT.maxOffset, DRIFT.maxOffset);
    this.oy = clamp(this.oy + dy, -DRIFT.maxOffset * 1.5, DRIFT.maxOffset * 1.5);
    return true;
  }

  reset(): void {
    this.ox = 0;
    this.oy = 0;
  }
}
