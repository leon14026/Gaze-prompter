#!/usr/bin/env python3
"""
Pretrain GazeNet on eye crops with known gaze angles (Columbia Gaze, made by columbia.py).

Some people are held out: the reported error is on people the model has never seen, which is
what matters for a new user. Then, with --final, it trains once more on everyone.

    python3 ml/pretrain.py --data ml/data/columbia.npz --out ml/runs/pretrain
    python3 ml/pretrain.py --data ml/data/columbia.npz --out ml/runs/pretrain --final

Writes gazenet.pt (weights) and report.json (errors per held-out person) in --out.
Runs on CPU in minutes (the model is small); a GPU is used if there is one.
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import numpy as np
import torch
from torch import nn

sys.path.insert(0, str(Path(__file__).parent))
from model import GazeNet, count_params  # noqa: E402


def augment(x: torch.Tensor, gen: torch.Generator) -> torch.Tensor:
    """Brightness, contrast, gamma, small shifts and noise, per sample (both eyes alike)."""
    n = x.shape[0]
    dev = x.device
    r = lambda *s: torch.rand(*s, generator=gen, device='cpu').to(dev)  # noqa: E731
    gamma = (0.7 + 0.6 * r(n, 1, 1, 1))
    x = x.clamp(1e-4, 1) ** gamma
    x = x * (0.7 + 0.6 * r(n, 1, 1, 1)) + (r(n, 1, 1, 1) - 0.5) * 0.2
    # Shift by up to 2 px (landmarks are never perfect).
    dx, dy = int(torch.randint(-2, 3, (1,), generator=gen)), int(torch.randint(-2, 3, (1,), generator=gen))
    x = torch.roll(x, shifts=(dy, dx), dims=(2, 3))
    x = x + torch.randn(x.shape, generator=gen).to(dev) * 0.02 * r(n, 1, 1, 1)
    return x.clamp(0, 1)


def train(eyes: np.ndarray, gaze: np.ndarray, epochs: int, seed: int, device: str, log=print) -> GazeNet:
    torch.manual_seed(seed)
    gen = torch.Generator().manual_seed(seed)
    model = GazeNet().to(device)
    opt = torch.optim.AdamW(model.parameters(), lr=2e-3, weight_decay=1e-4)
    steps_per_epoch = max(1, len(eyes) // 128)
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=2e-3, total_steps=epochs * steps_per_epoch)
    X = torch.from_numpy(eyes).float().div(255)
    Y = torch.from_numpy(gaze).float()
    loss_fn = nn.SmoothL1Loss(beta=1.0)
    for ep in range(epochs):
        model.train()
        perm = torch.randperm(len(X), generator=gen)
        total = 0.0
        for s in range(steps_per_epoch):
            idx = perm[s * 128 : (s + 1) * 128]
            xb = augment(X[idx].to(device), gen)
            yb = Y[idx].to(device)
            loss = loss_fn(model(xb), yb)
            opt.zero_grad()
            loss.backward()
            opt.step()
            sched.step()
            total += float(loss)
        if (ep + 1) % max(1, epochs // 6) == 0 or ep == epochs - 1:
            log(f'  epoch {ep + 1}/{epochs}  loss {total / steps_per_epoch:.3f}')
    return model


@torch.no_grad()
def predict(model: GazeNet, eyes: np.ndarray, device: str) -> np.ndarray:
    model.eval()
    out = []
    for s in range(0, len(eyes), 512):
        out.append(model(torch.from_numpy(eyes[s : s + 512]).float().div(255).to(device)).cpu().numpy())
    return np.concatenate(out) if out else np.zeros((0, 2), np.float32)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--data', required=True, help='npz with eyes (n,2,36,60) uint8, gaze (n,2) degrees, person (n,)')
    ap.add_argument('--out', default='ml/runs/pretrain')
    ap.add_argument('--epochs', type=int, default=30)
    ap.add_argument('--holdout', type=int, default=10, help='people held out for the error estimate')
    ap.add_argument('--final', action='store_true', help='afterwards, train on everyone and save that model')
    ap.add_argument('--seed', type=int, default=0)
    args = ap.parse_args()

    device = 'cuda' if torch.cuda.is_available() else 'cpu'
    d = np.load(args.data)
    eyes, gaze, person = d['eyes'], d['gaze'].astype(np.float32), d['person']
    people = np.unique(person)
    rng = np.random.default_rng(args.seed)
    held = rng.choice(people, size=min(args.holdout, len(people) // 4 or 1), replace=False)
    test = np.isin(person, held)
    print(f'{len(eyes)} samples from {len(people)} people; holding out {len(held)} people ({test.sum()} samples); '
          f'device {device}; model {count_params(GazeNet()):,} parameters')

    t0 = time.time()
    model = train(eyes[~test], gaze[~test], args.epochs, args.seed, device)
    pred = predict(model, eyes[test], device)
    err = np.abs(pred - gaze[test])
    baseline = np.abs(gaze[test] - gaze[~test].mean(0))  # always guessing the average
    per_person = {int(p): float(np.hypot(*err[person[test] == p].mean(0))) for p in held}
    report = {
        'samples': int(len(eyes)),
        'people': int(len(people)),
        'held_out_people': [int(p) for p in held],
        'mae_horizontal_deg': float(err[:, 0].mean()),
        'mae_vertical_deg': float(err[:, 1].mean()),
        'baseline_mae_horizontal_deg': float(baseline[:, 0].mean()),
        'baseline_mae_vertical_deg': float(baseline[:, 1].mean()),
        'per_person_error_deg': per_person,
        'epochs': args.epochs,
        'seconds': round(time.time() - t0, 1),
    }
    print(f"Held-out people: horizontal error {report['mae_horizontal_deg']:.2f} deg, vertical {report['mae_vertical_deg']:.2f} deg "
          f"(guessing the average: {report['baseline_mae_horizontal_deg']:.2f} / {report['baseline_mae_vertical_deg']:.2f})")

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    if args.final:
        print('Training on everyone for the final model...')
        model = train(eyes, gaze, args.epochs, args.seed + 1, device)
        report['final_trained_on_all'] = True
    torch.save(model.state_dict(), out / 'gazenet.pt')
    (out / 'report.json').write_text(json.dumps(report, indent=2))
    print(f'Saved {out / "gazenet.pt"} and report.json')
    return 0


if __name__ == '__main__':
    sys.exit(main())
