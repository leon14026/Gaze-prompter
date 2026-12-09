#!/usr/bin/env python3
"""
Check a recording before training on it: counts per phase, how much of the screen is covered,
and a contact sheet of eye crops (PNG) so you can see that the eyes are really in the pictures.

    python3 ml/inspect_recording.py path/to/gazeprompter-data-*.zip [--sheet sheet.png]

Needs numpy and Pillow.
"""
import argparse
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from gpdata import load_recording  # noqa: E402


def contact_sheet(rec, out: Path, cols: int = 12, rows: int = 8) -> None:
    from PIL import Image

    n = len(rec)
    if n == 0:
        return
    idx = np.linspace(0, n - 1, min(n, cols * rows)).astype(int)
    h, w = rec.eyes.shape[2:]
    sheet = Image.new('L', (cols * w * 2 + cols * 4, rows * h + rows * 4), 40)
    for k, i in enumerate(idx):
        pair = np.concatenate([rec.eyes[i, 1], rec.eyes[i, 0]], axis=1)  # image-left = person's left eye
        x = (k % cols) * (2 * w + 4)
        y = (k // cols) * (h + 4)
        sheet.paste(Image.fromarray(pair), (x, y))
    sheet.save(out)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('recordings', nargs='+')
    ap.add_argument('--sheet', help='write a contact sheet PNG (first recording)')
    args = ap.parse_args()
    for i, p in enumerate(args.recordings):
        rec = load_recording(p)
        print(rec.summary())
        if len(rec):
            tx, ty = rec.target[:, 0], rec.target[:, 1]
            grid, _, _ = np.histogram2d(ty, tx, bins=3, range=[[0, 1], [0, 1]])
            print('  coverage (labelled frames per screen area, top row first):')
            for row in grid:
                print('   ', ' '.join(f'{int(v):6d}' for v in row))
            mean_luma = rec.eyes.mean()
            print(f'  eye crop brightness: mean {mean_luma:.0f}/255' + ('  (dark: add light on your face)' if mean_luma < 50 else ''))
        if args.sheet and i == 0:
            contact_sheet(rec, Path(args.sheet))
            print(f'  contact sheet: {args.sheet}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
