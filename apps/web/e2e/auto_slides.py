#!/usr/bin/env python3
"""
End-to-end test for "Also change the slides as I speak" (v0.2.2).

Uses the bundled example slides and sample script, a fake camera with simulated eyes, and the
hand-driven speech fake (`?debug&fakevoice`), so it says exactly what a recogniser would report.
It does NOT test real speech or a real second monitor. Needs a saved calibration (GP_STATE; run
slides_voice.py or smoke.py once first).

    pnpm build && pnpm --filter @gazeprompter/web preview --port 4173 &
    python3 apps/web/e2e/auto_slides.py
"""
import os
import re
import sys
import time

from playwright.sync_api import sync_playwright

URL = os.environ.get('GP_URL', 'http://localhost:4173/?debug&fakevoice')
SHOTS = os.environ.get('GP_SHOTS', 'e2e-shots')
STATE = os.environ.get('GP_STATE', os.path.join(SHOTS, 'state.json'))
CHROME_PATH = os.environ.get('CHROME_PATH')
os.makedirs(SHOTS, exist_ok=True)
W, H = 1280, 720
logs, results, external = [], [], []

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from gp_sim import SIM as SYNTH, run_calibration  # noqa: E402
LEVELS = """
window.__lv = {db: -75};
setInterval(() => window.__gp.fake.level(window.__lv.db), 20);
"""

S1 = 'good morning everyone and thank you for making the time today i will walk you through three things what we set out to do what actually happened and what comes next'.split()
S2 = 'last quarter we kept running into the same issue on the line orders were arriving on time but materials were not'.split()
S2_LATE = 'that meant idle crews waiting on parts rush shipments that cost us three times the normal rate'.split()
S3 = 'after two weeks of tracking the answer surprised us it was not the supplier it was not transport'.split()
S4 = 'here is the plan first we make the handoff visible so nobody has to guess'.split()
S4_LATE = 'second we review it every friday for the next month'.split()


def check(name, ok, detail=''):
    results.append((name, ok, detail))
    print(('PASS' if ok else 'FAIL'), name, detail)


def wait_until(fn, timeout=6.0, step=0.1):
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


def say(page, words, final=True):
    page.evaluate('([w, f]) => window.__gp.fake.say(w, f)', [words, final])


def say_progressive(page, words, step=3):
    for k in range(step, len(words), step):
        say(page, words[:k], False)
        time.sleep(0.04)
    say(page, words, True)


def slide(page):
    return page.inner_text('.stage-counter')


def now_word(page):
    return page.evaluate("""() => { const els = [...document.querySelectorAll('.script .w')];
      const i = els.findIndex(e => e.classList.contains('now')); return i < 0 ? '' : els[i].textContent; }""")


def main():
    with sync_playwright() as p:
        launch = dict(headless=True, args=[
            '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--no-sandbox',
            '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
        browser = p.chromium.launch(executable_path=CHROME_PATH, **launch) if CHROME_PATH else p.chromium.launch(channel='chrome', **launch)
        if not os.path.exists(STATE):
            print('FAIL needs a saved calibration: run slides_voice.py first')
            return 1
        ctx = browser.new_context(viewport={'width': W, 'height': H}, permissions=['camera'], storage_state=STATE)
        page = ctx.new_page()
        ctx.on('request', lambda r: external.append(r.url) if ('localhost' not in r.url and '127.0.0.1' not in r.url and not r.url.startswith(('blob:', 'data:'))) else None)
        page.on('console', lambda m: logs.append((m.type, m.text)))
        page.on('pageerror', lambda e: logs.append(('pageerror', str(e))))

        page.goto(URL)
        page.evaluate("localStorage.removeItem('gazeprompter.settings.v1')")
        page.reload()
        auto = 'label:has-text("change the slides as I speak") input'
        hint = '.card:has(.voice-check) p.status:not(.voice-check .status)'

        # ---- the toggle and its hint ----
        check('toggle exists and is off by default', page.is_visible(auto) and not page.is_checked(auto))
        page.check(auto)
        txt = page.inner_text('.card:has(.voice-check)')
        check('without slides the hint asks for slides', 'Load your slides' in txt, txt[-120:].replace('\n', ' '))
        page.click('button:has-text("Use example slides")')
        wait_until(lambda: '4 slides' in page.inner_text('.slides-box'), 15)
        txt = page.inner_text('.card:has(.voice-check)')
        check('with slides and headings the hint says it is ready', '4 of 4 slides' in txt, txt[-160:].replace('\n', ' '))
        page.fill('textarea', 'No headings here at all. Just words to say.')
        txt = page.inner_text('.card:has(.voice-check)')
        check('a script without slide headings gets a hint', 'Slide 1' in txt and 'headings' in txt, txt[-160:].replace('\n', ' '))
        page.click('button:has-text("Use sample script")')
        page.reload()
        check('the choice is remembered after a reload', page.is_checked(auto))
        page.click('button:has-text("Use sample script")')
        page.click('button:has-text("Use example slides")')
        wait_until(lambda: '4 slides' in page.inner_text('.slides-box'), 15)
        page.screenshot(path=f'{SHOTS}/30-auto-slides-setup.png', full_page=True)

        # ---- camera and presenting ----
        page.click('button:has-text("Enable camera")')
        page.wait_for_function("[...document.querySelectorAll('button')].some(b => b.textContent.includes('Camera on'))", timeout=120000)
        page.evaluate(SYNTH)
        page.evaluate('window.__vg.on = true')
        check('calibration restored', 'Saved calibration' in page.inner_text('.setup'))
        page.check('label:has-text("Follow my voice while presenting") input')
        page.evaluate('window.__vg.x = 0.5; window.__vg.y = 0.1')
        page.click('button:has-text("Start presenting")')
        page.wait_for_selector('.present.has-slides', timeout=10000)
        page.evaluate(LEVELS)
        page.evaluate('window.__lv.db = -30')  # "speaking" level for the whole test
        time.sleep(0.8)
        check('starts on slide 1', slide(page) == 'Slide 1 of 4', slide(page))
        badge = page.inner_text('.voice-badge') if page.is_visible('.voice-badge') else ''
        check('badge says slides are automatic', 'slides auto' in badge, badge)

        # ---- reading slide 1 does not change anything ----
        say_progressive(page, S1)
        time.sleep(0.7)
        check('speaking slide 1\'s part keeps slide 1', slide(page) == 'Slide 1 of 4', slide(page))
        check('the Next slide chip is hidden while slides are automatic', not page.is_visible('.next-chip'))

        # ---- the next part starts: one word is not enough, two are ----
        say(page, S2[:1], False)
        time.sleep(0.15)
        check('one word of the next part does not change the slide on its own', slide(page) == 'Slide 1 of 4', slide(page))
        t0 = time.time()
        say(page, S2[:3], False)
        ok = wait_until(lambda: slide(page) == 'Slide 2 of 4', 3)
        check('the slide changes as the next part is spoken', bool(ok), f'{slide(page)} after {int((time.time() - t0) * 1000)} ms')
        say_progressive(page, S2)
        time.sleep(0.4)
        check('the script keeps following the voice after the change', now_word(page).startswith('not'), now_word(page))
        check('and the slide stays put', slide(page) == 'Slide 2 of 4', slide(page))

        say(page, S2_LATE, True)
        time.sleep(0.3)
        say_progressive(page, S3)
        ok = wait_until(lambda: slide(page) == 'Slide 3 of 4', 3)
        check('the next part after that changes the slide too', bool(ok), slide(page))

        # ---- skipping ahead ----
        time.sleep(0.5)
        say_progressive(page, S4)
        ok = wait_until(lambda: slide(page) == 'Slide 4 of 4', 3)
        check('skipping ahead in the speech skips the slides too', bool(ok), slide(page))

        # ---- a slide key wins for a few seconds ----
        page.keyboard.press('ArrowLeft')
        check('← goes back a slide', bool(wait_until(lambda: slide(page) == 'Slide 3 of 4')), slide(page))
        time.sleep(0.4)
        say_progressive(page, S4)
        time.sleep(1.0)
        check('speech right after a slide key does not undo it', slide(page) == 'Slide 3 of 4', slide(page))
        time.sleep(2.6)
        say_progressive(page, S4 + S4_LATE)
        ok = wait_until(lambda: slide(page) == 'Slide 4 of 4', 3)
        check('after a few seconds the slide follows the voice again', bool(ok), slide(page))

        # ---- A switches it off and on ----
        page.keyboard.press('a')
        check('A turns it off', 'only with the keys' in page.inner_text('.toast'), page.inner_text('.toast'))
        badge = page.inner_text('.voice-badge')
        check('the badge no longer says slides auto', 'slides auto' not in badge, badge)
        say_progressive(page, S2_LATE + S2[:6])
        time.sleep(1.2)
        check('with it off, speech does not change slides', slide(page) == 'Slide 4 of 4', slide(page))
        page.keyboard.press('a')
        check('A turns it on again', 'as you speak' in page.inner_text('.toast'), page.inner_text('.toast'))

        # ---- going back needs more ----
        time.sleep(3.2)
        say(page, S2_LATE[:2], False)
        time.sleep(1.4)
        check('two words from an earlier part do not send the slides back', slide(page) == 'Slide 4 of 4', slide(page))
        say_progressive(page, S2_LATE)
        ok = wait_until(lambda: slide(page) == 'Slide 2 of 4', 3)
        check('actually going back to an earlier part does', bool(ok), slide(page))
        page.screenshot(path=f'{SHOTS}/31-auto-slides-presenting.png')

        # ---- v0.3: the word you are saying corrects a drifting gaze estimate ----
        page.keyboard.press('a')  # keep the slides still for this part
        page.evaluate("""() => {
          window.__vg.dx = 0.08;
          window.__follow = setInterval(() => {
            const w = document.querySelector('.script .w.now');
            if (!w) return;
            const r = w.getBoundingClientRect();
            window.__vg.x = (r.x + r.width / 2) / innerWidth;
            window.__vg.y = (r.y + r.height / 2) / innerHeight;
          }, 30);
        }""")
        # A pause, then speech: the level meter needs to hear the voice rise above the room.
        page.evaluate('window.__lv.db = -75')
        time.sleep(1.0)
        page.evaluate('window.__lv.db = -30')
        before = page.inner_text('.hud')
        # Speak at a natural pace (about 4 words a second) so the eyes settle on each word.
        for words in (S3, S4):
            for k in range(1, len(words) + 1):
                say(page, words[:k], k == len(words))
                time.sleep(0.25)
        hud = page.inner_text('.hud')
        m = re.search(r'drift fix (-?\d+)%', hud)
        m0 = re.search(r'drift fix (-?\d+)%', before)
        x0 = int(m0.group(1)) if m0 else 0
        check('reading aloud corrects a drifting gaze estimate', m is not None and int(m.group(1)) <= x0 - 3, f'{before} -> {hud}')
        page.evaluate('clearInterval(window.__follow); window.__vg.dx = 0')
        page.keyboard.press('a')

        # ---- voice off: nothing changes ----
        page.keyboard.press('v')
        time.sleep(0.4)
        say_progressive(page, S3)
        time.sleep(1.0)
        check('with voice off the slides only change with the keys', slide(page) == 'Slide 2 of 4', slide(page))
        page.keyboard.press('v')
        time.sleep(0.5)
        page.keyboard.press('a')  # off, so the saved setting is checked below
        page.keyboard.press('Escape')
        page.wait_for_selector('.setup:not([hidden])', timeout=5000)
        check('the setup screen shows the setting changed with the A key', not page.is_checked(auto))
        browser.close()

    errors = [(t, m) for t, m in logs if t in ('error', 'pageerror') and 'XNNPACK' not in m and 'Content Security Policy' not in m]
    check('no third-party network requests', not external, str(external[:3]))
    check('no unexpected console errors', not errors, str(errors[:3]))
    failed = [r for r in results if not r[1]]
    print(f'\n{len(results) - len(failed)}/{len(results)} checks passed')
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
