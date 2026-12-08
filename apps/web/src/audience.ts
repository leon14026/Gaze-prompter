/**
 * The audience window: the current slide, full screen, nothing else.
 * It reads the same PDF from IndexedDB and follows the presenter window over a BroadcastChannel.
 */
import { h } from './dom';
import { SlideDeck } from './slides/pdf';
import { loadDeck } from './slides/store';
import { RELAYED_KEYS, SlideLink } from './slides/sync';
import { SlideCanvas } from './slides/view';

export function mountAudience(root: HTMLElement): void {
  document.title = 'GazePrompter - audience';
  root.classList.add('aud-root');

  const message = h('div', { class: 'aud-msg' }, 'Waiting for the presenter…');
  const hint = h('div', { class: 'aud-hint' }, 'Click or press F for full screen');
  const stage = h('div', { class: 'aud-stage' });
  root.append(stage, message, hint);

  const link = new SlideLink();
  let deck: SlideDeck | null = null;
  let canvas: SlideCanvas | null = null;
  let deckId = '';
  let want = { deckId: '', page: 1, black: false };
  let busy = false;
  let idleTimer = 0;

  async function loadDeckFromStore(): Promise<void> {
    const stored = await loadDeck();
    if (!stored) {
      message.textContent = 'No slides are loaded. Load a PDF in the presenter window.';
      message.hidden = false;
      return;
    }
    try {
      const next = await SlideDeck.open(stored.data, stored.name, stored.id);
      deck?.destroy();
      deck = next;
      deckId = stored.id;
      if (canvas) canvas.setDeck(next);
      else {
        canvas = new SlideCanvas(next, 2);
        stage.appendChild(canvas.el);
      }
    } catch (e) {
      message.textContent = e instanceof Error ? e.message : 'Could not open the slides.';
      message.hidden = false;
    }
  }

  async function apply(): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      // Always work on the latest request; it may change while we load.
      for (;;) {
        const w = want;
        if (w.deckId !== deckId || !deck) await loadDeckFromStore();
        if (want !== w) continue;
        break;
      }
      if (canvas && deck) {
        const page = Math.min(Math.max(1, want.page), deck.pageCount);
        canvas.show(page);
        canvas.prefetch([page + 1, page - 1]);
        message.hidden = true;
        root.classList.toggle('black', want.black);
      }
    } finally {
      busy = false;
    }
  }

  link.on((m) => {
    if (m.type === 'ping') link.send({ type: 'pong', id: m.id });
    else if (m.type === 'state') {
      want = { deckId: m.deckId, page: m.page, black: m.black };
      void apply();
    }
  });
  link.send({ type: 'hello' });

  function toggleFullscreen(): void {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => undefined);
  }

  function wake(): void {
    root.classList.remove('idle');
    window.clearTimeout(idleTimer);
    idleTimer = window.setTimeout(() => root.classList.add('idle'), 2500);
  }

  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'f' || e.key === 'F') {
      toggleFullscreen();
      return;
    }
    if (RELAYED_KEYS.has(e.key)) {
      e.preventDefault();
      link.send({ type: 'key', key: e.key });
    }
  });
  root.addEventListener('click', toggleFullscreen);
  window.addEventListener('mousemove', wake);
  document.addEventListener('fullscreenchange', () => {
    hint.hidden = !!document.fullscreenElement;
    wake();
  });
  window.addEventListener('pagehide', () => link.send({ type: 'bye' }));
  wake();
}
