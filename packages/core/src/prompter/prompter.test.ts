import { describe, expect, it } from 'vitest';
import { AUTO_SLIDE, DEFAULT_SETTINGS, SETTING_LIMITS, sanitizeSettings } from '../config';
import { AutoSlide } from './autoslide';
import { PlacementEngine, panelRectForZone } from './placement';
import { GazeScroller } from './scroll';
import { countWords, estimateMinutes, parseInline, parseScript, sectionForSlide, slideForSection } from './script';
import { zoneCell, zoneName, zoneOf } from '../geometry';

const VP = { w: 1920, h: 1080 };
const SIZE = { w: 700, h: 500 };

describe('geometry helpers', () => {
  it('maps points to 3x3 zones and clamps outside points', () => {
    expect(zoneOf(10, 10, VP.w, VP.h)).toEqual({ col: 0, row: 0 });
    expect(zoneOf(960, 540, VP.w, VP.h)).toEqual({ col: 1, row: 1 });
    expect(zoneOf(1900, 1070, VP.w, VP.h)).toEqual({ col: 2, row: 2 });
    expect(zoneOf(-500, 5000, VP.w, VP.h)).toEqual({ col: 0, row: 2 });
    expect(zoneName({ col: 2, row: 1 })).toBe('B3');
    expect(zoneCell({ col: 1, row: 1 }, 900, 600)).toEqual({ x: 300, y: 200, w: 300, h: 200 });
  });
});

describe('panelRectForZone', () => {
  it('centres on the cell when there is room', () => {
    const r = panelRectForZone({ col: 1, row: 1 }, VP.w, VP.h, SIZE);
    expect(r.x + r.w / 2).toBeCloseTo(960);
    expect(r.y + r.h / 2).toBeCloseTo(540);
  });

  it('clamps inside the viewport for corner cells', () => {
    const tl = panelRectForZone({ col: 0, row: 0 }, VP.w, VP.h, SIZE, 16);
    expect(tl.x).toBe(16);
    expect(tl.y).toBe(16);
    const br = panelRectForZone({ col: 2, row: 2 }, VP.w, VP.h, SIZE, 16);
    expect(br.x + br.w).toBe(VP.w - 16);
    expect(br.y + br.h).toBe(VP.h - 16);
  });

  it('shrinks the panel if the viewport is smaller than the panel', () => {
    const r = panelRectForZone({ col: 1, row: 1 }, 400, 300, SIZE, 16);
    expect(r.w).toBe(368);
    expect(r.h).toBe(268);
  });
});

describe('PlacementEngine', () => {
  const start = { col: 1, row: 0 } as const;
  const panel = panelRectForZone(start, VP.w, VP.h, SIZE);
  const inside = { x: panel.x + panel.w / 2, y: panel.y + panel.h / 2 };
  const farCorner = { x: 1800, y: 1000 }; // zone C3
  const farLeft = { x: 100, y: 540 }; // zone B1

  const make = () => new PlacementEngine({ dwellMs: 600, cooldownMs: 1500 }, start);
  const step = (e: PlacementEngine, t: number, fixation: { x: number; y: number } | null, faceOk = true, rect = panel) =>
    e.update({ t, fixation, faceOk, viewport: VP, panelRect: rect });

  it('never moves while you read inside the panel', () => {
    const e = make();
    for (let t = 0; t < 10000; t += 33) {
      const p = { x: panel.x + 20 + ((t / 5) % (panel.w - 40)), y: panel.y + 40 + ((t / 9) % (panel.h - 80)) };
      expect(step(e, t, p)).toBeNull();
    }
    expect(e.zone).toEqual(start);
    expect(e.state).toBe('reading');
  });

  it('moves after the dwell time in a different cell', () => {
    const e = make();
    let ev = null;
    let t = 0;
    for (; t <= 500; t += 33) {
      ev = step(e, t, farCorner);
      expect(ev).toBeNull();
    }
    expect(e.state).toBe('candidate');
    expect(e.progress).toBeGreaterThan(0.5);
    for (; t <= 800 && !ev; t += 33) ev = step(e, t, farCorner);
    expect(ev).toEqual({ type: 'move', from: start, to: { col: 2, row: 2 } });
    expect(e.zone).toEqual({ col: 2, row: 2 });
    expect(e.state).toBe('reading');
  });

  it('counts the dwell from when the eyes settled, not when the fixation was noticed', () => {
    // The fixation detector needs ~140 ms to confirm, so the first update arrives at t=140 for a
    // fixation that began at t=0. With a 200 ms dwell the panel should move at ~200, not ~340.
    const fast = new PlacementEngine({ dwellMs: 200, cooldownMs: 600 }, start);
    let movedAt: number | null = null;
    for (let t = 140; t <= 400 && movedAt === null; t += 33) {
      const ev = fast.update({ t, fixation: farCorner, fixationStartT: 0, faceOk: true, viewport: VP, panelRect: panel });
      if (ev) movedAt = t;
    }
    expect(movedAt).not.toBeNull();
    expect(movedAt!).toBeLessThanOrEqual(240);

    // Without the start time it falls back to counting from the first update.
    const slow = new PlacementEngine({ dwellMs: 200, cooldownMs: 600 }, start);
    let slowAt: number | null = null;
    for (let t = 140; t <= 600 && slowAt === null; t += 33) {
      if (step(slow, t, farCorner)) slowAt = t;
    }
    expect(slowAt!).toBeGreaterThanOrEqual(340);
  });

  it('uses 0.2 s as the default look-away time', () => {
    expect(DEFAULT_SETTINGS.dwellMs).toBe(200);
    expect(SETTING_LIMITS.dwellMs.min).toBeLessThanOrEqual(100);
    expect(sanitizeSettings({ dwellMs: 50 }).dwellMs).toBe(SETTING_LIMITS.dwellMs.min);
    expect(sanitizeSettings({ dwellMs: 350 }).dwellMs).toBe(350);
  });

  it('ignores a quick glance and cancels when you look back at the panel', () => {
    const e = make();
    for (let t = 0; t <= 300; t += 33) step(e, t, farCorner);
    expect(e.state).toBe('candidate');
    step(e, 333, inside);
    expect(e.state).toBe('reading');
    for (let t = 366; t <= 800; t += 33) expect(step(e, t, inside)).toBeNull();
    expect(e.zone).toEqual(start);
  });

  it('restarts the dwell when you shift to a third cell', () => {
    const e = make();
    for (let t = 0; t <= 400; t += 33) step(e, t, farCorner);
    let ev = null;
    for (let t = 433; t <= 800; t += 33) ev = step(e, t, farLeft) ?? ev;
    expect(ev).toBeNull(); // only ~370ms in the new cell
    for (let t = 833; t <= 1200; t += 33) ev = step(e, t, farLeft) ?? ev;
    expect(ev).toMatchObject({ to: { col: 0, row: 1 } });
  });

  it('treats a fixation outside the panel but inside its own cell as reading', () => {
    const e = make();
    const cell = zoneCell(start, VP.w, VP.h);
    const p = { x: cell.x + 5, y: cell.y + cell.h - 5 }; // inside zone, outside the clamped panel margin
    for (let t = 0; t < 3000; t += 33) expect(step(e, t, p)).toBeNull();
    expect(e.zone).toEqual(start);
  });

  it('holds a candidate through a saccade gap but drops it when stale', () => {
    const e = make();
    for (let t = 0; t <= 300; t += 33) step(e, t, farCorner);
    step(e, 333, null);
    step(e, 366, null);
    expect(e.state).toBe('candidate');
    for (let t = 400; t <= 900; t += 33) step(e, t, null);
    expect(e.state).toBe('reading');
  });

  it('applies a cooldown after a move', () => {
    const e = make();
    let t = 0;
    let ev = null;
    for (; t < 2000 && !ev; t += 33) ev = step(e, t, farCorner);
    expect(ev).not.toBeNull();
    const movedAt = t;
    const rect2 = panelRectForZone(e.zone, VP.w, VP.h, SIZE);
    let second = null;
    for (; t < movedAt + 1400; t += 33) second = step(e, t, { x: 100, y: 100 }, true, rect2) ?? second;
    expect(second).toBeNull(); // still in cooldown
    for (; t < movedAt + 1400 + 800; t += 33) second = step(e, t, { x: 100, y: 100 }, true, rect2) ?? second;
    expect(second).toMatchObject({ to: { col: 0, row: 0 } });
  });

  it('freezes and forgets the candidate when the face is lost', () => {
    const e = make();
    for (let t = 0; t <= 400; t += 33) step(e, t, farCorner);
    expect(e.state).toBe('candidate');
    step(e, 433, farCorner, false);
    expect(e.state).toBe('reading');
    for (let t = 466; t < 2000; t += 33) expect(step(e, t, farCorner, false)).toBeNull();
  });

  it('does nothing while pinned and resumes after unpinning', () => {
    const e = make();
    e.setPinned(true);
    for (let t = 0; t < 3000; t += 33) expect(step(e, t, farCorner)).toBeNull();
    expect(e.zone).toEqual(start);
    e.setPinned(false);
    let ev = null;
    for (let t = 3000; t < 4000 && !ev; t += 33) ev = step(e, t, farCorner);
    expect(ev).not.toBeNull();
  });

  it('moveTo jumps immediately and starts the cooldown', () => {
    const e = make();
    e.moveTo({ col: 0, row: 2 }, 1000);
    expect(e.zone).toEqual({ col: 0, row: 2 });
    const rect = panelRectForZone(e.zone, VP.w, VP.h, SIZE);
    let ev = null;
    for (let t = 1000; t < 2400; t += 33) ev = step(e, t, farCorner, true, rect) ?? ev;
    expect(ev).toBeNull();
  });
});

describe('GazeScroller', () => {
  const rect = { x: 500, y: 100, w: 700, h: 500 };
  const low = { x: 800, y: 100 + 500 * 0.85 };
  const high = { x: 800, y: 100 + 500 * 0.3 };

  it('scrolls after reading near the bottom for the hold time', () => {
    const s = new GazeScroller({ holdMs: 450, cooldownMs: 800 });
    let delta = 0;
    for (let t = 0; t <= 400; t += 33) expect(s.update(t, low, rect)).toBe(0);
    for (let t = 433; t <= 600 && !delta; t += 33) delta = s.update(t, low, rect);
    expect(delta).toBeCloseTo((0.85 - 0.3) * 500, 5);
  });

  it('does not scroll while reading higher up, outside the panel, or when disabled', () => {
    const s = new GazeScroller();
    for (let t = 0; t < 3000; t += 33) expect(s.update(t, high, rect)).toBe(0);
    for (let t = 0; t < 3000; t += 33) expect(s.update(t, { x: 100, y: 580 }, rect)).toBe(0);
    s.enabled = false;
    for (let t = 0; t < 3000; t += 33) expect(s.update(t, low, rect)).toBe(0);
  });

  it('resets the hold timer when you look away, and respects the cooldown', () => {
    const s = new GazeScroller({ holdMs: 450, cooldownMs: 800 });
    for (let t = 0; t <= 300; t += 33) s.update(t, low, rect);
    s.update(333, high, rect); // glance up resets
    for (let t = 366; t <= 700; t += 33) expect(s.update(t, low, rect)).toBe(0);

    let first = 0;
    let t = 733;
    for (; t < 1500 && !first; t += 33) first = s.update(t, low, rect);
    expect(first).toBeGreaterThan(0);
    let second = 0;
    const firstAt = t;
    for (; t < firstAt + 700; t += 33) second = s.update(t, low, rect) || second;
    expect(second).toBe(0);
  });
});

describe('script parser', () => {
  const src = `Intro line before any heading.

## Slide 1
Good morning everyone.
Today: **three** things [PAUSE]

- first point
- second *point*

## Slide 2
[CLICK] Here is the problem.

### Detail
More text.`;

  it('splits into sections and finds slide numbers', () => {
    const p = parseScript(src);
    expect(p.sections.map((s) => s.title)).toEqual(['', 'Slide 1', 'Slide 2']);
    expect(p.sections.map((s) => s.slide)).toEqual([null, 1, 2]);
    expect(p.sections.map((s) => s.index)).toEqual([0, 1, 2]);
  });

  it('keeps line breaks, lists, bold, italics and cues', () => {
    const s1 = parseScript(src).sections[1];
    const para = s1.blocks.find((b) => b.kind === 'paragraph');
    expect(para && para.kind === 'paragraph' && para.lines).toHaveLength(2);
    const lastLine = para!.kind === 'paragraph' ? para!.lines[1] : [];
    expect(lastLine).toContainEqual({ kind: 'text', text: 'three', bold: true });
    expect(lastLine).toContainEqual({ kind: 'cue', cue: 'PAUSE' });
    const list = s1.blocks.find((b) => b.kind === 'list');
    expect(list && list.kind === 'list' && list.items).toHaveLength(2);
    expect(list!.kind === 'list' ? list!.items[1] : []).toContainEqual({ kind: 'text', text: 'point', italic: true });
  });

  it('does not treat markup as HTML (text stays literal)', () => {
    const inl = parseInline('<img src=x onerror=alert(1)> **b**');
    expect(inl[0]).toEqual({ kind: 'text', text: '<img src=x onerror=alert(1)> ' });
  });

  it('is case-insensitive for cues and handles empty input', () => {
    expect(parseInline('[pause]')).toEqual([{ kind: 'cue', cue: 'PAUSE' }]);
    expect(parseScript('').sections).toEqual([]);
    expect(parseScript('   \n\n  ').sections).toEqual([]);
  });

  it('counts spoken words, excluding headings, cues and markdown symbols', () => {
    expect(countWords('## Slide 1\nHello **big** world [PAUSE]\n- one two')).toBe(5);
    expect(countWords("don't stop")).toBe(2);
    expect(estimateMinutes(260)).toBeCloseTo(2);
  });
});

describe('slides and script sections', () => {
  it('matches "## Slide N" headings to slide numbers, in any order', () => {
    const p = parseScript('Intro words\n\n## Slide 2\nsecond\n\n## Slide 1\nfirst\n\n## Slide 5\nfifth');
    expect(sectionForSlide(p, 1)).toBe(2);
    expect(sectionForSlide(p, 2)).toBe(1);
    expect(sectionForSlide(p, 5)).toBe(3);
    expect(sectionForSlide(p, 3)).toBeNull();
    expect(slideForSection(p, 3)).toBe(5);
    expect(slideForSection(p, 0)).toBeNull();
  });

  it('falls back to titled sections in order when headings are not numbered', () => {
    const p = parseScript('## Welcome\nhi\n\n## The plan\nplan\n\n## Wrap up\nbye');
    expect(sectionForSlide(p, 1)).toBe(0);
    expect(sectionForSlide(p, 3)).toBe(2);
    expect(sectionForSlide(p, 4)).toBeNull();
    expect(slideForSection(p, 1)).toBe(2);
  });

  it('returns null for a script with no sections', () => {
    expect(sectionForSlide(parseScript(''), 1)).toBeNull();
  });
});

describe('automatic slide changes', () => {
  // Sections: 0 = intro (no slide), 1 = slide 1, 2 = slide 2, 3 = slide 3.
  const script = parseScript('Intro\n\n## Slide 1\none\n\n## Slide 2\ntwo\n\n## Slide 3\nthree');
  const make = () => new AutoSlide(script);

  it('is off by default and the setting is kept when valid', () => {
    expect(DEFAULT_SETTINGS.autoSlides).toBe(false);
    expect(sanitizeSettings({ autoSlides: true }).autoSlides).toBe(true);
    expect(sanitizeSettings({ autoSlides: 'yes' }).autoSlides).toBe(false);
  });

  it('does nothing while you are still in the current slide\'s part', () => {
    const a = make();
    expect(a.hear(0, 1, 5, 1, 3)).toBeNull();
    expect(a.hear(100, 1, 9, 1, 3)).toBeNull();
    expect(a.wakeIn(100, 1)).toBeNull();
  });

  it('does not change on the first word of the next part, but does on the second', () => {
    const a = make();
    expect(a.hear(0, 2, 0, 1, 3)).toBeNull();
    expect(a.hear(150, 2, 1, 1, 3)).toBe(2);
  });

  it('changes after a short wait if the part is only one word long or you pause', () => {
    const a = make();
    expect(a.hear(0, 2, 0, 1, 3)).toBeNull();
    expect(a.wakeIn(100, 1)).toBe(AUTO_SLIDE.forwardConfirmMs - 100);
    expect(a.tick(AUTO_SLIDE.forwardConfirmMs - 1, 1)).toBeNull();
    expect(a.tick(AUTO_SLIDE.forwardConfirmMs, 1)).toBe(2);
    expect(a.wakeIn(1000, 2)).toBeNull();
  });

  it('a stray word in another part is forgotten when the speaker is back where they were', () => {
    const a = make();
    expect(a.hear(0, 2, 0, 1, 3)).toBeNull();
    expect(a.hear(100, 1, 7, 1, 3)).toBeNull();
    expect(a.tick(2000, 1)).toBeNull();
  });

  it('follows a skip ahead, but not to a slide that does not exist', () => {
    const a = make();
    expect(a.hear(0, 3, 1, 1, 3)).toBe(3);
    expect(a.hear(0, 3, 5, 1, 2)).toBeNull(); // the deck only has 2 slides
  });

  it('ignores parts that belong to no slide', () => {
    const a = make();
    expect(a.hear(0, 0, 5, 2, 3)).toBeNull();
    expect(a.hear(0, null, 0, 2, 3)).toBeNull();
  });

  it('going back needs more words and more time', () => {
    const a = make();
    expect(a.hear(0, 1, 1, 2, 3)).toBeNull();
    expect(a.hear(50, 1, 2, 2, 3)).toBeNull();
    expect(a.hear(100, 1, AUTO_SLIDE.backWords - 1, 2, 3)).toBe(1);
    const b = make();
    expect(b.hear(0, 1, 0, 2, 3)).toBeNull();
    expect(b.tick(AUTO_SLIDE.forwardConfirmMs + 10, 2)).toBeNull();
    expect(b.tick(AUTO_SLIDE.backConfirmMs, 2)).toBe(1);
  });

  it('a slide key you press yourself wins for a few seconds', () => {
    const a = make();
    a.manualChange(1000);
    expect(a.hear(1500, 3, 4, 2, 3)).toBeNull();
    expect(a.hear(1000 + AUTO_SLIDE.graceMs - 1, 3, 4, 2, 3)).toBeNull();
    expect(a.hear(1000 + AUTO_SLIDE.graceMs, 3, 4, 2, 3)).toBe(3);
  });

  it('works with titled sections when headings are not numbered', () => {
    const titled = new AutoSlide(parseScript('## Welcome\nhi there\n\n## The plan\nplan it'));
    expect(titled.hear(0, 1, 1, 1, 2)).toBe(2);
  });

  it('reset forgets a waiting change', () => {
    const a = make();
    a.hear(0, 2, 0, 1, 3);
    a.reset();
    expect(a.wakeIn(10, 1)).toBeNull();
    expect(a.tick(5000, 1)).toBeNull();
  });
});
