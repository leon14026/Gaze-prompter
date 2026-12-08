/**
 * The presenting view: a full-screen page with the script panel floating in one
 * cell of a 3x3 grid. Gaze decides which cell (via the placement engine) and,
 * optionally, scrolls the script as you read.
 */
import {
  DRIFT,
  GAZE,
  PLACEMENT,
  AutoSlide,
  DriftCorrector,
  FixationDetector,
  GazeScroller,
  OneEuro2D,
  PlacementEngine,
  SETTING_LIMITS,
  buildScriptIndex,
  clamp,
  panelRectForZone,
  predict,
  predictHead,
  inflateRect,
  pointInRect,
  sectionForSlide,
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
import type { SlideDeck } from './slides/pdf';
import { createStage, type Stage } from './slides/stage';
import type { SlideLink } from './slides/sync';
import type { GazeFrame, GazeTracker } from './tracker';
import { VoiceFollower, type FollowerStatus, type MoveEvent } from './voice/follow';
import { createVoiceSession } from './voice/session';

export type ExitReason = 'user' | 'recalibrate' | 'fullscreen-exit' | 'camera-lost';

export interface PresentOptions {
  tracker: GazeTracker;
  model: CalibrationModel;
  script: ParsedScript;
  settings: PrompterSettings;
  onSettingsChange: (s: PrompterSettings) => void;
  onExit: (reason: ExitReason) => void;
  /** Slides to show on this screen and (through `link`) on the audience screen. */
  deck?: SlideDeck | null;
  link?: SlideLink | null;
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
  const voiceBadge = h('div', { class: 'voice-badge', hidden: true, role: 'status' });
  const nextChip = h('button', { class: 'next-chip', type: 'button', hidden: true }, 'Next slide →');
  const panel = h('div', { class: 'panel' }, viewport, badge, voiceBadge, nextChip);
  const zoneHint = h('div', { class: 'zone-hint off' }, h('div', { class: 'zone-hint-bar' }));
  const gazeDot = h('div', { class: 'gaze-dot' });
  const hud = h('div', { class: 'hud', role: 'status' });
  const toast = h('div', { class: 'toast' });
  const help = h(
    'div',
    { class: 'help' },
    h('strong', null, 'Look at another area for a moment and the script follows. '),
    o.deck
      ? '→/←: next/previous slide · B: blank audience screen · V: voice on/off · A: slides change by voice · R: re-anchor voice · G: re-centre gaze · Space: pause gaze scroll · P: pin · ↑/↓: scroll · +/−: text size · [ ]: panel speed · C: recalibrate · Esc: exit'
      : 'Space: pause auto-scroll · P: pin · ←/→: sections · ↑/↓: scroll · V: voice on/off · R: re-anchor voice · G: re-centre gaze · +/−: text size · [ ]: panel speed · D: gaze dot · H: status · C: recalibrate · Esc: exit',
  );
  const grid = h('div', { class: 'grid-lines' });
  // Help text first so the panel is always drawn over it.
  const deck = o.deck ?? null;
  const link = o.link ?? null;
  const stage: Stage | null = deck ? createStage(deck) : null;
  // Slides first, so everything else is drawn over them.
  const root = h('div', { class: `present${deck ? ' has-slides' : ''}` }, stage?.el, grid, help, zoneHint, panel, gazeDot, hud, toast);
  host.appendChild(root);

  /* ---------- State ---------- */
  const placement = new PlacementEngine(
    { dwellMs: settings.dwellMs, cooldownMs: settings.moveCooldownMs },
    { col: 1, row: 0 },
  );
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

  /* Slides */
  let page = 1;
  let black = false;
  let audienceUp = false;

  /* Voice */
  const index = buildScriptIndex(o.script);
  const autoSlide = new AutoSlide(o.script);
  let autoTimer = 0;
  const wordEls = rendered.words;
  let follower: VoiceFollower | null = null;
  /** The follower is kept while voice is switched off (V), so its place in the script is not lost. */
  let voiceOn = false;
  let voiceStatus: FollowerStatus | null = null;
  let lastVoiceSection: number | null = null;
  let lastVoiceToken = -1;
  let lastVoiceMoveAt = -Infinity;

  /* Tracking corrections (v0.3) */
  const drift = new DriftCorrector(window.innerWidth / window.innerHeight);
  /** Point with the head instead of the eyes (needs a calibration that includes the nose-pointing step). */
  const headMode = settings.pointer === 'head' && model.head !== null;
  let recenter: { target: [number, number]; from: number; until: number; seen: [number, number][]; done: (ok: boolean) => void } | null = null;
  let lastMoveAt = -Infinity;
  const recenterDot = h('div', { class: 'recenter-dot', hidden: true });

  /* ---------- Layout ---------- */
  function applySettingsToDom(): void {
    root.style.setProperty('--fs', `${settings.fontSize}px`);
    root.style.setProperty('--panel-opacity', String(settings.panelOpacity));
    root.classList.toggle('dim-spoken', settings.dimSpoken);
    gazeDot.style.display = settings.showGazeDot ? '' : 'none';
    hud.style.display = settings.showHud ? '' : 'none';
    placement.setOptions({ dwellMs: settings.dwellMs, cooldownMs: settings.moveCooldownMs });
    // With head pointing the estimate says where your head points, not which line you read.
    scroller.enabled = settings.gazeScroll && !voiceDrives() && !headMode;
  }

  /** While the voice is being followed, it (not the eyes) moves the script. */
  function voiceDrives(): boolean {
    return voiceOn && voiceStatus?.engine === 'listening';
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

  function showToast(text: string, ms = 1600): void {
    toast.textContent = text;
    toast.classList.add('on');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove('on'), ms);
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
      const raw = (headMode ? predictHead(model, f.features) : null) ?? predict(model, f.features);
      const [nx, ny] = drift.apply(raw);
      if (recenter && f.t >= recenter.from && f.t <= recenter.until) recenter.seen.push([nx, ny]);
      const [sx, sy] = filter.filter(clamp(nx, -0.1, 1.1) * W, clamp(ny, -0.1, 1.1) * H, f.t);
      gaze = { x: sx, y: sy };
      fixation = detector.update(f.t, sx, sy);
      lastGoodT = f.t;
      faceOk = true;
      learnDrift(f.t, W, H);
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

    const ev = placement.update({
      t: f.t,
      fixation,
      fixationStartT: detector.current()?.startT,
      faceOk,
      viewport: { w: W, h: H },
      panelRect,
    });
    if (ev) {
      lastMoveAt = f.t;
      layout(true);
      scroller.reset();
    }
    if (recenter && f.t > recenter.until) finishRecenter();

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
        } · scroll ${voiceDrives() ? 'by voice' : scroller.enabled ? 'by gaze' : 'paused'} · ${headMode ? 'head' : 'eyes'}${
          Math.round(drift.offset[0] * 100) || Math.round(drift.offset[1] * 100)
            ? ` · drift fix ${Math.round(drift.offset[0] * 100)}%, ${Math.round(drift.offset[1] * 100)}%`
            : ''
        }`,
      );
    }
  }

  /* ---------- Drift correction ---------- */
  /**
   * Whenever we can tell where you are looking, nudge the correction towards it:
   *  - the word you are saying (voice following), and
   *  - without voice, reading inside the panel (only pulls estimates from just outside the text back in).
   * Head pointing has no such clue (your eyes read while your head stays put), so only G re-centres it.
   */
  function learnDrift(t: number, W: number, H: number): void {
    if (headMode || !fixation || recenter || placement.pinned) return;
    const seen: [number, number] = [fixation.x / W, fixation.y / H];
    const now = performance.now();
    if (voiceOn && voiceStatus?.engine === 'listening' && voiceStatus.vad === 'speaking' && !voiceStatus.lost && now - lastVoiceMoveAt < 1500) {
      const id = follower?.currentWord ?? -1;
      const el = id >= 0 ? wordEls[id] : null;
      if (!el) return;
      const r = el.getBoundingClientRect();
      if (r.height === 0 || !pointInRect({ x: r.x + r.width / 2, y: r.y + r.height / 2 }, panelRect)) return;
      // Only when you seem to be reading (gaze near the word): talking to the audience teaches nothing.
      drift.observe(seen, [(r.x + r.width / 2) / W, (r.y + r.height / 2) / H], DRIFT.voiceWeight, DRIFT.voiceMaxResidual);
      return;
    }
    if (t - lastMoveAt < 1200 || placement.state !== 'reading') return;
    if (!pointInRect(fixation, inflateRect(panelRect, PLACEMENT.panelMarginPx))) return;
    const inset = 0.08;
    const inner = {
      x: panelRect.x + panelRect.w * inset,
      y: panelRect.y + panelRect.h * inset,
      w: panelRect.w * (1 - 2 * inset),
      h: panelRect.h * (1 - 2 * inset),
    };
    const tx = clamp(fixation.x, inner.x, inner.x + inner.w);
    const ty = clamp(fixation.y, inner.y, inner.y + inner.h);
    if (tx !== fixation.x || ty !== fixation.y) drift.observe(seen, [tx / W, ty / H], DRIFT.readWeight);
  }

  /** G: look at (or point your nose at) a dot in the middle of the panel to re-centre. */
  function startRecenter(): void {
    if (recenter) return;
    if (!faceOk) {
      showToast('Face the camera first, then press G.');
      return;
    }
    const W = window.innerWidth;
    const H = window.innerHeight;
    const cx = panelRect.x + panelRect.w / 2;
    const cy = panelRect.y + panelRect.h / 2;
    recenterDot.style.left = `${cx}px`;
    recenterDot.style.top = `${cy}px`;
    recenterDot.hidden = false;
    const t = performance.now();
    recenter = {
      target: [cx / W, cy / H],
      from: t + DRIFT.recenterWaitMs,
      until: t + DRIFT.recenterWaitMs + DRIFT.recenterCollectMs,
      seen: [],
      done: (ok) => showToast(ok ? 'Gaze re-centred' : "Couldn't re-centre: keep looking at the dot and try G again.", ok ? 1600 : 3500),
    };
    showToast(headMode ? 'Point your nose at the dot…' : 'Look at the dot…', DRIFT.recenterWaitMs + DRIFT.recenterCollectMs);
  }

  function finishRecenter(): void {
    const r = recenter;
    if (!r) return;
    recenter = null;
    recenterDot.hidden = true;
    // `seen` already includes the current correction, so the snap adds to it.
    const ok = drift.snap(r.seen, r.target);
    if (ok) {
      filter.reset();
      detector.reset();
    }
    r.done(ok);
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

  /* ---------- Slides ---------- */
  function setPage(next: number, opts: { silent?: boolean; fromVoice?: boolean } = {}): void {
    if (!deck) return;
    const p = clamp(Math.trunc(next), 1, deck.pageCount);
    const changed = p !== page;
    page = p;
    // A slide you changed yourself wins over voice for a few seconds.
    if (!opts.fromVoice) autoSlide.manualChange(performance.now());
    stage?.setPage(page, black);
    publish();
    if (!changed) return;
    if (opts.fromVoice) {
      // The voice is already in this slide's part of the script; do not move it.
      updateNextChip();
      return;
    }
    // Bring the matching part of the script into view and tell the voice where we are.
    const sec = sectionForSlide(o.script, page);
    if (sec !== null && rendered.sections[sec]) {
      placeAt(rendered.sections[sec].offsetTop);
      follower?.moveToSection(sec);
      lastVoiceSection = sec;
      lastVoiceToken = -1;
      updateNextChip();
    }
    if (!opts.silent) showToast(`Slide ${page} of ${deck.pageCount}`);
  }

  function publish(): void {
    if (deck) link?.send({ type: 'state', deckId: deck.id, page, black });
  }

  function toggleBlack(): void {
    black = !black;
    stage?.setPage(page, black);
    publish();
    showToast(black ? 'Audience screen blank' : 'Audience screen showing');
  }

  function slideKey(key: string): boolean {
    switch (key) {
      case 'ArrowRight':
      case 'PageDown':
        setPage(page + 1);
        return true;
      case 'ArrowLeft':
      case 'PageUp':
        setPage(page - 1);
        return true;
      case 'Home':
        setPage(1);
        return true;
      case 'End':
        if (deck) setPage(deck.pageCount);
        return true;
      case 'b':
      case 'B':
      case '.':
        toggleBlack();
        return true;
      default:
        return false;
    }
  }

  /* ---------- Voice ---------- */
  /** Distance from the top of the script to this element, however deeply it is nested. */
  function offsetInContent(el: HTMLElement): number {
    return el.getBoundingClientRect().top - content.getBoundingClientRect().top;
  }

  /** Scroll so this script position sits on the reading line (a third of the way down the panel). */
  function placeAt(top: number, line = settings.readingLine): void {
    scrollTarget = clamp(top - panelRect.h * line, 0, maxScroll());
  }

  function onVoiceMove(e: MoveEvent): void {
    const el = e.wordId >= 0 ? wordEls[e.wordId] : null;
    if (el) placeAt(offsetInContent(el));
    lastVoiceSection = e.section;
    lastVoiceToken = e.tokenPos;
    lastVoiceMoveAt = performance.now();
    updateNextChip();
    considerAutoSlide();
  }

  /** With "change slides automatically" on, move to the slide whose part of the script is being spoken. */
  function considerAutoSlide(): void {
    window.clearTimeout(autoTimer);
    if (!deck || !voiceOn || !settings.autoSlides || lastVoiceSection === null || lastVoiceToken < 0) return;
    const first = index.sectionFirstToken[lastVoiceSection];
    const wordsIn = first >= 0 ? Math.max(0, lastVoiceToken - first) : 0;
    const now = performance.now();
    const next = autoSlide.hear(now, lastVoiceSection, wordsIn, page, deck.pageCount);
    if (next !== null) {
      setPage(next, { silent: true, fromVoice: true });
      return;
    }
    const wake = autoSlide.wakeIn(now, page);
    if (wake === null) return;
    autoTimer = window.setTimeout(() => {
      if (!deck || !voiceOn || !settings.autoSlides) return;
      const late = autoSlide.tick(performance.now(), page);
      if (late !== null) setPage(late, { silent: true, fromVoice: true });
    }, wake + 5);
  }

  /** `A`: change slides by voice, or only with the keys. */
  function toggleAutoSlides(): void {
    if (!deck) {
      showToast('Load slides first to change them by voice.');
      return;
    }
    settings.autoSlides = !settings.autoSlides;
    o.onSettingsChange({ ...settings });
    window.clearTimeout(autoTimer);
    autoSlide.reset();
    updateNextChip();
    paintVoiceBadge();
    showToast(
      !settings.autoSlides
        ? 'Slides change only with the keys'
        : voiceOn
          ? 'Slides now change as you speak'
          : 'Slides will change as you speak · turn voice on with V',
      3500,
    );
  }

  /** "Next slide" appears when the last few words of this slide's part of the script are being read. */
  function updateNextChip(): void {
    let show = false;
    if (deck && voiceOn && !settings.autoSlides && page < deck.pageCount && lastVoiceSection !== null && lastVoiceToken >= 0) {
      const mine = sectionForSlide(o.script, page);
      const last = index.sectionLastToken[lastVoiceSection];
      show = mine === lastVoiceSection && last >= 0 && lastVoiceToken >= last - 2;
    }
    nextChip.hidden = !show;
  }

  function paintVoiceBadge(): void {
    const st = voiceStatus;
    if (!voiceOn || !st) {
      voiceBadge.hidden = true;
      return;
    }
    voiceBadge.hidden = false;
    let cls = 'voice-badge';
    let text: string;
    if (st.engine === 'error') {
      cls += ' bad';
      text = '🎙 voice stopped';
    } else if (st.engine !== 'listening') {
      cls += ' idle';
      text = st.note ? '🎙 downloading speech model…' : '🎙 starting…';
    } else if (st.lost) {
      cls += ' warn';
      text = '🎙 lost your place · R to re-anchor';
    } else if (st.vad === 'speaking') {
      cls += ' ok';
      text = '🎙 following';
    } else {
      cls += ' idle';
      text = '🎙 waiting for you';
    }
    if (deck && settings.autoSlides && (text.endsWith('following') || text.endsWith('waiting for you'))) text += ' · slides auto';
    voiceBadge.className = cls;
    voiceBadge.textContent = text;
  }

  function onVoiceStatus(st: FollowerStatus): void {
    voiceStatus = st;
    if (st.engine === 'error' && st.error) showToast(st.error, 6000);
    applySettingsToDom();
    paintVoiceBadge();
  }

  async function startVoice(): Promise<void> {
    if (voiceOn) return;
    if (wordEls.length === 0) {
      showToast('There is no script text to follow.');
      return;
    }
    if (wordEls.length !== index.words.length) {
      // Should never happen: the page and the index must list the same words.
      console.error('GazePrompter: script words and index disagree', wordEls.length, index.words.length);
      showToast('Voice following could not read this script.');
      return;
    }
    if (!follower) {
      const session = createVoiceSession(settings.voiceEngine);
      follower = new VoiceFollower({
        index,
        words: wordEls,
        engine: session.engine,
        levels: session.levels,
        getSettings: () => settings,
        onMove: onVoiceMove,
        onStatus: onVoiceStatus,
      });
      // Start where the presenter is: the current slide's part of the script, if there is one.
      const sec = deck ? sectionForSlide(o.script, page) : null;
      if (sec !== null) follower.moveToSection(sec);
    }
    const f = follower;
    voiceOn = true;
    voiceStatus = f.status;
    paintVoiceBadge();
    try {
      await f.start();
      showToast('Listening. Just start speaking.');
    } catch (e) {
      f.stop();
      voiceOn = false;
      voiceStatus = null;
      paintVoiceBadge();
      applySettingsToDom();
      showToast(e instanceof Error ? e.message : 'Could not start the microphone.', 6000);
    }
  }

  /** Release the microphone but remember the place in the script. */
  function stopVoice(): void {
    follower?.stop();
    voiceOn = false;
    voiceStatus = null;
    nextChip.hidden = true;
    window.clearTimeout(autoTimer);
    autoSlide.reset();
    paintVoiceBadge();
    applySettingsToDom();
  }

  function toggleVoice(): void {
    if (voiceOn) {
      stopVoice();
      showToast('Voice following off');
    } else {
      void startVoice();
    }
  }

  /** The word the presenter is looking at, or failing that the one on the reading line. */
  function wordNearPoint(x: number, y: number): number {
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < wordEls.length; i++) {
      const r = wordEls[i].getBoundingClientRect();
      if (r.height === 0) continue;
      const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
      const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
      const d = dy * 4 + dx; // being on the right line matters most
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  }

  function reanchor(): void {
    if (!follower || !voiceOn) {
      showToast('Voice following is off (V)');
      return;
    }
    const inPanel =
      gaze && gaze.x >= panelRect.x && gaze.x <= panelRect.x + panelRect.w && gaze.y >= panelRect.y && gaze.y <= panelRect.y + panelRect.h;
    const x = inPanel && gaze ? gaze.x : panelRect.x + panelRect.w / 2;
    const y = inPanel && gaze ? gaze.y : panelRect.y + panelRect.h * settings.readingLine;
    const id = wordNearPoint(x, y);
    if (id >= 0) {
      follower.moveToWord(id);
      showToast(inPanel ? 'Anchored where you are looking' : 'Anchored at the reading line');
    }
  }

  function onContentClick(e: MouseEvent): void {
    const el = (e.target as HTMLElement | null)?.closest?.('.w');
    // You look at what you click: a free correction for the eye estimate.
    if (el && gaze && faceOk && !headMode) {
      drift.observe([gaze.x / window.innerWidth, gaze.y / window.innerHeight], [e.clientX / window.innerWidth, e.clientY / window.innerHeight], DRIFT.clickWeight);
    }
    if (!el || !follower || !voiceOn) return;
    const id = wordEls.indexOf(el as HTMLElement);
    if (id >= 0) follower.moveToWord(id);
  }

  /* ---------- Input ---------- */
  function sectionOffsets(): number[] {
    return rendered.sections.map((s) => s.offsetTop);
  }

  function jumpSection(dir: 1 | -1): void {
    const offs = sectionOffsets();
    if (!offs.length) return;
    const here = scrollTarget + 4;
    let target: number | undefined;
    if (dir === 1) target = offs.find((o) => o > here + 8);
    else target = [...offs].reverse().find((o) => o < here - 8) ?? 0;
    if (target === undefined) return;
    scrollTarget = target;
    clampScroll();
    // Keep the voice in step with where the script was moved to.
    const sec = offs.indexOf(target);
    if (follower && sec >= 0) {
      follower.moveToSection(sec);
      lastVoiceSection = sec;
      lastVoiceToken = -1;
      updateNextChip();
    }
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
    if (deck && ['ArrowRight', 'ArrowLeft', 'PageDown', 'PageUp', 'Home', 'End', 'b', 'B', '.'].includes(e.key)) {
      e.preventDefault();
      if (!e.repeat) slideKey(e.key);
      return;
    }
    switch (e.key) {
      case 'v':
      case 'V':
        toggleVoice();
        break;
      case 'a':
      case 'A':
        toggleAutoSlides();
        break;
      case 'r':
      case 'R':
        reanchor();
        break;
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
      case 'g':
      case 'G':
        startRecenter();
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
      case '[':
        changeShiftSpeed(-50);
        break;
      case ']':
        changeShiftSpeed(50);
        break;
      default:
        break;
    }
  }

  /** Make the panel quicker (`[`) or slower (`]`) to follow your eyes. */
  function changeShiftSpeed(deltaMs: number): void {
    const { min, max } = SETTING_LIMITS.dwellMs;
    const next = clamp(settings.dwellMs + deltaMs, min, max);
    if (next === settings.dwellMs) {
      showToast(`Look-away time is already at its ${deltaMs < 0 ? 'fastest' : 'slowest'}: ${(next / 1000).toFixed(2)}s`);
      return;
    }
    settings.dwellMs = next;
    applySettingsToDom();
    o.onSettingsChange({ ...settings });
    showToast(`Panel moves after ${(next / 1000).toFixed(2)}s of looking away`);
  }

  function onWheel(e: WheelEvent): void {
    e.preventDefault();
    scrollBy(e.deltaY);
  }

  function onResize(): void {
    drift.setAspect(window.innerWidth / window.innerHeight);
    layout(false);
  }

  function onFullscreenChange(): void {
    if (!document.fullscreenElement && !stopped) o.onExit('fullscreen-exit');
  }

  /* ---------- Start ---------- */
  applySettingsToDom();
  updateBadge();
  layout(false);
  root.appendChild(recenterDot);
  if (settings.pointer === 'head' && !model.head) {
    showToast('Head pointing needs a new calibration (press C). Using your eyes for now.', 5000);
  }
  // A frame to let the browser measure the content before the first clamp.
  requestAnimationFrame(() => {
    clampScroll();
  });
  rafId = requestAnimationFrame(animate);

  const off = tracker.on(onFrame);

  // Slides: show the first one, answer the audience window, and take its clicker keys.
  const offLink: (() => void)[] = [];
  let audienceTimer = 0;
  if (deck && stage) {
    stage.setPage(page, black);
    stage.setAudience(false);
    if (link) {
      publish();
      offLink.push(
        link.on((m) => {
          if (m.type === 'hello') {
            audienceUp = true;
            stage.setAudience(true);
            publish();
          } else if (m.type === 'key') slideKey(m.key);
          else if (m.type === 'bye') {
            audienceUp = false;
            stage.setAudience(false);
          }
        }),
      );
      const check = (): void => {
        void link.ping(600).then((ok) => {
          if (stopped) return;
          if (ok !== audienceUp) {
            audienceUp = ok;
            stage.setAudience(ok);
          }
        });
      };
      check();
      audienceTimer = window.setInterval(check, 2500);
    }
    const sec = sectionForSlide(o.script, page);
    if (sec !== null && rendered.sections[sec]) requestAnimationFrame(() => placeAt(rendered.sections[sec].offsetTop));
  }

  if (settings.voiceFollow) void startVoice();
  content.addEventListener('click', onContentClick);
  nextChip.addEventListener('click', () => setPage(page + 1));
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
      window.clearTimeout(autoTimer);
      window.clearInterval(watchdog);
      window.clearInterval(audienceTimer);
      for (const f of offLink) f();
      content.removeEventListener('click', onContentClick);
      follower?.stop();
      follower = null;
      stage?.destroy();
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      root.remove();
    },
  };
}
