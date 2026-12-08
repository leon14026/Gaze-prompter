/**
 * Streaming dispersion-threshold (I-DT) fixation detector.
 *
 * Keeps a sliding window of recent gaze samples. While the window's dispersion
 * (x-range + y-range) stays under the threshold the eyes are "fixating"; once
 * the window spans at least `minDurationMs` we report the window centroid.
 * A fast eye movement (saccade) breaks dispersion, shrinking the window, so no
 * fixation is reported until the eyes settle again.
 */

export interface Fixation {
  x: number;
  y: number;
  /** Timestamp (ms) of the first sample in the fixation window. */
  startT: number;
  /** Window length in ms. */
  durationMs: number;
}

interface Sample {
  t: number;
  x: number;
  y: number;
}

export interface FixationOptions {
  minDurationMs: number;
  /** Max dispersion in px (x-range + y-range). */
  dispersionPx: number;
  /** Samples older than this are dropped even if still within dispersion. */
  maxWindowMs: number;
}

export class FixationDetector {
  private buf: Sample[] = [];

  constructor(private opts: FixationOptions) {}

  setOptions(opts: Partial<FixationOptions>): void {
    this.opts = { ...this.opts, ...opts };
  }

  reset(): void {
    this.buf = [];
  }

  /** Feed one gaze sample. Returns the current fixation, or null if the eyes are moving. */
  update(t: number, x: number, y: number): Fixation | null {
    this.buf.push({ t, x, y });

    // Drop samples that are too old.
    while (this.buf.length > 1 && t - this.buf[0].t > this.opts.maxWindowMs) this.buf.shift();

    // Shrink from the front until dispersion is within the threshold.
    while (this.buf.length > 1 && this.dispersion() > this.opts.dispersionPx) this.buf.shift();

    return this.current();
  }

  /** The current fixation without feeding a new sample. */
  current(): Fixation | null {
    if (this.buf.length < 2) return null;
    const first = this.buf[0];
    const last = this.buf[this.buf.length - 1];
    const durationMs = last.t - first.t;
    if (durationMs < this.opts.minDurationMs) return null;

    let sx = 0;
    let sy = 0;
    for (const s of this.buf) {
      sx += s.x;
      sy += s.y;
    }
    const n = this.buf.length;
    return { x: sx / n, y: sy / n, startT: first.t, durationMs };
  }

  private dispersion(): number {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const s of this.buf) {
      if (s.x < minX) minX = s.x;
      if (s.x > maxX) maxX = s.x;
      if (s.y < minY) minY = s.y;
      if (s.y > maxY) maxY = s.y;
    }
    return maxX - minX + (maxY - minY);
  }
}
