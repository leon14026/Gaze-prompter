#!/usr/bin/env python3
"""
Export a trained GazeNet to ONNX for the browser and check it gives the same answers.

    python3 ml/export_onnx.py --weights ml/runs/pretrain/gazenet.pt --out ml/runs/pretrain/gazenet.onnx

Input `eyes`: float32 (n, 2, 36, 60), pixels / 255. Output `gaze`: float32 (n, 2) degrees.
The model file is licensed CC BY-NC-SA 4.0 when trained on Columbia Gaze (see ml/README.md).
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

import numpy as np
import torch

sys.path.insert(0, str(Path(__file__).parent))
from model import GazeNet  # noqa: E402


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--weights', required=True)
    ap.add_argument('--out', required=True)
    args = ap.parse_args()

    model = GazeNet()
    model.load_state_dict(torch.load(args.weights, map_location='cpu'))
    model.eval()
    dummy = torch.rand(1, 2, 36, 60)
    torch.onnx.export(
        model,
        (dummy,),
        args.out,
        input_names=['eyes'],
        output_names=['gaze'],
        dynamic_axes={'eyes': {0: 'n'}, 'gaze': {0: 'n'}},
        opset_version=17,
        dynamo=False,
    )

    import onnxruntime as ort

    sess = ort.InferenceSession(args.out, providers=['CPUExecutionProvider'])
    x = np.random.default_rng(0).random((5, 2, 36, 60), dtype=np.float32)
    want = model(torch.from_numpy(x)).detach().numpy()
    got = sess.run(['gaze'], {'eyes': x})[0]
    diff = float(np.abs(want - got).max())
    size_kb = Path(args.out).stat().st_size / 1024
    print(f'Exported {args.out} ({size_kb:.0f} KB); largest difference from PyTorch {diff:.2e} deg')
    return 0 if diff < 1e-3 else 1


if __name__ == '__main__':
    sys.exit(main())
