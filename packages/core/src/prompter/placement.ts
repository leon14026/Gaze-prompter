/**
 * Decides which cell of the 3x3 grid the script panel sits in.
 *
 * The key problem: reading moves your eyes, so a panel that simply followed gaze
 * would run away from you. The rules that prevent that:
 *
 *  - While your gaze is inside the panel (plus a margin) the panel never moves.
 *  - To move, you must hold a fixation in a *different* cell for `dwellMs`.
 *  - After a move there is a cooldown.
 *  - If the face is lost, or the panel is pinned, nothing moves.
 */
import {
  type Point,
  type Rect,
  type Zone,
  clamp,
  inflateRect,
  pointInRect,
  sameZone,
  zoneCell,
  zoneOf,
} from '../geometry';
import { DEFAULT_SETTINGS, PLACEMENT } from '../config';

export interface PanelSize {
  w: number;
  h: number;
}

/** Panel rectangle for a zone: centred on the cell, kept inside the viewport. */
export function panelRectForZone(
  zone: Zone,
  vw: number,
  vh: number,
  size: PanelSize,
  edgeGap: number = PLACEMENT.edgeGapPx,
): Rect {
  const cell = zoneCell(zone, vw, vh);
  const w = Math.min(size.w, vw - 2 * edgeGap);
  const h = Math.min(size.h, vh - 2 * edgeGap);
  const x = clamp(cell.x + cell.w / 2 - w / 2, edgeGap, vw - w - edgeGap);
  const y = clamp(cell.y + cell.h / 2 - h / 2, edgeGap, vh - h - edgeGap);
  return { x, y, w, h };
}

export interface PlacementOptions {
  dwellMs: number;
  cooldownMs: number;
  panelMarginPx: number;
  candidateStaleMs: number;
}

export const DEFAULT_PLACEMENT_OPTIONS: PlacementOptions = {
  dwellMs: DEFAULT_SETTINGS.dwellMs,
  cooldownMs: DEFAULT_SETTINGS.moveCooldownMs,
  panelMarginPx: PLACEMENT.panelMarginPx,
  candidateStaleMs: PLACEMENT.candidateStaleMs,
};

export interface PlacementInput {
  /** Timestamp in ms. */
  t: number;
  /** Current fixation centroid in viewport px, or null while the eyes are moving. */
  fixation: Point | null;
  /**
   * When the current fixation began (ms). If given, the dwell is counted from here, so the panel
   * moves `dwellMs` after your eyes settled rather than `dwellMs` after the detector noticed.
   */
  fixationStartT?: number;
  /** False when the face is lost: the engine freezes and forgets any candidate. */
  faceOk: boolean;
  viewport: { w: number; h: number };
  /** Where the panel currently is. */
  panelRect: Rect;
}

export interface PlacementEvent {
  type: 'move';
  from: Zone;
  to: Zone;
}

interface Candidate {
  zone: Zone;
  since: number;
  lastSeen: number;
}

export class PlacementEngine {
  zone: Zone;
  private pinnedFlag = false;
  private candidate: Candidate | null = null;
  private cooldownUntil = -Infinity;
  private lastT = 0;
  private opts: PlacementOptions;

  constructor(options: Partial<PlacementOptions> = {}, initial: Zone = { col: 1, row: 0 }) {
    this.opts = { ...DEFAULT_PLACEMENT_OPTIONS, ...options };
    this.zone = initial;
  }

  get pinned(): boolean {
    return this.pinnedFlag;
  }

  get state(): 'reading' | 'candidate' {
    return this.candidate ? 'candidate' : 'reading';
  }

  get candidateZone(): Zone | null {
    return this.candidate ? this.candidate.zone : null;
  }

  /** 0..1 progress of the current candidate towards the dwell time. */
  get progress(): number {
    if (!this.candidate) return 0;
    return clamp((this.lastT - this.candidate.since) / this.opts.dwellMs, 0, 1);
  }

  setOptions(options: Partial<PlacementOptions>): void {
    this.opts = { ...this.opts, ...options };
  }

  setPinned(pinned: boolean): void {
    this.pinnedFlag = pinned;
    if (pinned) this.candidate = null;
  }

  /** Move the panel directly (e.g. from a hotkey). Starts the cooldown. */
  moveTo(zone: Zone, t = this.lastT): void {
    this.zone = zone;
    this.candidate = null;
    this.cooldownUntil = t + this.opts.cooldownMs;
  }

  update(input: PlacementInput): PlacementEvent | null {
    const { t, fixation, faceOk, viewport, panelRect, fixationStartT } = input;
    this.lastT = t;

    if (this.pinnedFlag || !faceOk) {
      this.candidate = null;
      return null;
    }

    if (this.candidate && t - this.candidate.lastSeen > this.opts.candidateStaleMs) this.candidate = null;
    if (!fixation) return null; // saccade or blink: neither confirms nor cancels

    // Reading inside the panel (with margin): locked.
    if (pointInRect(fixation, inflateRect(panelRect, this.opts.panelMarginPx))) {
      this.candidate = null;
      return null;
    }

    const z = zoneOf(fixation.x, fixation.y, viewport.w, viewport.h);

    // Outside the panel but still in the panel's own cell: not a request to move.
    if (sameZone(z, this.zone)) {
      this.candidate = null;
      return null;
    }

    if (t < this.cooldownUntil) {
      this.candidate = null;
      return null;
    }

    if (!this.candidate || !sameZone(this.candidate.zone, z)) {
      this.candidate = { zone: z, since: Math.min(t, fixationStartT ?? t), lastSeen: t };
      return null;
    }

    this.candidate.lastSeen = t;
    if (t - this.candidate.since >= this.opts.dwellMs) {
      const from = this.zone;
      this.zone = z;
      this.candidate = null;
      this.cooldownUntil = t + this.opts.cooldownMs;
      return { type: 'move', from, to: z };
    }
    return null;
  }
}
