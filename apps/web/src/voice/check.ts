/**
 * "Test my voice": shows whether on-device speech is ready, a live microphone meter,
 * and what the recogniser hears, so you can check it before presenting.
 */
import { Vad, type PrompterSettings } from '@gazeprompter/core';
import { h } from '../dom';
import { describeMicError } from './mic';
import { createVoiceSession, type VoiceSession } from './session';
import { installOnDevice, onDeviceAvailability, speechSupported, type Availability } from './webSpeech';

export interface VoiceCheck {
  el: HTMLElement;
  /** Re-check availability (call when the engine setting changes). */
  refresh(): void;
  /** Stop any running test (call before presenting). */
  stop(): void;
}

export function createVoiceCheck(getSettings: () => PrompterSettings): VoiceCheck {
  const status = h('p', { class: 'status', 'aria-live': 'polite' });
  const installBtn = h('button', { class: 'btn small', type: 'button', hidden: true }, 'Download the English speech model');
  const testBtn = h('button', { class: 'btn small', type: 'button' }, 'Test my voice');
  const bar = h('div', { class: 'meter-bar' });
  const meter = h('div', { class: 'meter' }, bar);
  const state = h('span', { class: 'chip idle' }, 'Not listening');
  const heard = h('p', { class: 'heard' });
  const testBox = h('div', { class: 'voice-test', hidden: true }, h('div', { class: 'row' }, meter, state), heard);
  const el = h('div', { class: 'voice-check' }, h('div', { class: 'row' }, testBtn, installBtn), status, testBox);

  let session: VoiceSession | null = null;
  let offs: (() => void)[] = [];
  let availability: Availability = 'unsupported';

  async function refresh(): Promise<void> {
    const mode = getSettings().voiceEngine;
    installBtn.hidden = true;
    if (!speechSupported()) {
      availability = 'unsupported';
      status.textContent = 'This browser cannot recognise speech. Use Chrome or Edge on a laptop or desktop.';
      testBtn.disabled = true;
      return;
    }
    testBtn.disabled = false;
    if (mode === 'cloud') {
      status.textContent =
        'Cloud mode: your audio is sent to your browser maker’s speech service. Use on-device mode to keep it on this computer.';
      return;
    }
    status.textContent = 'Checking on-device speech…';
    availability = await onDeviceAvailability();
    switch (availability) {
      case 'available':
        status.textContent = 'On-device speech is ready. Your voice stays on this computer.';
        break;
      case 'downloadable':
        status.textContent = 'On-device speech needs a one-time download of the English model.';
        installBtn.hidden = false;
        break;
      case 'downloading':
        status.textContent = 'The English speech model is downloading. Try again in a minute.';
        break;
      case 'unavailable':
        status.textContent =
          'On-device speech is not available in this browser (it needs Chrome or Edge 139 or newer). You can switch to cloud mode in Settings, which sends audio to your browser maker.';
        testBtn.disabled = true;
        break;
      default:
        break;
    }
  }

  installBtn.addEventListener('click', async () => {
    installBtn.disabled = true;
    status.textContent = 'Downloading the English speech model… this can take a minute.';
    const ok = await installOnDevice();
    installBtn.disabled = false;
    if (!ok) status.textContent = 'The download did not finish. Check your connection and try again.';
    else await refresh();
  });

  function stop(): void {
    for (const off of offs) off();
    offs = [];
    session?.engine.stop();
    session?.levels.stop();
    session = null;
    testBox.hidden = true;
    testBtn.textContent = 'Test my voice';
    bar.style.width = '0%';
  }

  testBtn.addEventListener('click', async () => {
    if (session) {
      stop();
      return;
    }
    const s = getSettings();
    session = createVoiceSession(s.voiceEngine);
    const s2 = session;
    const vad = new Vad({ stopDelayMs: s.stopDelayMs });
    testBox.hidden = false;
    testBtn.textContent = 'Stop test';
    heard.textContent = 'Say a sentence…';
    state.className = 'chip idle';
    state.textContent = 'Starting…';

    offs.push(
      s2.levels.on((t, db) => {
        const st = vad.update(t, db);
        bar.style.width = `${Math.max(0, Math.min(100, ((db + 70) / 55) * 100))}%`;
        state.className = `chip ${st === 'speaking' ? 'ok' : st === 'pausing' ? 'warn' : 'idle'}`;
        state.textContent = st === 'speaking' ? 'Hearing you' : st === 'pausing' ? 'Paused' : 'Quiet';
      }),
      s2.engine.onHypothesis((hyp) => {
        heard.textContent = hyp.words.join(' ') || '…';
      }),
      s2.engine.onState((es) => {
        if (es.kind === 'error') {
          status.textContent = es.message;
          stop();
        }
      }),
    );

    try {
      await s2.levels.start();
      await s2.engine.start();
    } catch (e) {
      status.textContent = describeMicError(e);
      stop();
    }
  });

  void refresh();
  return { el, refresh: () => void refresh(), stop };
}
