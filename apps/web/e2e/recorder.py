#!/usr/bin/env python3
"""
End-to-end test for the training-data recorder (?collect, v0.5): runs a short session with the
simulated person, downloads the .zip and reads it back with ml/gpdata.py.

The fake camera shows a test pattern, not a face, so the eye crops here are pattern pixels: this
tests the recording pipeline and file format, not crop quality.

    python3 apps/web/e2e/recorder.py
"""
import os
import sys
import tempfile
import time

import numpy as np
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, '..', '..', '..', 'ml'))
from gp_sim import SIM  # noqa: E402
from gpdata import load_recording  # noqa: E402

URL = os.environ.get('GP_URL', 'http://localhost:4173/?debug&collect=quick')
SHOTS = os.environ.get('GP_SHOTS', 'e2e-shots')
CHROME_PATH = os.environ.get('CHROME_PATH')
os.makedirs(SHOTS, exist_ok=True)
W, H = 1280, 720
logs, results, external = [], [], []


def check(name, ok, detail=''):
    results.append((name, ok, detail))
    print(('PASS' if ok else 'FAIL'), name, detail)


def main():
    out_dir = tempfile.mkdtemp(prefix='gp-rec-')
    with sync_playwright() as p:
        launch = dict(headless=True, args=['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--no-sandbox',
                                           '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
        browser = p.chromium.launch(executable_path=CHROME_PATH, **launch) if CHROME_PATH else p.chromium.launch(channel='chrome', **launch)
        ctx = browser.new_context(viewport={'width': W, 'height': H}, permissions=['camera'], accept_downloads=True)
        page = ctx.new_page()
        ctx.on('request', lambda r: external.append(r.url) if ('localhost' not in r.url and '127.0.0.1' not in r.url and not r.url.startswith(('blob:', 'data:'))) else None)
        page.on('console', lambda m: logs.append((m.type, m.text)))
        page.on('pageerror', lambda e: logs.append(('pageerror', str(e))))

        page.goto(URL.replace('collect=quick', ''))
        check('the recorder is hidden without ?collect', not page.is_visible('text=Training data for the gaze model'))
        page.goto(URL)
        check('with ?collect the recorder card appears', page.is_visible('text=Training data for the gaze model'))
        btn = 'button:has-text("Record a session")'
        check('recording needs the camera and consent first', page.is_disabled(btn))

        page.click('button:has-text("Enable camera")')
        page.wait_for_function("[...document.querySelectorAll('button')].some(b => b.textContent.includes('Camera on'))", timeout=120000)
        page.evaluate(SIM)
        page.evaluate('window.__vg.on = true; window.__vg.auto = true')
        # During "move your head", the simulated person sways their head.
        page.evaluate("""setInterval(() => {
          const ov = document.querySelector('.calib.record');
          const on = ov && ov.dataset.phase === 'record-head';
          const s = performance.now() / 600;
          window.__vg.hx = on ? 0.06 * Math.sin(s) : 0;
          window.__vg.hy = on ? 0.04 * Math.cos(s * 0.7) : 0;
        }, 30)""")
        check('still blocked without consent', page.is_disabled(btn))
        page.fill('input[placeholder^="Who is this"]', 'T.E.')
        page.fill('input[placeholder^="Lighting"]', 'simulated, test pattern camera')
        page.check('label:has-text("agrees to this recording") input')
        check('consent unlocks recording', page.is_enabled(btn))

        page.click(btn)
        page.wait_for_selector('.calib.record', timeout=10000)
        with page.expect_download(timeout=120000) as dl_info:
            clicked = 0
            deadline = time.time() + 110
            shot = False
            while time.time() < deadline and page.is_visible('.calib.record'):
                d = page.query_selector('.calib.record .calib-dot.waiting:not([hidden])')
                if d:
                    # Look at the dot for a moment, then click it.
                    time.sleep(0.8)
                    if not shot:
                        page.screenshot(path=f'{SHOTS}/50-recorder-click.png')
                        shot = True
                    try:
                        d.click(timeout=2000, force=True)
                        clicked += 1
                    except Exception:  # noqa: BLE001
                        pass
                else:
                    time.sleep(0.1)
        dl = dl_info.value
        path = os.path.join(out_dir, dl.suggested_filename)
        dl.save_as(path)
        check('all quick-session dots were clicked', clicked >= 6, str(clicked))
        check('the file is downloaded with a sensible name', dl.suggested_filename.startswith('gazeprompter-data-TE-') and path.endswith('.zip'), dl.suggested_filename)
        status = page.inner_text('.record-card .status')
        # (The fake camera's own no-face frames are counted too, so the "eyes only seen in" warning may show here.)
        check('the card reports what was saved', 'gazeprompter-data-TE-' in status, status)
        page.screenshot(path=f'{SHOTS}/51-recorder-done.png', full_page=True)
        browser.close()

    rec = load_recording(path)
    print('   ', rec.summary())
    meta = rec.meta
    check('session metadata is complete', meta['person'] == 'T.E.' and meta['viewport']['w'] == W and meta['camera']['w'] > 0 and meta['eyeCrop']['w'] == 60, str({k: meta[k] for k in ('person', 'viewport', 'camera')}))
    phases = set(rec.phase.tolist())
    check('labelled frames from all three phases', phases == {'click', 'pursuit', 'head'}, str(phases))
    check('plenty of labelled frames', len(rec) > 100, str(len(rec)))
    check('eye crops have the right shape', rec.eyes.shape[1:] == (2, 36, 60), str(rec.eyes.shape))
    check('eye crops contain pixels from the camera', float(rec.eyes.std()) > 1, f'std {rec.eyes.std():.1f}')
    check('targets are on screen', bool(((rec.target >= 0) & (rec.target <= 1)).all()))
    click = rec.phase == 'click'
    per_dot = [int((rec.item[click] == k).sum()) for k in range(6)]
    check('each clicked dot has frames from just before the click', all(c >= 3 for c in per_dot), str(per_dot))
    # The simulated eyes looked at the dot, so its features should track the label (sanity of the alignment).
    ex = rec.features[click, 0]
    corr = float(np.corrcoef(ex, rec.target[click, 0])[0, 1])
    check('labels line up with what the eyes did', corr > 0.9, f'corr {corr:.2f}')
    check('head phase has head movement recorded', float(np.nanstd(rec.features[rec.phase == 'head', 5])) > 0.01)
    check('face pose and eye positions are stored', rec.marks.shape[1:] == (6, 2))

    errors = [(t, m) for t, m in logs if t in ('error', 'pageerror') and 'XNNPACK' not in m and 'Content Security Policy' not in m]
    check('no third-party network requests', not external, str(external[:3]))
    check('no unexpected console errors', not errors, str(errors[:3]))
    failed = [r for r in results if not r[1]]
    print(f'\n{len(results) - len(failed)}/{len(results)} checks passed')
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
