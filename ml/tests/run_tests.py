#!/usr/bin/env python3
"""
Tests for the ml/ pipeline without real data (about 3 minutes on a laptop CPU):

  1. Columbia file names are read correctly; the webcam-like shrink keeps crops valid.
  2. Pretraining on synthetic eyes learns gaze for people it has not seen.
  3. ONNX export matches PyTorch.
  4. Synthetic recordings in the app's zip format load with gpdata, and fine-tuning runs and reports.

Synthetic eyes only prove the code works; real accuracy needs real data.

    python3 ml/tests/run_tests.py
"""
import io
import json
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

import numpy as np

ML = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ML))
import synthetic  # noqa: E402
from columbia import parse_name, webcam_like  # noqa: E402
from eyecrop import crop_eyes  # noqa: E402
from gpdata import load_recording  # noqa: E402

results = []


def check(name, ok, detail=''):
    results.append(ok)
    print(('PASS' if ok else 'FAIL'), name, detail)


def run(*args):
    r = subprocess.run([sys.executable, *args], capture_output=True, text=True)
    return r.returncode, r.stdout + r.stderr


def fake_recording(path: Path, seed: int, aspect=16 / 9):
    """A recording in the app's format, with synthetic eyes looking at the targets."""
    rng = np.random.default_rng(seed)
    params = synthetic.person_params(rng)
    rows, eyes = [], []
    targets = []
    for d in range(20):
        targets += [('click', d, (rng.uniform(0.05, 0.95), rng.uniform(0.05, 0.95)))] * 8
    for k in range(160):
        targets.append(('pursuit', k // 20, (0.05 + 0.9 * (k % 40) / 39, 0.1 + 0.8 * ((k // 40) % 4) / 3)))
    for i, (phase, item, (x, y)) in enumerate(targets):
        h, v = (x - 0.5) * 30, (y - 0.5) * 20
        eyes.append(np.stack([synthetic.draw_eye(h, v, params, rng), synthetic.draw_eye(h, v, params, rng)]))
        feats = [h / 60 + rng.normal(0, 0.02), v / 60 + rng.normal(0, 0.03), 0.5, h / 25, -v / 25, rng.normal(0, 0.01), rng.normal(0, 0.01), 0.5, 0.45, 0.2]
        rows.append({'i': i, 't': i * 33.0, 'phase': phase, 'target': [x, y], 'item': item, 'status': 'ok', 'features': feats,
                     'marks': [[0.4, 0.45]] * 6, 'pose': None, 'eye': i, 'use': True})
    meta = {'format': 'gazeprompter-recording', 'version': 1, 'person': f'S{seed}', 'notes': 'synthetic', 'seconds': 10,
            'viewport': {'w': 1600, 'h': int(1600 / aspect), 'dpr': 1}, 'screen': {'w': 1600, 'h': 900}, 'camera': {'w': 640, 'h': 480},
            'eyeCrop': {'w': 60, 'h': 36, 'span': 1.6, 'channels': 1, 'order': ['right', 'left'], 'file': 'eyes.u8'},
            'frames': len(rows), 'framesWithEyes': len(rows), 'labelled': len(rows), 'clicks': {}}
    with zipfile.ZipFile(path, 'w') as z:
        z.writestr('session.json', json.dumps(meta))
        z.writestr('frames.jsonl', '\n'.join(json.dumps(r) for r in rows))
        z.writestr('eyes.u8', np.stack(eyes).tobytes())


def main() -> int:
    # 1. Columbia names and preprocessing pieces.
    info = parse_name(Path('0001_2m_-15P_10V_-5H.jpg'))
    check('Columbia file names are parsed', info == {'person': 1, 'distance_m': 2, 'head': -15, 'v': 10, 'h': -5}, str(info))
    check('other files are ignored', parse_name(Path('README.jpg')) is None)
    rng = np.random.default_rng(0)
    big = np.full((3456, 5184, 3), 120, np.uint8)
    small = webcam_like(big, 0.1, rng)
    marks = np.array([[0.45, 0.4], [0.55, 0.4], [0.42, 0.4], [0.48, 0.4], [0.52, 0.4], [0.58, 0.4]], np.float32)
    crop = crop_eyes(small, marks)
    check('a webcam-sized copy still gives two 36x60 crops', crop is not None and crop.shape == (2, 36, 60), str(None if crop is None else crop.shape))

    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        # 2. Pretraining.
        np.savez_compressed(tmp / 'synth.npz', **synthetic.columbia_like(people=24, repeats=2, seed=1))
        code, out = run(str(ML / 'pretrain.py'), '--data', str(tmp / 'synth.npz'), '--out', str(tmp / 'pre'), '--epochs', '12', '--holdout', '5')
        rep = json.loads((tmp / 'pre' / 'report.json').read_text()) if code == 0 else {}
        ok = code == 0 and rep['mae_horizontal_deg'] < rep['baseline_mae_horizontal_deg'] / 3 and rep['mae_vertical_deg'] < rep['baseline_mae_vertical_deg'] / 3
        check('pretraining learns gaze for unseen people', ok, f"h {rep.get('mae_horizontal_deg', 0):.2f} / v {rep.get('mae_vertical_deg', 0):.2f} deg" if rep else out[-400:])

        # 3. Export.
        code, out = run(str(ML / 'export_onnx.py'), '--weights', str(tmp / 'pre' / 'gazenet.pt'), '--out', str(tmp / 'pre' / 'gazenet.onnx'))
        check('ONNX export matches PyTorch', code == 0, out.strip().splitlines()[-1] if out.strip() else '')

        # 4. Recordings and fine-tuning.
        data = tmp / 'data'
        data.mkdir()
        for s in range(3):
            fake_recording(data / f'gazeprompter-data-S{s}-20261209-1200.zip', seed=10 + s)
        rec = load_recording(next(data.glob('*.zip')))
        check('recordings load', len(rec) == 320 and rec.eyes.shape == (320, 2, 36, 60), rec.summary())
        code, out = run(str(ML / 'finetune.py'), '--pretrained', str(tmp / 'pre' / 'gazenet.pt'), '--data', str(data), '--out', str(tmp / 'ft'), '--epochs', '4')
        rep = json.loads((tmp / 'ft' / 'report.json').read_text()) if code == 0 else {}
        s = rep.get('summary_pct_width', {})
        check('fine-tuning runs, compares with the app, and saves a model', code == 0 and all(np.isfinite(v) for v in s.values()) and (tmp / 'ft' / 'gazenet.pt').exists(),
              ', '.join(f'{k} {v:.1f}%' for k, v in s.items()) if s else out[-600:])
        check('fine-tuning does not undo the pretraining', bool(s) and s['finetuned'] <= s['pretrained'] * 1.25 + 0.5,
              f"pretrained {s.get('pretrained', 0):.1f}% -> fine-tuned {s.get('finetuned', 0):.1f}%")

    print(f'\n{sum(results)}/{len(results)} checks passed')
    return 0 if all(results) else 1


if __name__ == '__main__':
    sys.exit(main())
