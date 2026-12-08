#!/usr/bin/env python3
"""
End-to-end smoke test for the GazePrompter web app.

It drives a real (headless) Chrome with a *fake camera*, so the real MediaPipe model
and WASM load and run, but no face is visible. To exercise calibration and presenting
without a person, the test feeds simulated eye features through the page's developer
hook (`?debug` exposes `window.__gp.tracker.inject`).

What it checks: camera + model start, 13-dot calibration and accuracy report, saved
calibration, presenting view, zone moves with dwell, no move while reading inside the
panel, gaze auto-scroll, pin, face-lost freeze, hotkeys, persistence, and that the page
makes no third-party network requests.

Usage
    pip install playwright
    pnpm build && pnpm --filter @gazeprompter/web preview --port 4173 &
    python3 apps/web/e2e/smoke.py

Environment
    GP_URL       page to test            (default http://localhost:4173/?debug)
    CHROME_PATH  Chrome/Chromium binary  (default: Playwright's "chrome" channel)
    GP_SHOTS     screenshot directory    (default ./e2e-shots)

This does NOT test gaze accuracy on a real face; that needs a person and a webcam.
"""
import os
import re
import sys
import time

from playwright.sync_api import sync_playwright

URL = os.environ.get('GP_URL', 'http://localhost:4173/?debug')
SHOTS = os.environ.get('GP_SHOTS', 'e2e-shots')
CHROME_PATH = os.environ.get('CHROME_PATH')
os.makedirs(SHOTS, exist_ok=True)

W, H = 1280, 720
logs, results, external = [], [], []
stage = ['init']


def check(name, ok, detail=''):
    results.append((name, ok, detail))
    print(('PASS' if ok else 'FAIL'), name, detail)


sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from gp_sim import SIM as SYNTH, run_calibration  # noqa: E402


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


def translate(page, sel):
    t = page.eval_on_selector(sel, 'e => e.style.transform')
    m = re.search(r'translate(?:Y)?\(\s*(-?[\d.]+)(?:px)?(?:,\s*(-?[\d.]+)px)?', t or '')
    return tuple(float(v) for v in m.groups() if v is not None) if m else None


def rect(page, sel):
    return page.eval_on_selector(sel, 'e => { const b = e.getBoundingClientRect(); return [b.x, b.y, b.width, b.height]; }')


def look(page, x, y):
    page.evaluate(f'window.__vg.x = {x}; window.__vg.y = {y}')


def main():
    with sync_playwright() as p:
        launch = dict(headless=True, args=[
            '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--no-sandbox',
            '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
        browser = p.chromium.launch(executable_path=CHROME_PATH, **launch) if CHROME_PATH else p.chromium.launch(channel='chrome', **launch)
        ctx = browser.new_context(viewport={'width': W, 'height': H}, permissions=['camera'])
        page = ctx.new_page()

        def on_req(r):
            if 'localhost' not in r.url and '127.0.0.1' not in r.url and not r.url.startswith(('blob:', 'data:')):
                external.append((stage[0], r.method, r.url))

        ctx.on('request', on_req)
        page.on('console', lambda m: logs.append((m.type, m.text)))
        page.on('pageerror', lambda e: logs.append(('pageerror', str(e))))

        page.goto(URL)
        check('setup renders', page.inner_text('h1').startswith('GazePrompter'))
        check('start disabled before camera', page.is_disabled('button:has-text("Start presenting")'))
        check('calibrate disabled before camera', page.is_disabled('button:has-text("Calibrate")'))
        check('script stats shown', 'words' in page.inner_text('.setup'))

        # ---- camera + real model on a fake (face-less) camera ----
        stage[0] = 'camera'
        page.click('button:has-text("Enable camera")')
        try:
            page.wait_for_function("[...document.querySelectorAll('button')].some(b => b.textContent.includes('Camera on'))", timeout=120000)
            check('camera + face model start', True)
        except Exception as e:  # noqa: BLE001
            notice = page.inner_text('.notice') if page.is_visible('.notice') else ''
            check('camera + face model start', False, f'{e} notice={notice!r}')
            return finish()
        chips = ''
        for _ in range(30):
            chips = page.inner_text('.chips')
            if re.search(r'[1-9]\d* fps', chips):
                break
            time.sleep(0.5)
        check('pipeline processes camera frames', bool(re.search(r'[1-9]\d* fps', chips)), chips.replace('\n', ' | '))
        check('fake camera has no face', 'No face' in chips)
        page.screenshot(path=f'{SHOTS}/01-setup.png')

        page.evaluate(SYNTH)
        page.evaluate('window.__vg.on = true')

        # ---- calibration ----
        stage[0] = 'calibration'
        card, phases = run_calibration(page, shot=f'{SHOTS}/02-calibration-dot.png')
        check('calibration runs follow-the-dot, nose pointing, then the accuracy check',
              [p for p in phases if p in ('intro', 'pursuit', 'head', 'fitting', 'check', 'result')][:6] == ['intro', 'pursuit', 'head', 'fitting', 'check', 'result'], str(phases))
        check('calibration reports good accuracy on simulated eyes', 'Accuracy: good' in card, card.split('\n')[0])
        check('result splits the error into left-right and up-down', 'Left–right' in card and 'up–down' in card, card.replace('\n', ' ')[:200])
        check('result scores each of the 9 areas', page.evaluate("document.querySelectorAll('.calib-zone').length") == 9)
        check('head pointing was set up too', 'Head pointing is also set up' in card)
        page.screenshot(path=f'{SHOTS}/03-calibration-result.png')
        page.click('.calib-card .btn.primary')
        page.wait_for_selector('.setup:not([hidden])', timeout=10000)
        check('calibration saved and summarised', 'Saved calibration' in page.inner_text('.setup'))
        check('start enabled after calibration', page.is_enabled('button:has-text("Start presenting")'))

        # ---- presenting ----
        stage[0] = 'presenting'
        look(page, 0.5, 0.12)
        page.click('button:has-text("Start presenting")')
        page.wait_for_selector('.present', timeout=10000)
        time.sleep(0.5)
        page.keyboard.press('d')
        r = rect(page, '.panel')
        check('panel starts top-centre', abs((r[0] + r[2] / 2) - W / 2) < 3 and r[1] < H / 3, str([round(v) for v in r]))
        start_pos = translate(page, '.panel')

        look(page, (r[0] + r[2] / 2) / W, (r[1] + r[3] * 0.3) / H)
        time.sleep(2.0)
        check('panel stays put while reading inside it', translate(page, '.panel') == start_pos)

        # Time from looking away to the panel starting to move (default look-away time is 0.2 s).
        page.evaluate("""() => {
          window.__mv = null;
          new MutationObserver(() => { if (window.__mv === null) window.__mv = performance.now(); })
            .observe(document.querySelector('.panel'), {attributes: true, attributeFilter: ['style']});
          window.__t0 = performance.now(); window.__vg.x = 0.9; window.__vg.y = 0.9;
        }""")
        time.sleep(1.6)
        hud = page.inner_text('.hud')
        check('panel moves to the zone you hold your gaze on', translate(page, '.panel') != start_pos and 'zone C3' in hud, hud)
        lag = page.evaluate('window.__mv === null ? null : window.__mv - window.__t0')
        check('panel starts moving within 0.85 s of looking away (0.2 s look-away time)', lag is not None and lag < 850, f'{lag:.0f} ms' if lag is not None else 'never moved')
        page.screenshot(path=f'{SHOTS}/04-presenting-moved.png')

        r = rect(page, '.panel')
        before = translate(page, '.panel-content')
        look(page, (r[0] + r[2] / 2) / W, (r[1] + r[3] * 0.85) / H)
        time.sleep(2.2)
        after = translate(page, '.panel-content')
        check('script auto-scrolls when reading near the bottom', after is not None and (before is None or after[0] < before[0] - 20), f'{before} -> {after}')

        page.keyboard.press('p')
        check('pin shows a badge', page.is_visible('.panel.pinned'))
        pinned_pos = translate(page, '.panel')
        look(page, 0.1, 0.5)
        time.sleep(2.0)
        check('pinned panel does not move', translate(page, '.panel') == pinned_pos)

        page.keyboard.press('p')
        time.sleep(2.2)
        check('unpinned panel follows to B1', 'zone B1' in page.inner_text('.hud'), page.inner_text('.hud'))

        # ---- v0.3: head movement, drift and re-centring ----
        stage[0] = 'tracking'
        page.evaluate('window.__vg.hx = 0.07; window.__vg.hy = -0.03')  # about 4 degrees of head turn
        look(page, 0.85, 0.15)
        time.sleep(2.2)
        hud = page.inner_text('.hud')
        check('after turning the head a little, looking top-right still moves the panel there', 'zone A3' in hud, hud)
        page.evaluate('window.__vg.hx = 0; window.__vg.hy = 0')

        look(page, 0.97, 0.97)
        time.sleep(2.2)
        hud = page.inner_text('.hud')
        check('the far corner of the screen is reachable', 'zone C3' in hud, hud)

        # The eyes now report 12% further right than they look (as after shifting in the chair).
        page.evaluate('window.__vg.dx = 0.12')
        page.keyboard.press('g')
        time.sleep(0.15)
        dot = page.eval_on_selector('.recenter-dot', 'e => [parseFloat(e.style.left), parseFloat(e.style.top), !e.hidden]')
        check('G shows a dot in the middle of the panel', dot[2], str(dot))
        look(page, dot[0] / W, dot[1] / H)
        ok = bool(wait_until(lambda: 'Gaze re-centred' in page.inner_text('.toast'), 3))
        wait_until(lambda: 'drift fix' in page.inner_text('.hud'), 2)
        hud = page.inner_text('.hud')
        m = re.search(r'drift fix (-?\d+)%, (-?\d+)%', hud)
        check('looking at the dot re-centres the gaze', ok and m is not None and -17 <= int(m.group(1)) <= -8, hud)
        look(page, 0.15, 0.85)
        time.sleep(2.2)
        hud = page.inner_text('.hud')
        check('after re-centring, the panel goes where you look again', 'zone C1' in hud, hud)
        page.evaluate('window.__vg.dx = 0')
        r = rect(page, '.panel')
        page.keyboard.press('g')
        time.sleep(0.15)
        dot = page.eval_on_selector('.recenter-dot', 'e => [parseFloat(e.style.left), parseFloat(e.style.top)]')
        look(page, dot[0] / W, dot[1] / H)
        wait_until(lambda: 'drift fix' not in page.inner_text('.hud') or re.search(r'drift fix (-?[0-3])%', page.inner_text('.hud')), 4)
        hud = page.inner_text('.hud')
        check('re-centring again removes the correction once it is not needed', 'drift fix' not in hud or re.search(r'drift fix (-?[0-3])%', hud), hud)

        page.evaluate('window.__vg.on = false')
        time.sleep(1.0)
        check('status shows lost face', 'no face' in page.inner_text('.hud'))
        lost_pos = translate(page, '.panel')
        time.sleep(1.5)
        check('panel frozen while face is lost', translate(page, '.panel') == lost_pos)
        page.evaluate('window.__vg.on = true')

        page.keyboard.press('Home')
        page.keyboard.press('ArrowRight')
        time.sleep(0.9)
        sec = translate(page, '.panel-content')
        check('right arrow jumps to the next section', sec is not None and sec[0] < -20, str(sec))
        fs0 = page.eval_on_selector('.present', 'e => getComputedStyle(e).getPropertyValue("--fs")').strip()
        page.keyboard.press('+')
        fs1 = page.eval_on_selector('.present', 'e => getComputedStyle(e).getPropertyValue("--fs")').strip()
        check('+ increases text size', fs0 == '34px' and fs1 == '36px', f'{fs0} -> {fs1}')

        page.keyboard.press('Escape')
        page.wait_for_selector('.setup:not([hidden])', timeout=5000)
        check('Esc returns to setup', page.query_selector('.present') is None)

        stage[0] = 'reload'
        page.reload()
        check('calibration persists after reload', 'Saved calibration' in page.inner_text('.setup'))

        # ---- head pointing ----
        stage[0] = 'head'
        page.click('summary:has-text("Settings")')
        page.select_option('label:has-text("Move the panel with") select', 'head')
        page.click('button:has-text("Enable camera")')
        page.wait_for_function("[...document.querySelectorAll('button')].some(b => b.textContent.includes('Camera on'))", timeout=120000)
        page.evaluate(SYNTH)
        page.evaluate('window.__vg.on = true')
        look(page, 0.5, 0.12)
        page.click('button:has-text("Start presenting")')
        page.wait_for_selector('.present', timeout=10000)
        time.sleep(0.6)
        check('head mode is shown in the status line', 'head' in page.inner_text('.hud'), page.inner_text('.hud'))
        # Eyes alone look bottom-left; the head stays facing the top-centre: the panel should stay.
        page.evaluate('window.__vg.hx = 0; window.__vg.hy = -0.11')
        time.sleep(0.5)
        look(page, 0.15, 0.85)
        time.sleep(2.0)
        hud = page.inner_text('.hud')
        check('in head mode, moving only the eyes does not move the panel', 'zone A2' in hud, hud)
        # Now point the nose bottom-left as well.
        fov_y = 0.52 / (W / H)
        page.evaluate(f'window.__vg.hx = {0.85 * (0.15 - 0.5) * 0.52}; window.__vg.hy = {0.8 * (0.85 - 0.5) * fov_y}')
        time.sleep(2.2)
        hud = page.inner_text('.hud')
        check('pointing the head bottom-left moves the panel there', 'zone C1' in hud, hud)
        page.keyboard.press('Escape')
        page.wait_for_selector('.setup:not([hidden])', timeout=5000)
        page.click('summary:has-text("Settings")') if not page.is_visible('label:has-text("Move the panel with") select') else None
        page.select_option('label:has-text("Move the panel with") select', 'eyes')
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
