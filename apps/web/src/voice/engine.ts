/** A speech recogniser, behind one interface so it can be swapped (browser, offline model, ...). */

export interface Hypothesis {
  /** Same id = the same utterance, being revised or finished. */
  id: number;
  /** Every word heard so far in this utterance. */
  words: string[];
  final: boolean;
}

export type EngineState =
  | { kind: 'idle' }
  | { kind: 'starting'; note?: string }
  | { kind: 'listening' }
  | { kind: 'error'; message: string };

export interface SpeechEngine {
  readonly label: string;
  start(): Promise<void>;
  stop(): void;
  onHypothesis(cb: (h: Hypothesis) => void): () => void;
  onState(cb: (s: EngineState) => void): () => void;
  /** Words worth listening for (names, jargon). Takes effect the next time the engine starts. */
  setPhrases(phrases: string[]): void;
}

/** Shared plumbing for engines. */
export abstract class BaseEngine implements SpeechEngine {
  abstract readonly label: string;
  private hyp = new Set<(h: Hypothesis) => void>();
  private st = new Set<(s: EngineState) => void>();
  protected phrases: string[] = [];
  state: EngineState = { kind: 'idle' };

  abstract start(): Promise<void>;
  abstract stop(): void;

  onHypothesis(cb: (h: Hypothesis) => void): () => void {
    this.hyp.add(cb);
    return () => this.hyp.delete(cb);
  }

  onState(cb: (s: EngineState) => void): () => void {
    this.st.add(cb);
    return () => this.st.delete(cb);
  }

  setPhrases(phrases: string[]): void {
    this.phrases = phrases.slice(0, 100);
  }

  protected emit(h: Hypothesis): void {
    for (const cb of this.hyp) cb(h);
  }

  protected setState(s: EngineState): void {
    this.state = s;
    for (const cb of this.st) cb(s);
  }
}

/** A recogniser you drive by hand. Used by the automated tests (open the app with ?debug&fakevoice). */
export class FakeEngine extends BaseEngine {
  readonly label = 'test engine';
  private nextId = 0;
  private openId: number | null = null;

  async start(): Promise<void> {
    this.setState({ kind: 'listening' });
  }

  stop(): void {
    this.setState({ kind: 'idle' });
  }

  /** Say these words. Words add to the current utterance until `final` is true. */
  say(words: string[], final = false): void {
    if (this.openId === null) this.openId = this.nextId++;
    this.emit({ id: this.openId, words, final });
    if (final) this.openId = null;
  }

  fail(message: string): void {
    this.setState({ kind: 'error', message });
  }
}
