/**
 * Microphone loudness, measured in an AudioWorklet so it keeps running even when this
 * window is in the background (a timer would be throttled while the audience window has focus).
 * Only the level (one number every 20 ms) is used here. Audio is never recorded or sent anywhere.
 */

export interface LevelSource {
  on(cb: (tMs: number, db: number) => void): () => void;
  start(): Promise<void>;
  stop(): void;
}

const WORKLET = `
class GpLevel extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sum = 0;
    this.n = 0;
    this.block = Math.max(128, Math.round(sampleRate * 0.02));
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let i = 0; i < ch.length; i++) this.sum += ch[i] * ch[i];
      this.n += ch.length;
      if (this.n >= this.block) {
        this.port.postMessage(Math.sqrt(this.sum / this.n));
        this.sum = 0;
        this.n = 0;
      }
    }
    return true;
  }
}
registerProcessor('gp-level', GpLevel);
`;

export class MicError extends Error {}

export function describeMicError(e: unknown): string {
  const name = (e as { name?: string })?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Microphone access was blocked. Allow the microphone for this site (the icon in the address bar), then try again.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No microphone was found.';
  if (name === 'NotReadableError') return 'The microphone is in use by another app.';
  return e instanceof Error ? e.message : 'Could not use the microphone.';
}

export class MicLevels implements LevelSource {
  private handlers = new Set<(t: number, db: number) => void>();
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private starting: Promise<void> | null = null;

  on(cb: (t: number, db: number) => void): () => void {
    this.handlers.add(cb);
    return () => this.handlers.delete(cb);
  }

  start(): Promise<void> {
    this.starting ??= this.open().catch((e) => {
      this.starting = null;
      this.stop();
      throw new MicError(describeMicError(e));
    });
    return this.starting;
  }

  private async open(): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser cannot use the microphone.');
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    const ctx = new AudioContext();
    this.ctx = ctx;
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
    try {
      await ctx.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    const src = ctx.createMediaStreamSource(this.stream);
    const node = new AudioWorkletNode(ctx, 'gp-level', { numberOfOutputs: 1, outputChannelCount: [1] });
    node.port.onmessage = (e: MessageEvent<number>) => {
      const rms = e.data;
      const db = rms > 1e-5 ? 20 * Math.log10(rms) : -100;
      const t = performance.now();
      for (const h of this.handlers) h(t, db);
    };
    // A silent path to the output keeps the browser processing the node.
    const mute = ctx.createGain();
    mute.gain.value = 0;
    src.connect(node).connect(mute).connect(ctx.destination);
    if (ctx.state === 'suspended') await ctx.resume();
  }

  stop(): void {
    this.starting = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    void this.ctx?.close().catch(() => undefined);
    this.ctx = null;
  }
}
