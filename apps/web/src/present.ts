/**
 * The presenting view: a full-screen page with the script panel floating in one
 * cell of a 3x3 grid. Gaze decides which cell (via the placement engine) and,
 * optionally, scrolls the script as you read.
 */
import {
  GAZE,
  FixationDetector,
  GazeScroller,
  OneEuro2D,
  PlacementEngine,
  SETTING_LIMITS,
  clamp,
  panelRectForZone,
  predict,
  zoneCell,
  zoneName,
  type CalibrationModel,
  type Fixation,
  type ParsedScript,
  type PrompterSettings,
  type Rect,
} from '@gazeprompter/core';
import { h } from './dom';
import { renderScript } from './scriptView';
import type { GazeFrame, GazeTracker } from './tracker';

export type ExitReason = 'user' | 'recalibrate' | 'fullscreen-exit' | 'camera-lost';

export interface PresentOptions {
  tracker: GazeTracker;
  model: CalibrationModel;
  script: ParsedScript;
  settings: PrompterSettings;
  onSettingsChange: (s: PrompterSettings) => void;
  onExit: (reason: ExitReason) => void;
}

export interface PresentHandle {
  stop(): void;
}

export function startPresenting(host: HTMLElement, o: PresentOptions): PresentHandle {
  const { tracker, model } = o;
  const settings: PrompterSettings = { ...o.settings };

  /* ---------- DOM ---------- */
  const rendered = renderScript(o.script);
  const content = h('div', { class: 'panel-content' }, rendered.root);
  const viewport = h('div', { class: 'panel-viewport' }, content);
  const badge = h('div', { class: 'panel-badge' });
  const panel = h('div', { class: 'panel' }, viewport, badge);
  const zoneHint = h('div', { class: 'zone-hint off' }, h('div', { class: 'zone-hint-bar' }));
  const gazeDot = h('div', { class: 'gaze-dot' });
  const hud = h('div', { class: 'hud', role: 'status' });
  const toast = h('div', { class: 'toast' });
  const help = h(
    'div',
    { class: 'help' },
    h('strong', null, 'Look at another area for a moment and the script follows. '),
    'Space: pause auto-scroll · P: pin · ←/→: sections · ↑/↓: scroll · +/−: text size · D: gaze dot · H: status · C: recalibrate · Esc: exit',
  );
  const grid = h('div', { class: 'grid-lines' });
  // Help text first so the panel is always drawn over it.
  const root = h('div', { class: 'present' }, grid, help, zoneHint, panel, gazeDot, hud, toast);
  host.appendChild(root);

  /* ---------- State ---------- */
  const placement = new PlacementEngine({ dwellMs: settings.dwellMs }, { col: 1, row: 0 });
  const filter = new OneEuro2D(GAZE.filter.minCutoff, GAZE.filter.beta, GAZE.filter.dCutoff);
  const detector = new FixationDetector({
    minDurationMs: GAZE.fixation.minDurationMs,
    dispersionPx: GAZE.fixation.dispersionFrac * window.innerWidth,
    maxWindowMs: GAZE.fixation.maxWindowMs,
  });
  const scroller = new GazeScroller();
  scroller.enabled = settings.gazeScroll;

  let faceOk = false;
  let lastGoodT = -Infinity;
  let fixation: Fixation | null = null;
  let gaze: { x: number; y: number } | null = null;
  let panelRect: Rect = { x: 0, y: 0, w: 0, h: 0 };
  let scrollPos = 0;
  let scrollTarget = 0;
  let stopped = false;
  let rafId = 0;
  let lastRaf = performance.now();
  let hudAt = 0;
  let toastTimer = 0;

  /* ---------- Layout ---------- */
  function applySettingsToDom(): void {
    root.style.setProperty('--fs', `${settings.fontSize}px`);
    root.style.setProperty('--panel-opacity', String(settings.panelOpacity));
    gazeDot.style.display = settings.showGazeDot ? '' : 'none';
    hud.style.display = settings.showHud ? '' : 'none';
    placement.setOptions({ dwellMs: settings.dwellMs });
    scroller.enabled = settings.gazeScroll;
  }

  function layout(animate: boolean): void {
    const W = window.innerWidth;
    const H = window.innerHeight;
    const size = {
      w: clamp(settings.panelWidth * W, 340, 1100),
      h: clamp(settings.panelHeight * H, 220, Math.max(220, H - 32)),
    };
    panelRect = panelRectForZone(placement.zone, W, H, size);
    panel.style.transition = animate ? '' : 'none';
    panel.style.width = `${panelRect.w}px`;
    panel.style.height = `${panelRect.h}px`;
    panel.style.transform = `translate(${panelRect.x}px, ${panelRect.y}px)`;
    detector.setOptions({ dispersionPx: GAZE.fixation.dispersionFrac * W });
    clampScroll();
  }

  function maxScroll(): number {
    return Math.max(0, content.offsetHeight - panelRect.h * 0.45);
  }

  function clampScroll(): void {
    scrollTarget = clamp(scrollTarget, 0, maxScroll());
  }

  function scrollBy(px: number): void {
    scrollTarget = clamp(scrollTarget + px, 0, maxScroll());
  }

  function showToast(text: string): void {
    toast.textContent = text;
    toast.classList.add('on');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove('on'), 1600);
  }

  function updateBadge(): void {
    badge.textContent = placement.pinned ? '📌 pinned' : '';
    panel.classList.toggle('pinned', placement.pinned);
  }

  /* ---------- Gaze pipeline ---------- */
  function onFrame(f: GazeFrame): void {
    if (stopped) return;
    const W = window.innerWidth;
    const H = window.innerHeight;

    if (f.status === 'ok' && f.features) {
      const [nx, ny] = predict(model, f.features);
      const [sx, sy] = filter.filter(clamp(nx, -0.1, 1.1) * W, clamp(ny, -0.1, 1.1) * H, f.t);
      gaze = { x: sx, y: sy };
      fixation = detector.update(f.t, sx, sy);
      lastGoodT = f.t;
      faceOk = true;
    } else if (f.status === 'blink') {
      // Face is there, eyes are shut: keep what we had, feed nothing.
      lastGoodT = f.t;
      fixation = detector.current();
    } else if (f.t - lastGoodT > GAZE.faceLostMs) {
      faceOk = false;
      fixation = null;
      gaze = null;
      filter.reset();
      detector.reset();
      scroller.reset();
    }

    const ev = placement.update({ t: f.t, fixation, faceOk, viewport: { w: W, h: H }, panelRect });
    if (ev) {
      layout(true);
      scroller.reset();
    }

    const d = scroller.update(f.t, fixation, panelRect);
    if (d) scrollBy(d);

    paintOverlays(f.t);
  }

  function paintOverlays(t: number): void {
    if (settings.showGazeDot && gaze) gazeDot.style.transform = `translate(${gaze.x}px, ${gaze.y}px)`;
    gazeDot.classList.toggle('lost', !faceOk);

    const cz = placement.candidateZone;
    if (cz) {
      const c = zoneCell(cz, window.innerWidth, window.innerHeight);
      zoneHint.style.transform = `translate(${c.x}px, ${c.y}px)`;
      zoneHint.style.width = `${c.w}px`;
      zoneHint.style.height = `${c.h}px`;
      zoneHint.style.setProperty('--p', String(placement.progress));
      zoneHint.classList.remove('off');
    } else {
      zoneHint.classList.add('off');
    }

    if (t - hudAt > 250) {
      hudAt = t;
      hud.replaceChildren(
        h('span', { class: `dot ${faceOk ? 'ok' : 'bad'}` }),
        `${faceOk ? 'tracking' : 'no face'} · ${tracker.fps} fps · zone ${zoneName(placement.zone)} · ${
          placement.pinned ? 'pinned' : 'following'
        } · scroll ${scroller.enabled ? 'on' : 'paused'}`,
      );
    }
  }

  /* ---------- Smooth scrolling ---------- */
  function animate(now: number): void {
    if (stopped) return;
    const dt = Math.min(now - lastRaf, 100);
    lastRaf = now;
    const k = 1 - Math.exp(-dt / 110);
    scrollPos += (scrollTarget - scrollPos) * k;
    if (Math.abs(scrollTarget - scrollPos) < 0.05) scrollPos = scrollTarget;
    content.style.transform = `translateY(${-scrollPos}px)`;
    rafId = requestAnimationFrame(animate);
  }

  /* ---------- Input ---------- */
  function sectionOffsets(): number[] {
    return rendered.sections.map((s) => s.offsetTop);
  }

  function jumpSection(dir: 1 | -1): void {
    const offs = sectionOffsets();
    if (!offs.length) return;
    const here = scrollTarget + 4;
    if (dir === 1) scrollTarget = offs.find((o) => o > here + 8) ?? scrollTarget;
    else {
      const prev = [...offs].reverse().find((o) => o < here - 8);
      scrollTarget = prev ?? 0;
    }
    clampScroll();
  }

  function changeFont(delta: number): void {
    const { min, max } = SETTING_LIMITS.fontSize;
    settings.fontSize = clamp(settings.fontSize + delta, min, max);
    applySettingsToDom();
    o.onSettingsChange({ ...settings });
    // Content height changes with font size.
    requestAnimationFrame(clampScroll);
    showToast(`Text size ${settings.fontSize}px`);
  }

  function onKey(e: KeyboardEvent): void {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const lineStep = settings.fontSize * 1.6;
    switch (e.key) {
      case ' ':
        e.preventDefault();
        settings.gazeScroll = !settings.gazeScroll;
        applySettingsToDom();
        o.onSettingsChange({ ...settings });
        showToast(settings.gazeScroll ? 'Auto-scroll on' : 'Auto-scroll paused');
        break;
      case 'p':
      case 'P':
        placement.setPinned(!placement.pinned);
        updateBadge();
        showToast(placement.pinned ? 'Panel pinned here' : 'Panel follows your gaze');
        break;
      case 'd':
      case 'D':
        settings.showGazeDot = !settings.showGazeDot;
        applySettingsToDom();
        o.onSettingsChange({ ...settings });
        showToast(settings.showGazeDot ? 'Gaze dot on' : 'Gaze dot off');
        break;
      case 'h':
      case 'H':
        settings.showHud = !settings.showHud;
        applySettingsToDom();
        o.onSettingsChange({ ...settings });
        break;
      case 'c':
      case 'C':
        o.onExit('recalibrate');
        break;
      case 'Escape':
        o.onExit('user');
        break;
      case 'ArrowDown':
        e.preventDefault();
        scrollBy(lineStep * 2);
        break;
      case 'ArrowUp':
        e.preventDefault();
        scrollBy(-lineStep * 2);
        break;
      case 'PageDown':
        e.preventDefault();
        scrollBy(panelRect.h * 0.8);
        break;
      case 'PageUp':
        e.preventDefault();
        scrollBy(-panelRect.h * 0.8);
        break;
      case 'Home':
        scrollTarget = 0;
        break;
      case 'ArrowRight':
        e.preventDefault();
        jumpSection(1);
        break;
      case 'ArrowLeft':
        e.preventDefault();
        jumpSection(-1);
        break;
      case '+':
      case '=':
        changeFont(2);
        break;
      case '-':
      case '_':
        changeFont(-2);
        break;
      default:
        break;
    }
  }

  function onWheel(e: WheelEvent): void {
    e.preventDefault();
    scrollBy(e.deltaY);
  }

  function onResize(): void {
    layout(false);
  }

  function onFullscreenChange(): void {
    if (!document.fullscreenElement && !stopped) o.onExit('fullscreen-exit');
  }

  /* ---------- Start ---------- */
  applySettingsToDom();
  updateBadge();
  layout(false);
  // A frame to let the browser measure the content before the first clamp.
  requestAnimationFrame(() => {
    clampScroll();
  });
  rafId = requestAnimationFrame(animate);

  const off = tracker.on(onFrame);
  window.addEventListener('keydown', onKey);
  window.addEventListener('resize', onResize);
  panel.addEventListener('wheel', onWheel, { passive: false });
  document.addEventListener('fullscreenchange', onFullscreenChange);

  // Fade the help text after a while.
  const helpTimer = window.setTimeout(() => help.classList.add('fade'), 9000);

  const watchdog = window.setInterval(() => {
    if (tracker.status === 'error') o.onExit('camera-lost');
  }, 1000);

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      off();
      cancelAnimationFrame(rafId);
      window.clearTimeout(helpTimer);
      window.clearTimeout(toastTimer);
      window.clearInterval(watchdog);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      root.remove();
    },
  };
}
