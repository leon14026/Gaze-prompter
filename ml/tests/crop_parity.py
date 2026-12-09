#!/usr/bin/env python3
"""
Check that ml/eyecrop.py cuts the same eye pictures as the app (apps/web/src/eyecrop.ts).

Draws a test image with two tilted "eyes", crops it in Python and in the browser (the built app
with ?debug, through window.__gp.cropEyes) and compares the pixels.

    pnpm build && pnpm --filter @gazeprompter/web preview --port 4173 &
    python3 ml/tests/crop_parity.py
"""
import base64
import os
import sys
from pathlib import Path

import cv2
import numpy as np
from playwright.sync_api import sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from eyecrop import crop_eyes  # noqa: E402

URL = os.environ.get('GP_URL', 'http://localhost:4173/?debug')


def test_image(w=640, h=480, seed=3):
    rng = np.random.default_rng(seed)
    img = (rng.random((h, w, 3)) * 60 + 90).astype(np.uint8)
    img = cv2.GaussianBlur(img, (0, 0), 4)
    # Two eyes on a line tilted by 8 degrees, each with an off-centre iris.
    ang = np.deg2rad(8)
    centre = np.array([320.0, 230.0])
    along = np.array([np.cos(ang), np.sin(ang)])
    marks = []
    for side, iris_off in ((-1, -4), (1, 5)):
        c = centre + side * 60 * along
        a, b = c - 22 * along, c + 22 * along
        cv2.ellipse(img, tuple(int(v) for v in c), (22, 11), np.rad2deg(ang), 0, 360, (235, 230, 225), -1)
        cv2.circle(img, tuple(int(v) for v in c + iris_off * along), 8, (60, 40, 30), -1)
        marks.append((c, a, b))
    # App order: rightIris, leftIris, rightOuter, rightInner, leftInner, leftOuter (person's right = image left).
    (rc, ra, rb), (lc, la, lb) = marks
    pts = np.array([rc, lc, ra, rb, la, lb], np.float32) / np.array([w, h], np.float32)
    return img, pts


def main() -> int:
    img, marks = test_image()
    mine = crop_eyes(img, marks).astype(np.int16)
    ok, png = cv2.imencode('.png', cv2.cvtColor(img, cv2.COLOR_RGB2BGR))
    data_url = 'data:image/png;base64,' + base64.b64encode(png.tobytes()).decode()
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chrome', headless=True)
        page = b.new_page()
        page.goto(URL)
        theirs = page.evaluate(
            """async ([src, marks]) => {
              const img = new Image(); img.src = src; await img.decode();
              const out = window.__gp.cropEyes(img, img.naturalWidth, img.naturalHeight, marks.map(([x, y]) => ({x, y})));
              return Array.from(out);
            }""",
            [data_url, marks.tolist()],
        )
        b.close()
    theirs = np.array(theirs, np.int16).reshape(2, 36, 60)
    diff = np.abs(mine - theirs)
    # Edge pixels differ by interpolation details; the eye itself must match closely.
    inner = diff[:, 3:-3, 3:-3]
    print(f'mean abs difference {diff.mean():.2f} levels, inner mean {inner.mean():.2f}, inner 99th percentile {np.percentile(inner, 99):.0f}')
    cv2.imwrite('/tmp/crop_parity.png', np.concatenate([np.concatenate(list(mine), 1), np.concatenate(list(theirs), 1)], 0).astype(np.uint8))
    ok = inner.mean() < 3 and np.percentile(inner, 99) < 25
    print('PASS' if ok else 'FAIL', 'Python crops match the app (side by side in /tmp/crop_parity.png: Python on top)')
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main())
