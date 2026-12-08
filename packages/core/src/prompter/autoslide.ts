import { AUTO_SLIDE } from '../config';
import { slideForSection, type ParsedScript } from './script';

/**
 * Decides when speech should change the slide.
 *
 * The slide follows the part of the script you are speaking: it changes once you have said the
 * first words of the next slide's part (not before, and not on a single doubtful word). Going
 * backwards needs more evidence, and a slide key you pressed yourself wins for a few seconds.
 * Time is passed in, so this has no timers of its own.
 */
export class AutoSlide {
  private pending: { slide: number; since: number; wordsIn: number } | null = null;
  private graceUntil = -Infinity;

  constructor(private readonly script: ParsedScript) {}

  /**
   * The speaker is `wordsIn` words into `section` (0 = they have said its first word).
   * Returns the slide to show now, or null for no change.
   */
  hear(t: number, section: number | null, wordsIn: number, current: number, pageCount: number): number | null {
    if (t < this.graceUntil) {
      this.pending = null;
      return null;
    }
    const target = section === null ? null : slideForSection(this.script, section);
    if (target === null || target === current || target < 1 || target > pageCount) {
      this.pending = null;
      return null;
    }
    if (!this.pending || this.pending.slide !== target) this.pending = { slide: target, since: t, wordsIn };
    this.pending.wordsIn = Math.max(this.pending.wordsIn, wordsIn);
    return this.decide(t, current);
  }

  /** Time has passed with nothing new heard (see `wakeIn`). */
  tick(t: number, current: number): number | null {
    if (!this.pending || t < this.graceUntil) return null;
    if (this.pending.slide === current) {
      this.pending = null;
      return null;
    }
    return this.decide(t, current);
  }

  /** How long until a waiting change could be confirmed by time alone (ms), or null if none is waiting. */
  wakeIn(t: number, current: number): number | null {
    if (!this.pending || this.pending.slide === current) return null;
    const ms = this.pending.slide > current ? AUTO_SLIDE.forwardConfirmMs : AUTO_SLIDE.backConfirmMs;
    return Math.max(0, this.pending.since + ms - t);
  }

  /** The presenter changed the slide with a key or click. */
  manualChange(t: number): void {
    this.pending = null;
    this.graceUntil = t + AUTO_SLIDE.graceMs;
  }

  /** Forget everything (voice or the setting was turned off). */
  reset(): void {
    this.pending = null;
    this.graceUntil = -Infinity;
  }

  private decide(t: number, current: number): number | null {
    const p = this.pending;
    if (!p) return null;
    const forward = p.slide > current;
    const words = forward ? AUTO_SLIDE.forwardWords : AUTO_SLIDE.backWords;
    const ms = forward ? AUTO_SLIDE.forwardConfirmMs : AUTO_SLIDE.backConfirmMs;
    // `wordsIn` counts from 0, so "two words said" is wordsIn >= 1.
    if (p.wordsIn + 1 >= words || t - p.since >= ms) {
      this.pending = null;
      return p.slide;
    }
    return null;
  }
}
