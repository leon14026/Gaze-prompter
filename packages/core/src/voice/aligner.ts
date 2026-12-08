/**
 * Finds your place in the script from what the speech recogniser hears.
 *
 * The recogniser gives a running guess of the current utterance ("our", "our goal",
 * "our goal is"...) and later a final version. We re-run the whole guess from the last
 * confirmed position every time, so a revised guess can never leave us stranded.
 *
 * Each new spoken word is matched against a window of script words around the current
 * position using a small local alignment (Smith-Waterman style):
 *   exact match +3 (+1.5 for stopwords), sound-alike +2 (+1), mismatch or gap -1.
 *
 * What counts as "moved on" depends on how far ahead the match is:
 *   1-3 words ahead:   one solid word (the normal case, reading along)
 *   4-8 words ahead:   about two words
 *   9-60 ahead, or up to 10 back: four or more consecutive matching words (a skip or a repeat)
 *   anywhere else in the script:  five or more consecutive matching words (found by a wider
 *                                 search that runs only when the nearby search finds nothing)
 * That is what stops a stray "the" in an ad-lib, or a repeated phrase, from yanking
 * the script around.
 */
import { SOFT_FILLERS, normalizeSpeech } from './normalize';
import { phoneticKey } from './phonetic';
import type { AlignToken } from './scriptIndex';

export type Sensitivity = 'low' | 'medium' | 'high';

export interface AlignerOptions {
  /** How far behind / ahead of the current position to look (in tokens). */
  windowBack: number;
  windowForward: number;
  /** How many of the latest spoken words are aligned together. */
  tail: number;
  sensitivity: Sensitivity;
  /** Spoken words in a row with no match before we report "lost". */
  lostAfter: number;
  /** ...and before we search the whole script. */
  widenAfter: number;
}

export const DEFAULT_ALIGNER: AlignerOptions = {
  windowBack: 10,
  windowForward: 60,
  tail: 6,
  sensitivity: 'medium',
  lostAfter: 8,
  widenAfter: 16,
};

const SENS: Record<Sensitivity, number> = { low: 1.3, medium: 1, high: 0.8 };

interface SpokenToken {
  norm: string;
  key: string;
  soft: boolean;
}

export interface AlignResult {
  /** Index of the token the speaker is at now (tentative while the utterance is still open). -1 = before the start. */
  position: number;
  /** Position confirmed by finished utterances. */
  committed: number;
  /** Tokens moved since the last call (can be negative or 0). */
  delta: number;
  /** True if the last spoken word advanced the position. */
  advanced: boolean;
  /** True when the speaker seems to be off-script (ad-lib, question, noise). */
  lost: boolean;
  /** The position moved by more than a few words in one go (a skip or a rewind). */
  jumped: boolean;
}

function similar(a: string, b: string): boolean {
  if (a.length < 4 || b.length < 4) return false;
  if (Math.abs(a.length - b.length) > 3) return false;
  return a.startsWith(b) || b.startsWith(a);
}

function pairScore(s: SpokenToken, w: AlignToken): number {
  if (s.norm === w.norm) return w.content ? 3 : 1.5;
  if (s.key.length >= 2 && s.key === w.key) return w.content ? 2 : 1;
  if (similar(s.norm, w.norm)) return w.content ? 2 : 1;
  return -1;
}

export class Aligner {
  private readonly tokens: AlignToken[];
  private opts: AlignerOptions;
  private committed = -1;
  private tentative = -1;
  private open: number | null = null;
  private baseUnmatched = 0;
  private unmatched = 0;
  /** Steps already computed for the open utterance, so a longer guess only needs its new words processed. */
  private memo: { id: number; words: string[]; ts: number[]; uns: number[]; jp: boolean[]; adv: boolean[] } | null = null;

  constructor(tokens: AlignToken[], opts: Partial<AlignerOptions> = {}) {
    this.tokens = tokens;
    this.opts = { ...DEFAULT_ALIGNER, ...opts };
  }

  setOptions(o: Partial<AlignerOptions>): void {
    this.opts = { ...this.opts, ...o };
    this.memo = null;
  }

  get position(): number {
    return this.tentative;
  }

  get committedPosition(): number {
    return this.committed;
  }

  get lost(): boolean {
    return this.unmatched >= this.opts.lostAfter;
  }

  /** Put the speaker at a known place (re-anchor, slide change, or start). The next word follows `pos`. */
  moveTo(pos: number): void {
    const p = Math.max(-1, Math.min(this.tokens.length - 1, Math.trunc(pos)));
    this.committed = p;
    this.tentative = p;
    this.open = null;
    this.unmatched = 0;
    this.baseUnmatched = 0;
    this.memo = null;
  }

  /**
   * Feed the recogniser's current guess for utterance `id` (all words so far, not just the new ones).
   * `final` marks the utterance as finished.
   */
  hear(id: number, words: string[], final: boolean): AlignResult {
    const before = this.tentative;

    // A new utterance id means the previous one is finished.
    if (this.open !== null && id !== this.open) {
      this.committed = this.tentative;
      this.baseUnmatched = this.unmatched;
    }
    this.open = id;

    const spoken: SpokenToken[] = normalizeSpeech(words).map((norm) => ({
      norm,
      key: phoneticKey(norm),
      soft: SOFT_FILLERS.has(norm),
    }));

    // Reuse the steps from the previous guess for this utterance as far as the words agree.
    const words2 = spoken.map((x) => x.norm);
    let ts = [this.committed];
    let uns = [this.baseUnmatched];
    let jp = [false];
    let adv = [false];
    const memo = this.memo;
    if (memo && memo.id === id) {
      let c = 0;
      while (c < memo.words.length && c < words2.length && memo.words[c] === words2[c]) c++;
      ts = memo.ts.slice(0, c + 1);
      uns = memo.uns.slice(0, c + 1);
      jp = memo.jp.slice(0, c + 1);
      adv = memo.adv.slice(0, c + 1);
    }

    for (let k = ts.length; k <= spoken.length; k++) {
      const t0 = ts[k - 1];
      const tail = spoken.slice(Math.max(0, k - this.opts.tail), k);
      const step = this.step(t0, tail, uns[k - 1]);
      if (step.to !== null) {
        ts.push(step.to);
        uns.push(0);
        jp.push(jp[k - 1] || Math.abs(step.to - t0) > 8);
        adv.push(true);
      } else {
        ts.push(t0);
        uns.push(uns[k - 1] + 1);
        jp.push(jp[k - 1]);
        adv.push(false);
      }
    }
    this.memo = final ? null : { id, words: words2, ts, uns, jp, adv };

    const last = ts.length - 1;
    const t = ts[last];
    const unmatched = uns[last];
    const advanced = last > 0 && adv[last];
    const jumped = jp[last];

    this.tentative = t;
    this.unmatched = unmatched;
    if (final) {
      this.committed = t;
      this.baseUnmatched = unmatched;
      this.open = null;
    }

    return {
      position: t,
      committed: this.committed,
      delta: t - before,
      advanced,
      lost: unmatched >= this.opts.lostAfter,
      jumped,
    };
  }

  private H = new Float64Array(0);
  private R = new Uint8Array(0);

  /** Decide whether the newest word in `tail` moves the position, and where to. */
  private step(t: number, tail: SpokenToken[], unmatched: number): { to: number | null } {
    const n = this.tokens.length;
    if (n === 0 || tail.length === 0) return { to: null };

    const lo = Math.max(0, t - this.opts.windowBack);
    const hi = Math.min(n - 1, t + this.opts.windowForward);
    const near = this.scan(t, tail, lo, hi, false, unmatched);
    if (near !== null) return { to: near };

    // Nothing nearby: look for a strong match anywhere (the speaker skipped a long way, or lost their place).
    if (lo > 0 || hi < n - 1) {
      const far = this.scan(t, tail, 0, n - 1, true, unmatched);
      if (far !== null) return { to: far };
    }
    return { to: null };
  }

  private scan(t: number, tail: SpokenToken[], lo: number, hi: number, far: boolean, unmatched: number): number | null {
    if (hi < lo) return null;
    const W = hi - lo + 1;
    const m = tail.length;
    if (this.H.length < m * W) {
      this.H = new Float64Array(m * W);
      this.R = new Uint8Array(m * W);
    }
    const H = this.H;
    const R = this.R;

    for (let i = 0; i < m; i++) {
      const s = tail[i];
      const insCost = s.soft ? 0 : -1;
      for (let j = 0; j < W; j++) {
        const w = this.tokens[lo + j];
        const sub = pairScore(s, w);
        const diag = i > 0 && j > 0 ? H[(i - 1) * W + (j - 1)] : 0;
        let best = Math.max(0, diag + sub);
        if (i > 0) best = Math.max(best, H[(i - 1) * W + j] + insCost);
        if (j > 0) best = Math.max(best, H[i * W + (j - 1)] + (w.content ? -1 : -0.5));
        H[i * W + j] = best;
        R[i * W + j] = sub > 0 ? 1 + (i > 0 && j > 0 ? R[(i - 1) * W + (j - 1)] : 0) : 0;
      }
    }

    const sens = SENS[this.opts.sensitivity];
    const lostNow = unmatched >= this.opts.widenAfter;
    const last = tail[m - 1];
    const cands: { j: number; delta: number; eff: number }[] = [];

    for (let jj = 0; jj < W; jj++) {
      const j = lo + jj;
      const delta = j - t;
      // The far pass only considers places the near pass could not.
      if (far && delta >= -this.opts.windowBack && delta <= this.opts.windowForward) continue;

      const sub = pairScore(last, this.tokens[j]);
      if (sub <= 0) continue;
      const score = sub + (m >= 2 && jj > 0 ? H[(m - 2) * W + (jj - 1)] : 0);
      const run = R[(m - 1) * W + jj];

      let ok: boolean;
      if (far) ok = lostNow ? run >= 4 && score >= 9 * sens : run >= 5 && score >= 11 * sens;
      else if (delta >= 1 && delta <= 3) ok = score >= 3 * sens;
      else if (delta >= 4 && delta <= 8) ok = score >= 6 * sens;
      else if (delta > 8) ok = run >= 4 && score >= 9 * sens;
      else ok = run >= 4 && score >= 9 * sens; // a short rewind (delta <= 0)
      if (!ok) continue;

      // Prefer the nearest forward match when scores tie; make far jumps and rewinds earn it.
      let penalty: number;
      if (delta >= 1 && delta <= 8) penalty = 0.05 * delta;
      else if (delta > 8) penalty = 2 + 0.05 * delta;
      else penalty = 2.5 + 0.15 * Math.abs(delta);
      cands.push({ j, delta, eff: score - penalty });
    }
    if (cands.length === 0) return null;

    cands.sort((a, b) => b.eff - a.eff);
    const best = cands[0];

    // A far jump must clearly beat any other far candidate, or it could be the wrong copy of a repeated phrase.
    if (best.delta > 8 || best.delta < 0) {
      const rival = cands.find((c) => Math.abs(c.j - best.j) > 3 && (c.delta > 8 || c.delta < 0));
      if (rival && best.eff - rival.eff < 1.5) return null;
    }
    return best.j;
  }
}
