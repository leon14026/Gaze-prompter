/**
 * Voice activity detection from audio level (dBFS), one reading every ~20 ms.
 *
 * It learns the room's background level, then says whether someone is speaking.
 * It runs on raw audio, not on the recogniser, so stopping is fast.
 *
 *   speaking --(quiet for stopDelayMs)--> pausing --(quiet for idleMs)--> idle
 *
 * Short gaps between words are shorter than stopDelayMs and do not count.
 * This is an energy-based detector; if room noise causes false triggers in practice,
 * the plan is to swap in a small neural VAD behind the same interface.
 */

export type VadState = 'idle' | 'speaking' | 'pausing';

export interface VadOptions {
  /** Quiet this long after speech and we are "pausing" (ms). */
  stopDelayMs: number;
  /** Quiet this long after speech and we are "idle" (ms). */
  idleMs: number;
  /** Loud this long before we believe it is speech, not a click (ms). */
  onsetMs: number;
  /** Speech starts this many dB above the background level... */
  startMarginDb: number;
  /** ...and counts as continuing while above this many dB over it. */
  holdMarginDb: number;
  /** Never treat anything below this level as speech (dBFS). */
  minThresholdDb: number;
}

export const DEFAULT_VAD: VadOptions = {
  stopDelayMs: 300,
  idleMs: 1500,
  onsetMs: 60,
  startMarginDb: 10,
  holdMarginDb: 6,
  minThresholdDb: -55,
};

export class Vad {
  private opts: VadOptions;
  private floor = -70;
  private floorReady = false;
  private firstT: number | null = null;
  private calibrationLevels: number[] = [];
  private _state: VadState = 'idle';
  private loudSince: number | null = null;
  private lastLoud = -Infinity;

  constructor(opts: Partial<VadOptions> = {}) {
    this.opts = { ...DEFAULT_VAD, ...opts };
  }

  setOptions(o: Partial<VadOptions>): void {
    this.opts = { ...this.opts, ...o };
  }

  get state(): VadState {
    return this._state;
  }

  /** Background level estimate in dBFS. */
  get noiseFloorDb(): number {
    return this.floor;
  }

  get startThresholdDb(): number {
    return Math.max(this.opts.minThresholdDb, this.floor + this.opts.startMarginDb);
  }

  get holdThresholdDb(): number {
    return Math.max(this.opts.minThresholdDb - 3, this.floor + this.opts.holdMarginDb);
  }

  /** Milliseconds since the last loud sample. */
  quietMs(t: number): number {
    return t - this.lastLoud;
  }

  reset(): void {
    this.floor = -70;
    this.floorReady = false;
    this.firstT = null;
    this.calibrationLevels = [];
    this._state = 'idle';
    this.loudSince = null;
    this.lastLoud = -Infinity;
  }

  /** Feed one level reading. Returns the state after it. */
  update(tMs: number, levelDb: number): VadState {
    if (this.firstT === null) this.firstT = tMs;

    // The first ~1.5 s: learn the background (use a low percentile in case speech starts right away).
    if (!this.floorReady) {
      this.calibrationLevels.push(levelDb);
      if (tMs - this.firstT >= 1500 && this.calibrationLevels.length >= 20) {
        const sorted = [...this.calibrationLevels].sort((a, b) => a - b);
        this.floor = sorted[Math.floor(sorted.length * 0.2)];
        this.floorReady = true;
        this.calibrationLevels = [];
      } else {
        // Provisional floor so speech can still be detected during calibration.
        this.floor = Math.min(-45, Math.min(...this.calibrationLevels) + 1);
      }
    }

    const speaking = this._state === 'speaking';
    const thr = speaking ? this.holdThresholdDb : this.startThresholdDb;
    const loud = levelDb >= thr;

    if (loud) {
      this.lastLoud = tMs;
      if (speaking) {
        this.loudSince = null;
      } else {
        if (this.loudSince === null) this.loudSince = tMs;
        if (tMs - this.loudSince >= this.opts.onsetMs) {
          this._state = 'speaking';
          this.loudSince = null;
        }
      }
    } else {
      this.loudSince = null;
      // Learn the background while quiet: follow drops fast, rises slowly.
      if (this.floorReady) {
        const k = levelDb < this.floor ? 0.2 : 0.005;
        this.floor += (levelDb - this.floor) * k;
      }
      const quiet = tMs - this.lastLoud;
      if (this._state === 'speaking' && quiet >= this.opts.stopDelayMs) this._state = 'pausing';
      if (this._state === 'pausing' && quiet >= this.opts.idleMs) this._state = 'idle';
    }

    return this._state;
  }
}
