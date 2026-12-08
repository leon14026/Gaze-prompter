/**
 * Talking between the presenter window and the audience window.
 * Both are the same page on the same origin, so a BroadcastChannel is all that is needed;
 * no server, nothing leaves the browser.
 */

const CHANNEL = 'gazeprompter-slides';

export type SlideMsg =
  /** Audience -> presenter: I just opened, send me the current state. */
  | { type: 'hello' }
  /** Presenter -> audience: show this. */
  | { type: 'state'; deckId: string; page: number; black: boolean }
  /** Audience -> presenter: a key was pressed in the audience window (clickers often type into it). */
  | { type: 'key'; key: string }
  | { type: 'ping'; id: string }
  | { type: 'pong'; id: string }
  | { type: 'bye' };

/** Keys the audience window passes on to the presenter. */
export const RELAYED_KEYS = new Set(['ArrowRight', 'ArrowLeft', 'PageDown', 'PageUp', 'b', 'B', '.', 'Home', 'End']);

function parse(data: unknown): SlideMsg | null {
  if (!data || typeof data !== 'object') return null;
  const m = data as Record<string, unknown>;
  switch (m.type) {
    case 'hello':
    case 'bye':
      return { type: m.type };
    case 'state':
      if (typeof m.deckId === 'string' && typeof m.page === 'number' && typeof m.black === 'boolean') {
        return { type: 'state', deckId: m.deckId, page: Math.trunc(m.page), black: m.black };
      }
      return null;
    case 'key':
      return typeof m.key === 'string' && RELAYED_KEYS.has(m.key) ? { type: 'key', key: m.key } : null;
    case 'ping':
    case 'pong':
      return typeof m.id === 'string' ? { type: m.type, id: m.id } : null;
    default:
      return null;
  }
}

export class SlideLink {
  private ch: BroadcastChannel | null;
  private handlers = new Set<(m: SlideMsg) => void>();
  private waiting = new Map<string, () => void>();

  constructor() {
    this.ch = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL);
    if (this.ch) {
      this.ch.onmessage = (e: MessageEvent) => {
        const m = parse(e.data);
        if (!m) return;
        if (m.type === 'pong') this.waiting.get(m.id)?.();
        for (const h of this.handlers) h(m);
      };
    }
  }

  get supported(): boolean {
    return this.ch !== null;
  }

  on(handler: (m: SlideMsg) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  send(m: SlideMsg): void {
    this.ch?.postMessage(m);
  }

  /** Is an audience window open and listening? */
  ping(timeoutMs = 500): Promise<boolean> {
    if (!this.ch) return Promise.resolve(false);
    const id = Math.random().toString(36).slice(2);
    return new Promise((resolve) => {
      const done = (ok: boolean) => {
        window.clearTimeout(timer);
        this.waiting.delete(id);
        resolve(ok);
      };
      const timer = window.setTimeout(() => done(false), timeoutMs);
      this.waiting.set(id, () => done(true));
      this.send({ type: 'ping', id });
    });
  }

  close(): void {
    this.ch?.close();
    this.ch = null;
    this.handlers.clear();
  }
}

/** The address of the audience page. */
export function audienceUrl(): string {
  const u = new URL(window.location.href);
  u.search = '?audience=1';
  u.hash = '';
  return u.href;
}

interface ScreenLike {
  availLeft: number;
  availTop: number;
  availWidth: number;
  availHeight: number;
}
interface ScreenDetailsLike {
  screens: ScreenLike[];
  currentScreen: ScreenLike;
}

/**
 * Open the audience window, on the other screen if the browser lets us find it.
 * Must be called from a click. The window is opened first (so the popup blocker is happy),
 * then moved once the screen list is known.
 */
export async function openAudienceWindow(): Promise<{ win: Window | null; placed: boolean }> {
  const win = window.open(audienceUrl(), 'gazeprompter-audience', 'popup,width=1280,height=720');
  if (!win) return { win: null, placed: false };

  const w = window as unknown as { getScreenDetails?: () => Promise<ScreenDetailsLike> };
  if (!w.getScreenDetails) return { win, placed: false };
  try {
    const d = await w.getScreenDetails();
    const other = d.screens.find((s) => s !== d.currentScreen);
    if (!other) return { win, placed: false };
    win.moveTo(other.availLeft, other.availTop);
    win.resizeTo(other.availWidth, other.availHeight);
    return { win, placed: true };
  } catch {
    return { win, placed: false };
  }
}
