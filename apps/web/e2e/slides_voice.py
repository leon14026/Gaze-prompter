#!/usr/bin/env python3
"""
End-to-end test for PDF slides, the audience window and voice following (v0.2).

Like smoke.py it drives a real headless Chrome with a fake camera and simulated eyes. The
speech recogniser and microphone are replaced by hand-driven fakes (`?debug&fakevoice`), so the
tests say exactly what a recogniser would report. It does NOT test real speech recognition,
real microphone levels, or a real second monitor.

Usage
    pip install playwright reportlab
    pnpm build && pnpm --filter @gazeprompter/web preview --port 4173 &
    python3 apps/web/e2e/slides_voice.py

Environment
    GP_URL       page to test            (default http://localhost:4173/?debug&fakevoice)
    CHROME_PATH  Chrome/Chromium binary  (default: Playwright's "chrome" channel)
    GP_SHOTS     screenshot directory    (default ./e2e-shots)
    GP_STATE     file used to keep the saved calibration between runs (default ./e2e-shots/state.json)
"""
import os
import re
import sys
import tempfile
import time

from playwright.sync_api import sync_playwright
from reportlab.pdfgen import canvas as rl

URL = os.environ.get('GP_URL', 'http://localhost:4173/?debug&fakevoice')
SHOTS = os.environ.get('GP_SHOTS', 'e2e-shots')
STATE = os.environ.get('GP_STATE', os.path.join(SHOTS, 'state.json'))
CHROME_PATH = os.environ.get('CHROME_PATH')
os.makedirs(SHOTS, exist_ok=True)

W, H = 1280, 720
COLOURS = [(200, 30, 30), (30, 160, 60), (30, 70, 200), (220, 180, 20), (150, 40, 170), (20, 160, 170)]
logs, results, external = [], [], []
stage = ['init']

SYNTH = """
window.__vg = {x: 0.5, y: 0.5, on: false};
const n = (s) => (Math.random() - 0.5) * s;
window.__synth = (tx, ty) => { const dx = tx - 0.5, dy = ty - 0.5;
  return [0.3*dx + 0.02*dy + 0.08*dx*dx + n(0.004), 0.2*dy - 0.01*dx + n(0.004), 0.5 + 0.35*dy + n(0.02),
          0.5*dx + n(0.03), -0.4*dy + n(0.03), 0.05*dx + n(0.01), 0.04*dy + n(0.01), 0.5 + n(0.003), 0.45 + n(0.003)]; };
setInterval(() => { if (!window.__vg.on) return;
  window.__gp.tracker.inject({t: performance.now(), status: 'ok', features: window.__synth(window.__vg.x, window.__vg.y),
                              interOcular: 0.2, marks: null}); }, 33);
"""

# Microphone level, driven by hand: window.__lv.db is pushed every 20 ms.
LEVELS = """
window.__lv = {db: -75};
setInterval(() => window.__gp.fake.level(window.__lv.db), 20);
"""

S2 = ('last quarter we kept running into the same issue on the line orders were arriving on time '
      'but materials were not that meant idle crews waiting on parts rush shipments that cost us three times the normal rate').split()
S3 = ('after two weeks of tracking the answer surprised us it was not the supplier it was not transport '
      'it was a handoff between two teams that each assumed the other one had it covered '
      'once we named the gap the fix took one afternoon').split()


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


def make_pdf(path, pages=6, password=None):
    c = rl.Canvas(path, pagesize=(960, 540), encrypt=password) if password else rl.Canvas(path, pagesize=(960, 540))
    for i in range(pages):
        r, g, b = COLOURS[i % len(COLOURS)]
        c.setFillColorRGB(r / 255, g / 255, b / 255)
        c.rect(0, 0, 960, 540, fill=1, stroke=0)
        c.setFillColorRGB(1, 1, 1)
        c.setFont('Helvetica-Bold', 160)
        c.drawCentredString(480, 220, str(i + 1))
        c.showPage()
    c.save()


def corner_colour(page_obj, sel):
    return page_obj.eval_on_selector(
        sel,
        'c => { const d = c.getContext("2d").getImageData(Math.floor(c.width*0.08), Math.floor(c.height*0.08), 1, 1).data; return [d[0], d[1], d[2]]; }')


def near(a, b, tol=30):
    return all(abs(x - y) <= tol for x, y in zip(a, b))


def now_info(page):
    return page.evaluate("""() => {
      const els = [...document.querySelectorAll('.script .w')];
      const i = els.findIndex(e => e.classList.contains('now'));
      if (i < 0) return {i: -1};
      const el = els[i];
      const vp = document.querySelector('.panel-viewport').getBoundingClientRect();
      const sec = el.closest('.script-section');
      const head = sec && sec.querySelector('.script-heading');
      return {i, text: el.textContent, top: el.getBoundingClientRect().top - vp.top, vpH: vp.height,
              said: els.filter(e => e.classList.contains('said')).length, heading: head ? head.textContent : ''};
    }""")


def content_y(page):
    t = page.eval_on_selector('.panel-content', 'e => e.style.transform')
    m = re.search(r'translateY\(\s*(-?[\d.]+)', t or '')
    return float(m.group(1)) if m else 0.0


def say_progressive(page, words, step=4):
    for k in range(step, len(words), step):
        page.evaluate('([w]) => window.__gp.fake.say(w, false)', [words[:k]])
        time.sleep(0.04)
    page.evaluate('([w]) => window.__gp.fake.say(w, true)', [words])


def counter(page):
    return page.inner_text('.stage-counter')


def main():
    pdf_dir = tempfile.mkdtemp(prefix='gp-pdf-')
    pdf = os.path.join(pdf_dir, 'deck.pdf')
    make_pdf(pdf)
    locked = os.path.join(pdf_dir, 'locked.pdf')
    make_pdf(locked, 2, password='secret')
    fake = os.path.join(pdf_dir, 'notes.pdf')
    with open(fake, 'w') as f:
        f.write('this is plain text, not a pdf')

    with sync_playwright() as p:
        launch = dict(headless=True, args=[
            '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--no-sandbox',
            '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
        browser = p.chromium.launch(executable_path=CHROME_PATH, **launch) if CHROME_PATH else p.chromium.launch(channel='chrome', **launch)
        have_state = os.path.exists(STATE)
        ctx = browser.new_context(viewport={'width': W, 'height': H}, permissions=['camera'],
                                  **({'storage_state': STATE} if have_state else {}))
        page = ctx.new_page()

        def on_req(r):
            if 'localhost' not in r.url and '127.0.0.1' not in r.url and not r.url.startswith(('blob:', 'data:')):
                external.append((stage[0], r.method, r.url))

        ctx.on('request', on_req)
        page.on('console', lambda m: logs.append((m.type, m.text)))
        page.on('pageerror', lambda e: logs.append(('pageerror', str(e))))

        page.goto(URL)
        check('v0.2 setup renders with slides and voice cards',
              'v0.2' in page.inner_text('h1') and 'Slides' in page.inner_text('.setup') and 'Voice' in page.inner_text('.setup'))
        check('audience button disabled before slides', page.is_disabled('button:has-text("Open audience window")'))

        # ---- loading PDFs ----
        stage[0] = 'pdf'
        page.set_input_files('input[accept*="pdf"]', fake)
        check('a text file renamed .pdf is rejected kindly',
              wait_until(lambda: page.is_visible('.notice') and 'PDF' in page.inner_text('.notice')), page.inner_text('.notice') if page.is_visible('.notice') else '')
        page.set_input_files('input[accept*="pdf"]', locked)
        check('a password-protected PDF gets a clear message',
              wait_until(lambda: page.is_visible('.notice') and 'password' in page.inner_text('.notice').lower()),
              page.inner_text('.notice') if page.is_visible('.notice') else '')
        page.set_input_files('input[accept*="pdf"]', pdf)
        ok = wait_until(lambda: '6 slides' in page.inner_text('.slides-box'), 20)
        check('6-page PDF loads', bool(ok), page.inner_text('.slides-box').replace('\n', ' | '))
        check('error notice cleared after a good PDF', not page.is_visible('.notice'))
        thumb = wait_until(lambda: page.is_visible('.pdf-thumb') and corner_colour(page, '.pdf-thumb'), 10)
        check('first-slide thumbnail is drawn (page 1 colour)', bool(thumb) and near(thumb, COLOURS[0]), str(thumb))
        sl = page.inner_text('.slides-box')
        check('script/slide match is reported', '4 of 6' in sl, sl.replace('\n', ' | '))
        check('audience button enabled', page.is_enabled('button:has-text("Open audience window")'))
        page.screenshot(path=f'{SHOTS}/10-setup-slides.png', full_page=True)

        # ---- camera + calibration (skipped when a saved state exists) ----
        stage[0] = 'camera'
        page.click('button:has-text("Enable camera")')
        page.wait_for_function("[...document.querySelectorAll('button')].some(b => b.textContent.includes('Camera on'))", timeout=120000)
        page.evaluate(SYNTH)
        page.evaluate('window.__vg.on = true')
        if 'Saved calibration' not in page.inner_text('.setup'):
            stage[0] = 'calibration'
            page.click('button:has-text("Calibrate")')
            deadline = time.time() + 240
            while time.time() < deadline:
                page.wait_for_selector('.calib-dot.waiting, .calib-card', timeout=30000)
                if page.query_selector('.calib-card'):
                    break
                x = float(page.eval_on_selector('.calib-dot', 'e => e.style.left').strip('%')) / 100
                y = float(page.eval_on_selector('.calib-dot', 'e => e.style.top').strip('%')) / 100
                page.evaluate(f'window.__vg.x = {x}; window.__vg.y = {y}')
                page.evaluate("document.querySelector('.calib-dot').click()")
                page.wait_for_function("!document.querySelector('.calib-dot.collecting')", timeout=10000)
            page.click('.calib-card .btn.primary')
            page.wait_for_selector('.setup:not([hidden])', timeout=10000)
            ctx.storage_state(path=STATE)
        check('calibrated', 'Saved calibration' in page.inner_text('.setup'))

        # ---- audience window ----
        stage[0] = 'audience'
        with ctx.expect_page() as pi:
            page.click('button:has-text("Open audience window")')
        aud = pi.value
        aud.on('console', lambda m: logs.append((m.type, 'audience: ' + m.text)))
        aud.on('pageerror', lambda e: logs.append(('pageerror', 'audience: ' + str(e))))
        c1 = wait_until(lambda: aud.query_selector('.aud-stage canvas') and corner_colour(aud, '.aud-stage canvas'), 20)
        check('audience window shows slide 1', bool(c1) and near(c1, COLOURS[0]), str(c1))
        check('presenter sees the audience window connected',
              bool(wait_until(lambda: 'connected' in page.inner_text('.setup') and 'not open' not in page.inner_text('.setup').split('Audience window:')[-1][:20], 8)),
              page.inner_text('.card:has(.slides-box) .chip'))

        # ---- present with voice on ----
        stage[0] = 'presenting'
        page.check('label:has-text("Follow my voice while presenting") input')
        page.evaluate('window.__vg.x = 0.5; window.__vg.y = 0.1')
        page.click('button:has-text("Start presenting")')
        page.wait_for_selector('.present.has-slides', timeout=10000)
        page.evaluate(LEVELS)
        time.sleep(0.8)
        check('stage shows slide 1 of 6', counter(page) == 'Slide 1 of 6', counter(page))
        check('presenter sees the audience connected on the stage',
              bool(wait_until(lambda: 'connected' in page.inner_text('.stage-audience') and 'No audience' not in page.inner_text('.stage-audience'), 6)),
              page.inner_text('.stage-audience'))
        check('current and next slide canvases drawn',
              bool(wait_until(lambda: page.evaluate("document.querySelectorAll('.stage canvas[data-page]').length") >= 2, 10)))
        cur = corner_colour(page, '.stage-main canvas')
        nxt = wait_until(lambda: corner_colour(page, '.stage-next canvas'), 8)
        check('presenter current slide is page 1 and next preview is page 2', near(cur, COLOURS[0]) and bool(nxt) and near(nxt, COLOURS[1]), f'{cur} {nxt}')
        badge = page.inner_text('.voice-badge') if page.is_visible('.voice-badge') else ''
        check('voice badge shows it is listening', 'waiting' in badge or 'following' in badge, badge)
        page.screenshot(path=f'{SHOTS}/11-present-slides.png')

        # slide navigation
        page.keyboard.press('ArrowRight')
        check('→ goes to slide 2', wait_until(lambda: counter(page) == 'Slide 2 of 6'), counter(page))
        c2 = wait_until(lambda: near(corner_colour(aud, '.aud-stage canvas'), COLOURS[1]) and True, 8)
        check('audience window follows to slide 2', bool(c2), str(corner_colour(aud, '.aud-stage canvas')))
        time.sleep(0.9)
        y_s2 = content_y(page)
        check('script jumped to the Slide 2 section', y_s2 < -30, f'y={y_s2:.0f}')

        aud.keyboard.press('ArrowRight')
        check('clicker key pressed in the audience window moves the slides',
              bool(wait_until(lambda: counter(page) == 'Slide 3 of 6')), counter(page))
        page.keyboard.press('PageUp')
        check('PageUp goes back', bool(wait_until(lambda: counter(page) == 'Slide 2 of 6')), counter(page))

        page.keyboard.press('b')
        blank = wait_until(lambda: aud.evaluate("document.querySelector('.aud-root').classList.contains('black')"), 5)
        check('B blanks the audience screen', bool(blank) and page.is_visible('.stage-black'))
        page.keyboard.press('b')
        check('B again restores it', bool(wait_until(lambda: not aud.evaluate("document.querySelector('.aud-root').classList.contains('black')"), 5)))

        page.keyboard.press('End')
        check('End goes to the last slide', bool(wait_until(lambda: counter(page) == 'Slide 6 of 6')), counter(page))
        page.keyboard.press('ArrowRight')
        time.sleep(0.3)
        check('→ on the last slide stays put', counter(page) == 'Slide 6 of 6')
        check('last slide shows "End of slides" for next', page.is_visible('.stage-end'))
        page.keyboard.press('Home')
        page.keyboard.press('ArrowRight')
        check('Home then → is slide 2', bool(wait_until(lambda: counter(page) == 'Slide 2 of 6')), counter(page))
        time.sleep(0.9)

        # ---- voice following ----
        stage[0] = 'voice'
        page.evaluate('window.__lv.db = -75')
        time.sleep(1.8)  # let the voice detector learn the room noise
        page.evaluate('window.__lv.db = -28')
        time.sleep(0.3)

        # gaze scrolling yields to the voice
        r = page.eval_on_selector('.panel', 'e => { const b = e.getBoundingClientRect(); return [b.x, b.y, b.width, b.height]; }')
        page.evaluate(f'window.__vg.x = {(r[0] + r[2] / 2) / W}; window.__vg.y = {(r[1] + r[3] * 0.9) / H}')
        y0 = content_y(page)
        time.sleep(1.6)
        check('gaze auto-scroll yields while voice is following', abs(content_y(page) - y0) < 2, f'{y0:.0f} -> {content_y(page):.0f}')
        check('status line says scrolling by voice', 'by voice' in page.inner_text('.hud'), page.inner_text('.hud'))
        page.evaluate('window.__vg.on = false')

        say_progressive(page, S2[:12])
        time.sleep(1.0)
        n = now_info(page)
        check('speaking the first sentence highlights "line."', n['i'] >= 0 and n['text'].startswith('line'), str(n))
        check('words before it are marked as said', n['said'] >= 10, f"said={n.get('said')}")
        expect_top = n['vpH'] * 0.33
        check('current word sits on the reading line', abs(n['top'] - expect_top) < 90, f"top={n['top']:.0f} expected~{expect_top:.0f}")
        page.screenshot(path=f'{SHOTS}/12-voice-following.png')

        # mishearing: homophones, a plural, a near-miss
        page.evaluate("window.__gp.fake.say(['orders','where','arriving','on','time','butt','materials','were','nought'], true)")
        time.sleep(0.5)
        n4 = now_info(page)
        check('tolerates misheard words and still advances', n4['i'] > n['i'] + 6 and n4['text'].startswith('not'), f"{n['i']} -> {n4['i']} {n4.get('text')}")

        say_progressive(page, S2[:30], 5)
        time.sleep(0.9)
        n2 = now_info(page)
        y1 = content_y(page)
        check('keeps following as more is said', n2['i'] > n['i'] + 10 and y1 < y_s2 + 5, f"{n['i']} -> {n2['i']}, y={y1:.0f}")

        time.sleep(2.0)
        n3, y2 = now_info(page), content_y(page)
        check('stops where the speaker stops (no drift in 2 s of silence)', n3['i'] == n2['i'] and abs(y2 - y1) < 2, f"{n2['i']}->{n3['i']} y {y1:.0f}->{y2:.0f}")

        # quiet room: stray interim guesses are ignored, a spoken sentence is not
        page.evaluate('window.__lv.db = -75')
        time.sleep(2.4)
        before = now_info(page)
        page.evaluate("window.__gp.fake.say(['rush','shipments','that','cost','us','three','times'], false)")
        time.sleep(0.4)
        quiet = now_info(page)
        check('unconfirmed words heard in silence are ignored', quiet['i'] == before['i'], f"{before['i']} -> {quiet['i']}")
        page.evaluate('window.__lv.db = -28')
        time.sleep(0.4)
        page.evaluate("window.__gp.fake.say(['rush','shipments','that','cost','us','three','times','the','normal'], false)")
        time.sleep(0.4)
        loud = now_info(page)
        check('the same words are followed once you speak', loud['i'] > before['i'] + 4, f"{before['i']} -> {loud['i']}")
        page.evaluate("window.__gp.fake.say(['rush','shipments','that','cost','us','three','times','the','normal','rate'], true)")
        time.sleep(0.3)

        # ad-lib / skip ahead to the Slide 3 text
        say_progressive(page, S3[:10], 5)
        time.sleep(0.6)
        jumped = now_info(page)
        check('jumping ahead to another part of the script is followed', 'Slide 3' in jumped.get('heading', ''), str(jumped))

        # next-slide chip
        page.keyboard.press('ArrowRight')
        wait_until(lambda: counter(page) == 'Slide 3 of 6')
        time.sleep(0.5)
        check('next-slide chip hidden at the start of a slide', not page.is_visible('.next-chip'))
        say_progressive(page, S3, 6)
        time.sleep(0.5)
        check('next-slide chip appears at the end of a slide\'s script', page.is_visible('.next-chip'), page.inner_text('.next-chip'))
        page.click('.next-chip')
        check('clicking the chip goes to slide 4', bool(wait_until(lambda: counter(page) == 'Slide 4 of 6')), counter(page))
        time.sleep(0.3)
        check('chip hides after the slide changes', not page.is_visible('.next-chip'))

        # V toggles, R re-anchors
        page.keyboard.press('v')
        time.sleep(0.3)
        check('V turns voice following off', not page.is_visible('.voice-badge') and 'by voice' not in page.inner_text('.hud'))
        page.keyboard.press('v')
        check('V turns it back on', bool(wait_until(lambda: page.is_visible('.voice-badge') and 'voice stopped' not in page.inner_text('.voice-badge'), 4)),
              page.inner_text('.voice-badge') if page.is_visible('.voice-badge') else 'hidden')

        for _ in range(4):
            page.keyboard.press('ArrowDown')
        time.sleep(0.9)
        old = now_info(page)
        page.keyboard.press('r')
        time.sleep(1.0)
        new = now_info(page)
        check('R re-anchors to the line you are reading',
              new['i'] != old['i'] and abs(new['top'] - new['vpH'] * 0.33) < 90, f"{old.get('i')} -> {new.get('i')} top={new.get('top', 0):.0f}")

        # recogniser failure
        page.evaluate("window.__gp.fake.fail('Microphone access was blocked.')")
        check('a recogniser error is shown', bool(wait_until(lambda: 'voice stopped' in page.inner_text('.voice-badge'), 3)),
              page.inner_text('.voice-badge'))
        check('the error explains itself', 'blocked' in page.inner_text('.toast'), page.inner_text('.toast'))
        check('no "could not read this script" error', 'could not read' not in page.inner_text('.toast').lower())
        page.keyboard.press('Escape')
        page.wait_for_selector('.setup:not([hidden])', timeout=5000)
        check('Esc returns to setup', page.query_selector('.present') is None)
        check('audience window still open after presenting', not aud.is_closed())

        # ---- persistence ----
        stage[0] = 'reload'
        page.reload()
        ok = wait_until(lambda: '6 slides' in page.inner_text('.slides-box'), 15)
        check('slides are remembered after a reload', bool(ok), page.inner_text('.slides-box').replace('\n', ' | ') if ok else 'missing')
        check('voice setting is remembered', page.is_checked('label:has-text("Follow my voice while presenting") input'))
        page.click('button:has-text("Remove slides")')
        check('slides can be removed', bool(wait_until(lambda: page.is_hidden('.slides-box'), 4)))
        time.sleep(0.6)
        page.reload()
        time.sleep(1.0)
        check('removed slides stay removed', page.is_hidden('.slides-box'))
        browser.close()
    return finish()


def finish():
    errors = [(t, m) for t, m in logs if t in ('error', 'pageerror') and 'XNNPACK' not in m and 'Content Security Policy' not in m]
    check('no third-party network requests', not external, str(external[:3]))
    check('no unexpected console errors', not errors, str(errors[:3]))
    failed = [r for r in results if not r[1]]
    print(f'\n{len(results) - len(failed)}/{len(results)} checks passed')
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
