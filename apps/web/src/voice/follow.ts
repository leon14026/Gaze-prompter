/**
 * Voice following: listens, finds your place in the script, highlights the word you are on,
 * and tells the panel where to scroll. Scrolling is driven by your position in the script,
 * not by a speed, so it cannot run ahead of the last word it heard and it stops when you do.
 */
import {
  Aligner,
  Vad,
  suggestPhrases,
  type PrompterSettings,
  type ScriptIndex,
  type VadState,
} from '@gazeprompter/core';
import type { EngineState, Hypothesis, SpeechEngine } from './engine';
import type { LevelSource } from './mic';

export interface FollowerStatus {
  engine: EngineState['kind'];
  error?: string;
  /** While starting: what is happening (for example the speech model is downloading). */
  note?: string;
  vad: VadState;
  /** The speaker seems to be off-script. */
  lost: boolean;
}

export interface MoveEvent {
  /** Display word the speaker is on, or -1 before the start. */
  wordId: number;
  /** Token position in the script. */
  tokenPos: number;
  section: number | null;
  jumped: boolean;
}

export interface FollowerOptions {
  index: ScriptIndex;
  /** One element per displayed script word, in order. */
  words: HTMLElement[];
  engine: SpeechEngine;
  levels: LevelSource;
  getSettings: () => PrompterSettings;
  onMove: (e: MoveEvent) => void;
  onStatus: (s: FollowerStatus) => void;
}

export class VoiceFollower {
  private aligner: Aligner;
  private vad: Vad;
  private offs: (() => void)[] = [];
  private painted = -1;
  private vadTrusted = false;
  private lastVad: VadState = 'idle';
  private lastLost = false;
  private engineState: EngineState = { kind: 'idle' };
  private running = false;

  constructor(private readonly o: FollowerOptions) {
    const s = o.getSettings();
    this.aligner = new Aligner(o.index.tokens, { sensitivity: s.followSensitivity });
    this.vad = new Vad({ stopDelayMs: s.stopDelayMs });
  }

  get status(): FollowerStatus {
    return {
      engine: this.engineState.kind,
      error: this.engineState.kind === 'error' ? this.engineState.message : undefined,
      note: this.engineState.kind === 'starting' ? this.engineState.note : undefined,
      vad: this.vad.state,
      lost: this.aligner.lost,
    };
  }

  /** The display word the speaker is on (-1 if before the start). */
  get currentWord(): number {
    return this.painted;
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    const { engine, levels } = this.o;

    this.offs.push(
      engine.onHypothesis((h) => this.onHypothesis(h)),
      engine.onState((s) => {
        this.engineState = s;
        this.emitStatus();
      }),
      levels.on((t, db) => {
        const st = this.vad.update(t, db);
        if (st === 'speaking') this.vadTrusted = true;
        if (st !== this.lastVad) {
          this.lastVad = st;
          this.emitStatus();
        }
      }),
    );

    engine.setPhrases(suggestPhrases(this.o.index));
    try {
      await levels.start();
      await engine.start();
    } catch (e) {
      this.stop();
      throw e;
    }
  }

  stop(): void {
    this.running = false;
    for (const off of this.offs) off();
    this.offs = [];
    this.o.engine.stop();
    this.o.levels.stop();
    this.engineState = { kind: 'idle' };
  }

  /** Re-read the settings that can change while presenting. */
  refreshSettings(): void {
    const s = this.o.getSettings();
    this.aligner.setOptions({ sensitivity: s.followSensitivity });
    this.vad.setOptions({ stopDelayMs: s.stopDelayMs });
  }

  private onHypothesis(h: Hypothesis): void {
    // After a long silence the recogniser may "hear" noise; only finished utterances count then.
    // (If the level meter has never heard speech it is not trusted, so nothing is blocked.)
    if (this.vadTrusted && this.vad.state === 'idle' && !h.final) return;
    const r = this.aligner.hear(h.id, h.words, h.final);
    this.afterMove(r.position, r.jumped, true);
    if (r.lost !== this.lastLost) {
      this.lastLost = r.lost;
      this.emitStatus();
    }
  }

  private afterMove(tokenPos: number, jumped: boolean, notify: boolean, show?: number): void {
    const tokens = this.o.index.tokens;
    const wordId = show ?? (tokenPos >= 0 ? tokens[tokenPos].word : -1);
    const section = tokenPos >= 0 ? tokens[tokenPos].section : null;
    const changed = wordId !== this.painted;
    if (changed) this.paint(wordId);
    if (notify && (changed || jumped)) this.o.onMove({ wordId, tokenPos, section, jumped });
  }

  /** Mark words before `next` as said, and `next` as the one being said now. */
  private paint(next: number): void {
    const els = this.o.words;
    const prev = this.painted;
    if (prev >= 0 && els[prev]) els[prev].classList.remove('now');
    if (next > prev) {
      for (let i = Math.max(prev, 0); i < next; i++) els[i]?.classList.add('said');
    } else {
      for (let i = Math.max(next, 0); i <= prev; i++) els[i]?.classList.remove('said');
    }
    if (next >= 0) els[next]?.classList.add('now');
    this.painted = next;
  }

  /** The speaker is about to say display word `wordId` (re-anchor from gaze or a click). */
  moveToWord(wordId: number): void {
    const { words } = this.o.index;
    let w = Math.max(0, Math.min(words.length - 1, wordId));
    while (w < words.length && words[w].tokenEnd === words[w].tokenStart) w++; // skip pure punctuation
    if (w >= words.length) return;
    const pos = words[w].tokenStart - 1;
    this.aligner.moveTo(pos);
    this.lastLost = false;
    // The clicked word is the one about to be said, so it is the one shown as "now".
    this.afterMove(pos, false, true, w);
    this.emitStatus();
  }

  /** A new slide started: the speaker is at the start of its section. The caller scrolls. */
  moveToSection(section: number): boolean {
    const first = this.o.index.sectionFirstToken[section];
    if (first === undefined || first < 0) return false;
    this.aligner.moveTo(first - 1);
    this.lastLost = false;
    this.afterMove(first - 1, false, false, this.o.index.tokens[first].word);
    this.emitStatus();
    return true;
  }

  /** Start again from the top. */
  reset(): void {
    this.aligner.moveTo(-1);
    this.afterMove(-1, false, false);
    this.emitStatus();
  }

  private emitStatus(): void {
    this.o.onStatus(this.status);
  }
}
