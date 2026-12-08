/**
 * Shows one slide at a time, fitted into its container, with a small cache of rendered
 * pages so moving to the next or previous slide is instant.
 */
import { h } from '../dom';
import type { SlideDeck } from './pdf';

const MAX_PIXELS = 10_000_000; // keep memory sane on 4K audience screens
const MAX_CACHE = 5;

export class SlideCanvas {
  readonly el: HTMLElement;
  private view = h('canvas', { class: 'slide-canvas' });
  private cache = new Map<string, HTMLCanvasElement>();
  private pending = new Map<string, Promise<HTMLCanvasElement | null>>();
  private current = 0;
  private generation = 0;
  private resizeTimer = 0;
  private observer: ResizeObserver;
  private dead = false;

  constructor(
    private deck: SlideDeck,
    /** Cap on device-pixel ratio (thumbnails do not need more than 1). */
    private maxDpr = 2,
  ) {
    this.el = h('div', { class: 'slide-box' }, this.view);
    this.observer = new ResizeObserver(() => {
      window.clearTimeout(this.resizeTimer);
      this.resizeTimer = window.setTimeout(() => this.refit(), 120);
    });
    this.observer.observe(this.el);
  }

  setDeck(deck: SlideDeck): void {
    this.deck = deck;
    this.cache.clear();
    this.pending.clear();
    this.generation++;
    if (this.current) this.show(this.current);
  }

  /** The container size in device pixels, and how many device pixels make one CSS pixel. */
  private box(): { w: number; h: number; ratio: number } {
    const r = this.el.getBoundingClientRect();
    let ratio = Math.min(window.devicePixelRatio || 1, this.maxDpr);
    const px = r.width * ratio * (r.height * ratio);
    if (px > MAX_PIXELS) ratio *= Math.sqrt(MAX_PIXELS / px);
    return { w: Math.max(1, Math.floor(r.width * ratio)), h: Math.max(1, Math.floor(r.height * ratio)), ratio };
  }

  private key(page: number, b: { w: number; h: number }): string {
    return `${this.generation}:${page}:${b.w}x${b.h}`;
  }

  private ensure(page: number): Promise<HTMLCanvasElement | null> {
    if (page < 1 || page > this.deck.pageCount) return Promise.resolve(null);
    const b = this.box();
    if (b.w < 8 || b.h < 8) return Promise.resolve(null);
    const key = this.key(page, b);
    const hit = this.cache.get(key);
    if (hit) {
      this.cache.delete(key);
      this.cache.set(key, hit); // most recently used last
      return Promise.resolve(hit);
    }
    const inflight = this.pending.get(key);
    if (inflight) return inflight;

    const canvas = document.createElement('canvas');
    const p = this.deck
      .renderFit(page, canvas, b.w, b.h)
      .then(() => {
        this.cache.set(key, canvas);
        while (this.cache.size > MAX_CACHE) this.cache.delete(this.cache.keys().next().value as string);
        return canvas;
      })
      .catch(() => null)
      .finally(() => this.pending.delete(key));
    this.pending.set(key, p);
    return p;
  }

  /** Show page `n` (1-based). */
  show(n: number): void {
    this.current = n;
    void this.ensure(n).then((c) => {
      if (this.dead || !c || this.current !== n) return;
      const { ratio } = this.box();
      this.view.width = c.width;
      this.view.height = c.height;
      this.view.style.width = `${c.width / ratio}px`;
      this.view.style.height = `${c.height / ratio}px`;
      this.view.getContext('2d')?.drawImage(c, 0, 0);
      this.view.dataset.page = String(n);
    });
  }

  /** Render pages ahead of time. */
  prefetch(pages: number[]): void {
    for (const p of pages) void this.ensure(p);
  }

  private refit(): void {
    if (this.dead || !this.current) return;
    this.show(this.current);
  }

  destroy(): void {
    this.dead = true;
    this.observer.disconnect();
    window.clearTimeout(this.resizeTimer);
    this.cache.clear();
    this.pending.clear();
    this.el.remove();
  }
}
