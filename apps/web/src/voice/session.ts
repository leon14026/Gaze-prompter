import { FakeEngine, type SpeechEngine } from './engine';
import { MicLevels, type LevelSource } from './mic';
import { WebSpeechEngine } from './webSpeech';

export interface VoiceSession {
  engine: SpeechEngine;
  levels: LevelSource;
}

/** A level source you drive by hand (tests only). */
export class FakeLevels implements LevelSource {
  private handlers = new Set<(t: number, db: number) => void>();
  on(cb: (t: number, db: number) => void): () => void {
    this.handlers.add(cb);
    return () => this.handlers.delete(cb);
  }
  async start(): Promise<void> {}
  stop(): void {}
  push(db: number): void {
    const t = performance.now();
    for (const h of this.handlers) h(t, db);
  }
}

let override: { engine: FakeEngine; levels: FakeLevels } | null = null;

/** Tests swap in a recogniser and microphone they control. */
export function useFakeVoice(): { engine: FakeEngine; levels: FakeLevels } {
  override = { engine: new FakeEngine(), levels: new FakeLevels() };
  return override;
}

export function createVoiceSession(mode: 'on-device' | 'cloud'): VoiceSession {
  if (override) return override;
  return { engine: new WebSpeechEngine(mode === 'on-device'), levels: new MicLevels() };
}
