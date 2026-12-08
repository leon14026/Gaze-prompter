/**
 * The presenter's slide area: the current slide large, the next slide small,
 * a slide counter, a timer and the clock. The script panel floats over this.
 */
import { h } from '../dom';
import type { SlideDeck } from './pdf';
import { SlideCanvas } from './view';

export interface Stage {
  el: HTMLElement;
  setPage(page: number, black: boolean): void;
  setAudience(connected: boolean): void;
  destroy(): void;
}

function mmss(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function createStage(deck: SlideDeck): Stage {
  const current = new SlideCanvas(deck, 2);
  const next = new SlideCanvas(deck, 1);

  const counter = h('div', { class: 'stage-counter' });
  const timer = h('div', { class: 'stage-timer' });
  const clock = h('div', { class: 'stage-clock' });
  const audience = h('div', { class: 'stage-audience' });
  const black = h('div', { class: 'stage-black' }, 'Audience screen is BLACK (B to show)');
  const nextLabel = h('div', { class: 'stage-label' }, 'Next');
  const endCard = h('div', { class: 'stage-end' }, 'End of slides');

  const side = h(
    'div',
    { class: 'stage-side' },
    h('div', { class: 'stage-next' }, nextLabel, next.el, endCard),
    counter,
    h('div', { class: 'stage-times' }, timer, clock),
    audience,
    black,
  );
  const el = h('div', { class: 'stage' }, h('div', { class: 'stage-main' }, current.el), side);

  const started = Date.now();
  const tick = () => {
    timer.textContent = `⏱ ${mmss((Date.now() - started) / 1000)}`;
    clock.textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  };
  tick();
  const timerId = window.setInterval(tick, 1000);

  return {
    el,
    setPage(page, isBlack) {
      const total = deck.pageCount;
      current.show(page);
      const hasNext = page < total;
      next.el.hidden = !hasNext;
      endCard.hidden = hasNext;
      nextLabel.hidden = false;
      if (hasNext) next.show(page + 1);
      current.prefetch([page + 1, page - 1]);
      counter.textContent = `Slide ${page} of ${total}`;
      black.hidden = !isBlack;
    },
    setAudience(connected) {
      audience.textContent = connected ? '🖥 Audience window connected' : '🖥 No audience window open';
      audience.classList.toggle('on', connected);
    },
    destroy() {
      window.clearInterval(timerId);
      current.destroy();
      next.destroy();
      el.remove();
    },
  };
}
