#!/usr/bin/env python3
"""
End-to-end test for: the example slides, the adjustable panel speed, and the on-device speech model
download plus the real Web Speech engine code (v0.2.1).

Chrome's SpeechRecognition is replaced by a stub that behaves like Chrome's on-device API
(available() / install() / continuous results / sessions that end by themselves). This tests the
app's own code (auto-download, restart handling, result ids), NOT real speech recognition.

Needs a saved calibration: run slides_voice.py or smoke-style calibration once first (GP_STATE).

    python3 apps/web/e2e/speech_model.py
"""
import os
import sys
import time

from playwright.sync_api import sync_playwright

URL = os.environ.get('GP_URL', 'http://localhost:4173/?debug')
SHOTS = os.environ.get('GP_SHOTS', 'e2e-shots')
STATE = os.environ.get('GP_STATE', os.path.join(SHOTS, 'state.json'))
CHROME_PATH = os.environ.get('CHROME_PATH')
os.makedirs(SHOTS, exist_ok=True)
W, H = 1280, 720
logs, results, external = [], [], []

STUB = """
(() => {
  window.__model = sessionStorage.getItem('stub-model') || 'downloadable';
  window.__installMs = Number(sessionStorage.getItem('stub-install-ms') || 1200);
  window.__blocked = sessionStorage.getItem('stub-blocked') === '1';
  window.__installCalls = 0;
  window.__recs = [];
  class StubRec {
    constructor() {
      this.lang = ''; this.continuous = false; this.interimResults = false; this.maxAlternatives = 1;
      this.processLocally = false; this.onstart = this.onend = this.onresult = this.onerror = null;
      this.aborted = false; this.list = []; this.open = null;
      window.__recs.push(this);
    }
    start() { setTimeout(() => this.onstart && this.onstart(), 30); }
    stop() { setTimeout(() => this.onend && this.onend(), 10); }
    abort() { this.aborted = true; this.stop(); }
  }
  StubRec.available = async () => window.__model;
  StubRec.install = async () => {
    window.__installCalls++;
    if (window.__blocked) return false;
    window.__model = 'downloading';
    await new Promise((r) => setTimeout(r, window.__installMs));
    window.__model = 'available';
    return true;
  };
  window.SpeechRecognition = StubRec;
  window.webkitSpeechRecognition = StubRec;
  // Say something on the newest session, the way Chrome reports it.
  window.__say = (text, final) => {
    const rec = window.__recs[window.__recs.length - 1];
    if (rec.open === null) { rec.open = rec.list.length; rec.list.push({ isFinal: false, length: 1, 0: { transcript: text } }); }
    const r = rec.list[rec.open];
    r[0] = { transcript: text }; r.isFinal = final;
    const idx = rec.open;
    if (final) rec.open = null;
    rec.onresult && rec.onresult({ resultIndex: idx, results: rec.list });
  };
})();
"""


def check(name, ok, detail=''):
    results.append((name, ok, detail))
    print(('PASS' if ok else 'FAIL'), name, detail)


def wait_until(fn, timeout=8.0, step=0.1):
    end = time.time() + timeout
    while time.time() < end:
        try:
            v = fn()
            if v:
                return v
        except Exception:  # noqa: BLE001
            pass
        time.sleep(step)
    return False


def corner(page, sel):
    return page.eval_on_selector(
        sel, 'c => { const d = c.getContext("2d").getImageData(Math.floor(c.width*0.08), Math.floor(c.height*0.08), 1, 1).data; return [d[0], d[1], d[2]]; }')


def now_word(page):
    return page.evaluate("""() => {
      const els = [...document.querySelectorAll('.script .w')];
      const i = els.findIndex(e => e.classList.contains('now'));
      return {i, text: i < 0 ? '' : els[i].textContent, said: els.filter(e => e.classList.contains('said')).length};
    }""")


def setting(page, label):
    # The settings sit in a collapsed section, so read the text without needing it to be visible.
    return (page.text_content(f'label:has-text("{label}") output') or '').strip()


def voice_status(page):
    return page.inner_text('.voice-check .status')


def main():
    with sync_playwright() as p:
        launch = dict(headless=True, args=[
            '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--no-sandbox',
            '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
        browser = p.chromium.launch(executable_path=CHROME_PATH, **launch) if CHROME_PATH else p.chromium.launch(channel='chrome', **launch)
        have_state = os.path.exists(STATE)
        ctx = browser.new_context(viewport={'width': W, 'height': H}, permissions=['camera', 'microphone'],
                                  **({'storage_state': STATE} if have_state else {}))
        ctx.add_init_script(STUB)
        page = ctx.new_page()
        ctx.on('request', lambda r: external.append((r.method, r.url)) if ('localhost' not in r.url and '127.0.0.1' not in r.url and not r.url.startswith(('blob:', 'data:'))) else None)
        page.on('console', lambda m: logs.append((m.type, m.text)))
        page.on('pageerror', lambda e: logs.append(('pageerror', str(e))))

        page.goto(URL)
        page.evaluate("localStorage.removeItem('gazeprompter.settings.v1')")
        page.reload()

        # ---- adjustable panel speed ----
        check('default look-away time is 0.20 s', setting(page, 'Look-away time') == '0.20s', setting(page, 'Look-away time'))
        check('pause-after-move is adjustable (default 0.60 s)', setting(page, 'Pause after the panel moves') == '0.60s')
        rng = page.get_attribute('label:has-text("Look-away time") input', 'min')
        check('look-away time can go down to 0.10 s', rng == '100', str(rng))
        page.evaluate("localStorage.setItem('gazeprompter.settings.v1', JSON.stringify({dwellMs: 600, fontSize: 40}))")
        page.reload()
        check('an old saved 0.60 s default moves to 0.20 s, other settings kept',
              setting(page, 'Look-away time') == '0.20s' and setting(page, 'Text size') == '40px',
              setting(page, 'Look-away time'))
        page.evaluate("localStorage.setItem('gazeprompter.settings.v1', JSON.stringify({dwellMs: 350}))")
        page.reload()
        check('a deliberately chosen value is kept', setting(page, 'Look-away time') == '0.35s')
        page.evaluate("localStorage.removeItem('gazeprompter.settings.v1')")
        page.reload()

        # ---- example slides ----
        page.click('button:has-text("Use example slides")')
        ok = wait_until(lambda: '4 slides' in page.inner_text('.slides-box'), 15)
        check('example slides load (4 slides)', bool(ok), page.inner_text('.slides-box').replace('\n', ' | '))
        thumb = wait_until(lambda: page.is_visible('.pdf-thumb') and corner(page, '.pdf-thumb'), 10)
        check('example slide 1 is drawn', bool(thumb) and all(abs(a - b) < 14 for a, b in zip(thumb, (15, 20, 32))), str(thumb))
        check('example slides match the sample script', 'Every slide has a matching part' in page.inner_text('.slides-box'), page.inner_text('.slides-box').replace('\n', ' | '))
        check('example slides can be opened in the audience window button', page.is_enabled('button:has-text("Open audience window")'))
        page.screenshot(path=f'{SHOTS}/20-example-slides.png', full_page=True)

        # ---- automatic speech model download ----
        check('model starts not downloaded', page.evaluate('window.__model') == 'downloadable')
        page.check('label:has-text("Follow my voice while presenting") input')
        check('ticking "Follow my voice" starts the model download',
              bool(wait_until(lambda: 'Downloading the English speech model' in voice_status(page), 4)), voice_status(page))
        check('Test my voice is held back while downloading', page.is_disabled('button:has-text("Test my voice")'))
        ready = wait_until(lambda: 'ready' in voice_status(page), 10)
        check('status says on-device speech is ready afterwards', bool(ready), voice_status(page))
        check('install was requested exactly once', page.evaluate('window.__installCalls') == 1, str(page.evaluate('window.__installCalls')))
        check('Test my voice enabled again', page.is_enabled('button:has-text("Test my voice")'))
        page.screenshot(path=f'{SHOTS}/21-model-ready.png', full_page=True)

        # ---- Test my voice uses the real engine ----
        page.click('button:has-text("Test my voice")')
        ok = wait_until(lambda: page.evaluate('window.__recs.length') >= 1 and page.is_visible('.voice-test'), 8)
        check('Test my voice starts recognition', bool(ok))
        cfg = page.evaluate('({l: window.__recs[0].lang, p: window.__recs[0].processLocally, c: window.__recs[0].continuous, i: window.__recs[0].interimResults})')
        check('recognition is on-device, English, continuous, with partial results', cfg == {'l': 'en-US', 'p': True, 'c': True, 'i': True}, str(cfg))
        page.evaluate("window.__say('hello there everyone', false)")
        check('what the browser hears is shown', 'hello there everyone' in page.inner_text('.heard'), page.inner_text('.heard'))
        page.click('button:has-text("Stop test")')
        check('stopping the test aborts recognition', bool(wait_until(lambda: page.evaluate('window.__recs[0].aborted'), 3)))

        # ---- page load with voice on: model is fetched without a click ----
        page.evaluate("sessionStorage.setItem('stub-model', 'downloadable')")
        page.reload()
        ok = wait_until(lambda: 'ready' in voice_status(page), 12)
        check('with voice on, a missing model is downloaded on page load', bool(ok), voice_status(page))

        # ---- the browser refuses an automatic install: fall back to a button ----
        page.evaluate("sessionStorage.setItem('stub-model', 'downloadable'); sessionStorage.setItem('stub-blocked', '1')")
        page.reload()
        ok = wait_until(lambda: page.is_visible('button:has-text("Download the English speech model")'), 8)
        check('a blocked automatic download leaves a button to press', bool(ok), voice_status(page))
        check('and explains why', 'not been downloaded' in voice_status(page), voice_status(page))
        page.evaluate("sessionStorage.removeItem('stub-blocked'); sessionStorage.setItem('stub-model', 'available')")
        page.reload()

        # ---- presenting with the real engine glue ----
        if not have_state:
            check('presenting section needs a saved calibration (run slides_voice.py first)', False)
        else:
            page.click('button:has-text("Enable camera")')
            page.wait_for_function("[...document.querySelectorAll('button')].some(b => b.textContent.includes('Camera on'))", timeout=120000)
            check('calibration restored', 'Saved calibration' in page.inner_text('.setup'))
            # The model "disappears" (for example a cleared browser profile) and is fetched while presenting.
            page.evaluate("window.__model = 'downloadable'; window.__installMs = 2500; window.__installCalls = 0;")
            page.click('button:has-text("Start presenting")')
            page.wait_for_selector('.present', timeout=10000)
            badge = wait_until(lambda: page.is_visible('.voice-badge') and 'downloading' in page.inner_text('.voice-badge') and page.inner_text('.voice-badge'), 5)
            check('presenter sees that the speech model is downloading', 'downloading' in (badge or ''), str(badge))
            ok = wait_until(lambda: page.evaluate('window.__recs.length') >= 1 and 'downloading' not in page.inner_text('.voice-badge'), 12)
            check('voice starts by itself once the model is ready', bool(ok), page.inner_text('.voice-badge'))
            check('the model was installed once', page.evaluate('window.__installCalls') == 1)
            time.sleep(0.3)

            page.evaluate("window.__say('good morning everyone and thank you for making the time', true)")
            n = now_word(page)
            check('speech from the real engine path moves the script', n['text'].startswith('time') and n['said'] >= 9, str(n))

            # Chrome ends a continuous session now and then; the app must start another and keep following.
            before = page.evaluate('window.__recs.length')
            page.evaluate('window.__recs[window.__recs.length - 1].onend()')
            ok = wait_until(lambda: page.evaluate('window.__recs.length') == before + 1, 3)
            check('a session that ends by itself is restarted', bool(ok))
            time.sleep(0.4)
            page.evaluate("window.__say('today i will walk you through three things', true)")
            n2 = now_word(page)
            check('and the script keeps following in the new session', n2['i'] > n['i'] + 6 and n2['text'].startswith('things'), f"{n['i']} -> {n2['i']} {n2['text']}")

            page.keyboard.press('v')
            check('V releases the recogniser', bool(wait_until(lambda: page.evaluate('window.__recs[window.__recs.length - 1].aborted'), 3)))
            page.keyboard.press('v')
            check('V starts a new one', bool(wait_until(lambda: not page.evaluate('window.__recs[window.__recs.length - 1].aborted'), 4)))

            # ---- panel speed hotkeys ----
            page.keyboard.press(']')
            check('] makes the panel slower (0.25 s)', '0.25s' in page.inner_text('.toast'), page.inner_text('.toast'))
            for _ in range(3):
                page.keyboard.press('[')
                time.sleep(0.05)
            check('[ makes it quicker (0.10 s)', '0.10s' in page.inner_text('.toast'), page.inner_text('.toast'))
            page.keyboard.press('[')
            check('and stops at the fastest setting', 'fastest' in page.inner_text('.toast'), page.inner_text('.toast'))
            page.keyboard.press('Escape')
            page.wait_for_selector('.setup:not([hidden])', timeout=5000)
            check('the new speed is kept in settings', setting(page, 'Look-away time') == '0.10s', setting(page, 'Look-away time'))
        browser.close()

    errors = [(t, m) for t, m in logs if t in ('error', 'pageerror') and 'XNNPACK' not in m and 'Content Security Policy' not in m]
    check('no third-party network requests', not external, str(external[:3]))
    check('no unexpected console errors', not errors, str(errors[:3]))
    failed = [r for r in results if not r[1]]
    print(f'\n{len(results) - len(failed)}/{len(results)} checks passed')
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
