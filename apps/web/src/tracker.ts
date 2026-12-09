/**
 * Camera + MediaPipe FaceLandmarker. Runs entirely in the browser; video frames
 * never leave the page. Emits one GazeFrame per camera frame.
 */
import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import { GAZE, extractFeatures, type FeatureStatus } from '@gazeprompter/core';
import { cropEyes } from './eyecrop';

export interface NormPoint {
  x: number;
  y: number;
}

export interface GazeFrame {
  /** performance.now() timestamp, ms. */
  t: number;
  status: FeatureStatus;
  features: number[] | null;
  /** Eye-corner distance as a fraction of image width (rough distance cue). */
  interOcular: number;
  /** Iris centres and eye corners (normalised image coords) for the preview overlay. */
  marks: NormPoint[] | null;
  /** Head pose (4x4 matrix, column-major), when the face model gives one. */
  pose?: number[] | null;
  /** Grayscale eye crops (see eyecrop.ts), only while `captureEyes` is on. */
  eyes?: Uint8Array | null;
}

export type TrackerStatus = 'idle' | 'starting' | 'running' | 'error';

const WANTED_BLENDSHAPES = new Set([
  'eyeBlinkLeft',
  'eyeBlinkRight',
  'eyeLookInLeft',
  'eyeLookOutLeft',
  'eyeLookUpLeft',
  'eyeLookDownLeft',
  'eyeLookInRight',
  'eyeLookOutRight',
  'eyeLookUpRight',
  'eyeLookDownRight',
]);

/** URL of a file shipped next to index.html (works at any base path). */
function assetUrl(path: string): string {
  return new URL(path, document.baseURI).href;
}

function describeError(e: unknown): string {
  const name = (e as { name?: string } | null)?.name;
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Camera access was blocked. Allow the camera for this site (camera icon in the address bar), then try again.';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No camera was found on this device.';
    case 'NotReadableError':
    case 'AbortError':
      return 'The camera is busy. Another app (Teams, Zoom, the camera app) may be using it. Close it and try again.';
    default:
      return e instanceof Error && e.message ? e.message : 'Could not start the camera or the face model.';
  }
}

export class GazeTracker {
  readonly video: HTMLVideoElement;
  status: TrackerStatus = 'idle';
  error: string | null = null;
  /** Which compute backend the face model ended up on. */
  delegate: 'GPU' | 'CPU' | null = null;
  fps = 0;
  /** Mean luma of the camera image, 0..255. */
  brightness = 128;
  lastFrame: GazeFrame | null = null;
  /** Cut eye crops from each frame (training-data recorder only). */
  captureEyes = false;

  private stream: MediaStream | null = null;
  private landmarker: FaceLandmarker | null = null;
  private listeners = new Set<(f: GazeFrame) => void>();
  private rafHandle = 0;
  private vfcHandle = 0;
  private lastVideoTime = -1;
  private lastTs = 0;
  private fpsCount = 0;
  private fpsSince = 0;
  private lumaAt = 0;
  private consecutiveErrors = 0;
  private lumaCanvas: HTMLCanvasElement | null = null;
  private useVfc = true;
  private lastTickAt = 0;
  private watchdog = 0;

  constructor() {
    this.video = document.createElement('video');
    this.video.playsInline = true;
    this.video.muted = true;
    this.video.autoplay = true;
    this.video.setAttribute('aria-hidden', 'true');
  }

  /** Subscribe to frames. Returns an unsubscribe function. */
  on(cb: (f: GazeFrame) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  async start(onProgress?: (message: string) => void): Promise<void> {
    if (this.status === 'running' || this.status === 'starting') return;
    this.status = 'starting';
    this.error = null;
    try {
      if (!window.isSecureContext) throw new Error('The camera needs a secure page (https:// or localhost).');
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser does not support camera access.');

      onProgress?.('Waiting for camera permission…');
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 }, facingMode: 'user' },
        audio: false,
      });
      this.video.srcObject = this.stream;
      await this.video.play();

      onProgress?.('Loading the face model…');
      this.landmarker = await this.createLandmarker();

      this.status = 'running';
      this.fpsSince = performance.now();
      this.fpsCount = 0;
      this.consecutiveErrors = 0;
      this.lastVideoTime = -1;
      this.useVfc = true;
      this.startWatchdog();
      this.schedule();
    } catch (e) {
      this.teardown();
      this.status = 'error';
      this.error = describeError(e);
      throw new Error(this.error);
    }
  }

  stop(): void {
    this.teardown();
    this.status = 'idle';
    this.error = null;
    this.fps = 0;
    this.lastFrame = null;
  }

  private teardown(): void {
    if (this.vfcHandle && 'cancelVideoFrameCallback' in this.video) {
      (this.video as HTMLVideoElement & { cancelVideoFrameCallback(h: number): void }).cancelVideoFrameCallback(
        this.vfcHandle,
      );
    }
    if (this.rafHandle) cancelAnimationFrame(this.rafHandle);
    window.clearInterval(this.watchdog);
    this.watchdog = 0;
    this.vfcHandle = 0;
    this.rafHandle = 0;
    this.landmarker?.close();
    this.landmarker = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
  }

  private async createLandmarker(delegate: 'GPU' | 'CPU' = 'GPU'): Promise<FaceLandmarker> {
    const fileset = await FilesetResolver.forVisionTasks(assetUrl('mediapipe/wasm').replace(/\/$/, ''));
    const make = (d: 'GPU' | 'CPU') =>
      FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: assetUrl('models/face_landmarker.task'), delegate: d },
        runningMode: 'VIDEO',
        numFaces: 1,
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: true,
        minFaceDetectionConfidence: 0.5,
        minFacePresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });
    if (delegate === 'CPU') {
      this.delegate = 'CPU';
      return make('CPU');
    }
    try {
      const lm = await make('GPU');
      this.delegate = 'GPU';
      return lm;
    } catch {
      this.delegate = 'CPU';
      return make('CPU');
    }
  }

  private schedule(): void {
    if (this.status !== 'running') return;
    const v = this.video as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: () => void) => number;
    };
    if (this.useVfc && typeof v.requestVideoFrameCallback === 'function') {
      this.vfcHandle = v.requestVideoFrameCallback(this.tick);
    } else {
      this.rafHandle = requestAnimationFrame(this.tick);
    }
  }

  /**
   * Some browsers don't deliver video-frame callbacks for a video that isn't visibly
   * painted. If no tick has happened for a while, switch to polling with rAF.
   */
  private startWatchdog(): void {
    this.lastTickAt = performance.now();
    this.watchdog = window.setInterval(() => {
      if (this.status !== 'running' || !this.useVfc) return;
      if (performance.now() - this.lastTickAt > 700 && this.video.readyState >= 2) {
        this.useVfc = false;
        if (this.vfcHandle && 'cancelVideoFrameCallback' in this.video) {
          (this.video as HTMLVideoElement & { cancelVideoFrameCallback(h: number): void }).cancelVideoFrameCallback(
            this.vfcHandle,
          );
        }
        this.vfcHandle = 0;
        this.schedule();
      }
    }, 500);
  }

  private tick = (): void => {
    if (this.status !== 'running') return;
    this.lastTickAt = performance.now();
    const v = this.video;
    if (v.readyState >= 2 && v.videoWidth > 0 && v.currentTime !== this.lastVideoTime) {
      this.lastVideoTime = v.currentTime;
      this.processFrame(performance.now());
    }
    this.schedule();
  };

  private processFrame(now: number): void {
    const lm = this.landmarker;
    if (!lm) return;
    const ts = Math.max(now, this.lastTs + 1); // MediaPipe needs strictly increasing timestamps
    this.lastTs = ts;

    let frame: GazeFrame;
    try {
      const res = lm.detectForVideo(this.video, ts);
      this.consecutiveErrors = 0;
      const marks = res.faceLandmarks?.[0];
      if (!marks) {
        frame = { t: now, status: 'no-face', features: null, interOcular: 0, marks: null };
      } else {
        const blendshapes: Record<string, number> = {};
        for (const c of res.faceBlendshapes?.[0]?.categories ?? []) {
          if (WANTED_BLENDSHAPES.has(c.categoryName)) blendshapes[c.categoryName] = c.score;
        }
        const matrix = res.facialTransformationMatrixes?.[0]?.data ?? null;
        const r = extractFeatures(
          { landmarks: marks, matrix, blendshapes, width: this.video.videoWidth, height: this.video.videoHeight },
          { blinkOpenRatio: GAZE.blink.eyeOpenRatio, blinkBlendshape: GAZE.blink.blendshape },
        );
        frame = {
          t: now,
          status: r.status,
          features: r.features,
          interOcular: r.interOcular,
          marks: [marks[468], marks[473], marks[33], marks[133], marks[362], marks[263]].map((p) => ({ x: p.x, y: p.y })),
          pose: matrix ? Array.from(matrix) : null,
        };
        if (this.captureEyes && frame.marks && r.status === 'ok') {
          frame.eyes = cropEyes(this.video, this.video.videoWidth, this.video.videoHeight, frame.marks);
        }
      }
    } catch (e) {
      this.consecutiveErrors++;
      if (this.consecutiveErrors === 5 && this.delegate === 'GPU') void this.fallBackToCpu();
      frame = { t: now, status: 'no-face', features: null, interOcular: 0, marks: null };
      if (this.consecutiveErrors === 1) console.warn('[tracker] detect failed', e);
    }

    this.lastFrame = frame;
    this.updateStats(now);
    this.dispatch(frame);
  }

  private dispatch(frame: GazeFrame): void {
    for (const cb of this.listeners) {
      try {
        cb(frame);
      } catch (e) {
        console.error('[tracker] listener error', e);
      }
    }
  }

  /** Push a frame to subscribers as if it came from the camera. Used by the end-to-end tests. */
  inject(frame: GazeFrame): void {
    // Tests send eye positions; crop from whatever the (fake) camera shows, so the recorder path runs.
    if (this.captureEyes && frame.marks && frame.status === 'ok' && !frame.eyes && this.video.videoWidth) {
      frame = { ...frame, eyes: cropEyes(this.video, this.video.videoWidth, this.video.videoHeight, frame.marks) };
    }
    this.lastFrame = frame;
    this.dispatch(frame);
  }

  private async fallBackToCpu(): Promise<void> {
    try {
      const old = this.landmarker;
      this.landmarker = null; // pause processing while swapping
      old?.close();
      this.landmarker = await this.createLandmarker('CPU');
      this.consecutiveErrors = 0;
    } catch (e) {
      this.status = 'error';
      this.error = describeError(e);
    }
  }

  private updateStats(now: number): void {
    this.fpsCount++;
    if (now - this.fpsSince >= 1000) {
      this.fps = Math.round((this.fpsCount * 1000) / (now - this.fpsSince));
      this.fpsCount = 0;
      this.fpsSince = now;
    }
    if (now - this.lumaAt > 600) {
      this.lumaAt = now;
      try {
        const c = (this.lumaCanvas ??= Object.assign(document.createElement('canvas'), { width: 32, height: 24 }));
        const ctx = c.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(this.video, 0, 0, 32, 24);
          const d = ctx.getImageData(0, 0, 32, 24).data;
          let sum = 0;
          for (let i = 0; i < d.length; i += 4) sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
          this.brightness = sum / (d.length / 4);
        }
      } catch {
        /* ignore */
      }
    }
  }
}
