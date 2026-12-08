/**
 * Gaze-driven scrolling. When you read near the bottom of the panel for a moment,
 * the script scrolls so the line you were reading rises towards the top third.
 * Looking away (or out of the panel) resets the timer, so it never scrolls when
 * you aren't reading.
 */
import { type Point, type Rect, pointInRect } from '../geometry';
import { SCROLL } from '../config';

export interface ScrollOptions {
  triggerFraction: number;
  holdMs: number;
  targetFraction: number;
  cooldownMs: number;
}

export const DEFAULT_SCROLL_OPTIONS: ScrollOptions = { ...SCROLL };

export class GazeScroller {
  enabled = true;
  private holdStart: number | null = null;
  private cooldownUntil = -Infinity;
  private opts: ScrollOptions;

  constructor(options: Partial<ScrollOptions> = {}) {
    this.opts = { ...DEFAULT_SCROLL_OPTIONS, ...options };
  }

  reset(): void {
    this.holdStart = null;
  }

  /**
   * @returns how many px to scroll the content by (positive = scroll down), or 0.
   */
  update(t: number, fixation: Point | null, panelRect: Rect): number {
    if (!this.enabled || !fixation || !pointInRect(fixation, panelRect)) {
      this.holdStart = null;
      return 0;
    }
    const rel = (fixation.y - panelRect.y) / panelRect.h;
    if (rel < this.opts.triggerFraction) {
      this.holdStart = null;
      return 0;
    }
    if (this.holdStart === null) this.holdStart = t;
    if (t - this.holdStart < this.opts.holdMs || t < this.cooldownUntil) return 0;

    this.holdStart = null;
    this.cooldownUntil = t + this.opts.cooldownMs;
    return (rel - this.opts.targetFraction) * panelRect.h;
  }
}
