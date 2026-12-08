/**
 * The browser's built-in speech recognition (Chrome and Edge 139+ can run it on-device).
 *
 * On-device mode keeps audio on this computer. Cloud mode uses the browser maker's online
 * service, so audio leaves the device; the app only uses it if the user chooses it.
 */
import { BaseEngine, type EngineState } from './engine';

interface Alt {
  transcript: string;
}
interface Result {
  readonly isFinal: boolean;
  readonly length: number;
  [i: number]: Alt;
}
interface ResultEvent {
  resultIndex: number;
  results: { readonly length: number; [i: number]: Result };
}
interface ErrorEvent2 {
  error: string;
  message?: string;
}
interface Recognition extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  processLocally?: boolean;
  phrases?: unknown;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onresult: ((e: ResultEvent) => void) | null;
  onerror: ((e: ErrorEvent2) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
interface RecognitionClass {
  new (): Recognition;
  available?(o: { langs: string[]; processLocally?: boolean }): Promise<string>;
  install?(o: { langs: string[]; processLocally?: boolean }): Promise<boolean>;
}

function recognitionClass(): RecognitionClass | null {
  const w = window as unknown as { SpeechRecognition?: RecognitionClass; webkitSpeechRecognition?: RecognitionClass };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export type Availability = 'unsupported' | 'available' | 'downloadable' | 'downloading' | 'unavailable';

export function speechSupported(): boolean {
  return recognitionClass() !== null;
}

/** Is on-device English recognition ready? */
export async function onDeviceAvailability(): Promise<Availability> {
  const C = recognitionClass();
  if (!C) return 'unsupported';
  if (!C.available) return 'unavailable'; // an older browser without the on-device API
  try {
    const r = await C.available({ langs: ['en-US'], processLocally: true });
    return r === 'available' || r === 'downloadable' || r === 'downloading' ? r : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

/** Download the on-device English model (Chrome/Edge do this themselves; it can take a minute). */
export async function installOnDevice(): Promise<boolean> {
  const C = recognitionClass();
  if (!C?.install) return false;
  try {
    return (await C.install({ langs: ['en-US'], processLocally: true })) !== false;
  } catch {
    return false;
  }
}

const FATAL: Record<string, string> = {
  'not-allowed': 'Microphone access was blocked. Allow the microphone for this site, then try again.',
  'service-not-allowed': 'The browser would not start speech recognition. Check that the microphone is allowed.',
  'audio-capture': 'No microphone was found.',
  'language-not-supported': 'English speech recognition is not available in this browser.',
  network: 'Speech recognition could not reach its online service. Check your connection, or use on-device mode.',
};

export class WebSpeechEngine extends BaseEngine {
  readonly label: string;
  private rec: Recognition | null = null;
  private wanted = false;
  private idBase = 0;
  private lastLen = 0;
  private restarts: number[] = [];
  private usePhrases = true;

  constructor(private readonly onDevice: boolean) {
    super();
    this.label = onDevice ? 'on-device speech' : 'cloud speech';
  }

  async start(): Promise<void> {
    const C = recognitionClass();
    if (!C) {
      this.fail('This browser does not support speech recognition. Use Chrome or Edge.');
      return;
    }
    this.wanted = true;
    this.restarts = [];
    this.setState({ kind: 'starting' });
    this.begin(C);
  }

  stop(): void {
    this.wanted = false;
    const r = this.rec;
    this.rec = null;
    if (r) {
      r.onend = r.onresult = r.onerror = r.onstart = null;
      try {
        r.abort();
      } catch {
        /* already stopped */
      }
    }
    this.setState({ kind: 'idle' });
  }

  private fail(message: string): void {
    this.wanted = false;
    this.setState({ kind: 'error', message });
  }

  private begin(C: RecognitionClass): void {
    const rec = new C();
    rec.lang = 'en-US';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    if (this.onDevice) {
      if (!('processLocally' in rec)) {
        this.fail('This browser cannot recognise speech on-device. Update Chrome or Edge to version 139 or later.');
        return;
      }
      rec.processLocally = true;
    }

    if (this.usePhrases && this.phrases.length > 0) {
      const P = (window as unknown as { SpeechRecognitionPhrase?: new (p: string, boost?: number) => unknown }).SpeechRecognitionPhrase;
      if (P && 'phrases' in rec) {
        try {
          rec.phrases = this.phrases.map((p) => new P(p, 3));
        } catch {
          /* biasing is optional */
        }
      }
    }

    rec.onstart = () => {
      if (this.rec === rec) this.setState({ kind: 'listening' } satisfies EngineState);
    };
    rec.onresult = (e) => {
      this.lastLen = Math.max(this.lastLen, e.results.length);
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        const text = r[0]?.transcript ?? '';
        const words = text.trim().split(/\s+/).filter(Boolean);
        this.emit({ id: this.idBase + i, words, final: r.isFinal });
      }
    };
    rec.onerror = (e) => {
      if (e.error === 'no-speech' || e.error === 'aborted') return;
      if (e.error === 'phrases-not-supported') {
        this.usePhrases = false;
        return;
      }
      this.fail(FATAL[e.error] ?? `Speech recognition stopped (${e.error}).`);
    };
    rec.onend = () => {
      // The browser ends continuous sessions every so often; start another one.
      this.idBase += this.lastLen;
      this.lastLen = 0;
      if (!this.wanted || this.rec !== rec) return;
      const now = Date.now();
      this.restarts = this.restarts.filter((t) => now - t < 10_000);
      this.restarts.push(now);
      if (this.restarts.length > 8) {
        this.fail('Speech recognition keeps stopping. Check the microphone and try again.');
        return;
      }
      window.setTimeout(() => {
        if (this.wanted && this.rec === rec) this.begin(C);
      }, 100);
    };

    this.rec = rec;
    try {
      rec.start();
    } catch (e) {
      this.fail(e instanceof Error ? e.message : 'Could not start speech recognition.');
    }
  }
}
