#!/usr/bin/env python3
"""
Fine-tune the pretrained GazeNet on our own recordings (the app's ?collect zips), and measure
whether it beats the app's current hand-made features.

Each recording session has its own screen, seat and lighting, so during training every session
gets its own small linear "calibration" from (model output, head pose) to the screen, learned
together with the network. That is how the app will use it too: the model gives eye direction,
the person's calibration maps it to their screen.

Evaluation, one session at a time held out (the model never saw it):
  - calibrate on the first N clicked dots of that session (like the app's calibration),
  - measure the error on everything else in it (the other dots, the moving dot),
for three methods: the app's current features, the pretrained model, the fine-tuned model.
Errors are in % of screen width, like the app's accuracy screen.

    python3 ml/finetune.py --pretrained ml/runs/pretrain/gazenet.pt --data ml/data --out ml/runs/finetune
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np
import torch
from torch import nn

sys.path.insert(0, str(Path(__file__).parent))
from gpdata import Recording, load_folder  # noqa: E402
from model import GazeNet  # noqa: E402
from pretrain import augment, predict  # noqa: E402

HEAD = [5, 6, 7, 8]  # yaw, pitch, nose x, nose y from the app's features


def head_feats(rec: Recording) -> np.ndarray:
    f = np.nan_to_num(rec.features[:, HEAD])
    return f - f.mean(0, keepdims=True)


def ridge(X: np.ndarray, Y: np.ndarray, lam: float = 1e-2) -> np.ndarray:
    Xs = np.hstack([X, np.ones((len(X), 1))])
    mu, sd = Xs[:, :-1].mean(0), Xs[:, :-1].std(0) + 1e-6
    Xs[:, :-1] = (Xs[:, :-1] - mu) / sd
    A = Xs.T @ Xs + lam * len(X) * np.diag([1.0] * (Xs.shape[1] - 1) + [0.0])
    W = np.linalg.solve(A, Xs.T @ Y)
    return lambda Z: np.hstack([(Z - mu) / sd, np.ones((len(Z), 1))]) @ W


def split(rec: Recording, calib_dots: int) -> tuple[np.ndarray, np.ndarray]:
    calib = (rec.phase == 'click') & (rec.item < calib_dots)
    return calib, ~calib


def err_pct(pred: np.ndarray, target: np.ndarray, aspect: float) -> float:
    return float(np.hypot(pred[:, 0] - target[:, 0], (pred[:, 1] - target[:, 1]) / aspect).mean() * 100)


def evaluate(rec: Recording, gaze: np.ndarray | None, calib_dots: int) -> float:
    """Calibrate on the first dots, measure on the rest. `gaze` None = the app's current features."""
    aspect = rec.meta['viewport']['w'] / rec.meta['viewport']['h']
    calib, test = split(rec, calib_dots)
    if calib.sum() < 10 or test.sum() < 10:
        return float('nan')
    X = np.nan_to_num(rec.features) if gaze is None else np.hstack([gaze, head_feats(rec)])
    f = ridge(X[calib], rec.target[calib])
    return err_pct(f(X[test]), rec.target[test], aspect)


def finetune(pretrained: dict, recs: list[Recording], epochs: int, device: str, seed: int = 0) -> GazeNet:
    torch.manual_seed(seed)
    gen = torch.Generator().manual_seed(seed)
    net = GazeNet().to(device)
    net.load_state_dict(pretrained)
    maps = nn.ModuleList([nn.Linear(2 + len(HEAD), 2) for _ in recs]).to(device)
    # Start each session's screen mapping from a least-squares fit on the pretrained outputs, so the
    # network is not dragged around by random mappings at the start.
    with torch.no_grad():
        for m, r in zip(maps, recs):
            g = predict(net, r.eyes, device) / 10.0
            A = np.hstack([g, head_feats(r), np.ones((len(r), 1))])
            W, *_ = np.linalg.lstsq(A, r.target, rcond=None)
            m.weight.copy_(torch.from_numpy(W[:-1].T).float())
            m.bias.copy_(torch.from_numpy(W[-1]).float())
    opt = torch.optim.AdamW([{'params': net.parameters(), 'lr': 1e-4}, {'params': maps.parameters(), 'lr': 3e-3}], weight_decay=1e-4)
    X = torch.from_numpy(np.concatenate([r.eyes for r in recs])).float().div(255)
    Hf = torch.from_numpy(np.concatenate([head_feats(r) for r in recs])).float()
    T = torch.from_numpy(np.concatenate([r.target for r in recs])).float()
    S = torch.from_numpy(np.concatenate([np.full(len(r), i) for i, r in enumerate(recs)])).long()
    aspects = torch.tensor([r.meta['viewport']['w'] / r.meta['viewport']['h'] for r in recs]).float()
    steps = max(1, len(X) // 64)
    for ep in range(epochs):
        net.train()
        # First epoch: only the mappings learn; then the network is fine-tuned gently.
        for prm in net.parameters():
            prm.requires_grad_(ep > 0)
        perm = torch.randperm(len(X), generator=gen)
        for s in range(steps):
            idx = perm[s * 64 : (s + 1) * 64]
            if ep == 0:
                net.eval()
            g = net(augment(X[idx].to(device), gen)) / 10.0
            inp = torch.cat([g, Hf[idx].to(device)], 1)
            pred = torch.stack([maps[int(k)](inp[j]) for j, k in enumerate(S[idx])])
            d = pred - T[idx].to(device)
            d = torch.stack([d[:, 0], d[:, 1] / aspects[S[idx]].to(device)], 1)
            loss = nn.functional.smooth_l1_loss(d, torch.zeros_like(d), beta=0.02)
            opt.zero_grad()
            loss.backward()
            opt.step()
    return net


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--pretrained', required=True)
    ap.add_argument('--data', required=True, help='folder with gazeprompter-data-*.zip')
    ap.add_argument('--out', default='ml/runs/finetune')
    ap.add_argument('--epochs', type=int, default=8)
    ap.add_argument('--calib-dots', type=int, default=10, help='dots per held-out session used to calibrate')
    args = ap.parse_args()

    device = 'cuda' if torch.cuda.is_available() else 'cpu'
    recs = [r for r in load_folder(args.data) if len(r) > 50]
    if not recs:
        print(f'No usable recordings in {args.data}')
        return 1
    print(f'{len(recs)} sessions, {sum(len(r) for r in recs)} labelled frames')
    pre = torch.load(args.pretrained, map_location='cpu')
    base_net = GazeNet().to(device)
    base_net.load_state_dict(pre)

    rows = []
    for i, held in enumerate(recs):
        others = [r for j, r in enumerate(recs) if j != i]
        current = evaluate(held, None, args.calib_dots)
        pretrained = evaluate(held, predict(base_net, held.eyes, device) / 10.0, args.calib_dots)
        tuned = float('nan')
        if others:
            net = finetune(pre, others, args.epochs, device)
            tuned = evaluate(held, predict(net, held.eyes, device) / 10.0, args.calib_dots)
        rows.append({'session': held.path.name, 'person': held.meta.get('person', ''), 'current_app': current, 'pretrained': pretrained, 'finetuned': tuned})
        print(f'  {held.path.name}: app features {current:.1f}%  pretrained {pretrained:.1f}%  fine-tuned {tuned:.1f}% of width')

    def mean(k: str) -> float:
        v = [r[k] for r in rows if np.isfinite(r[k])]
        return float(np.mean(v)) if v else float('nan')

    summary = {k: mean(k) for k in ('current_app', 'pretrained', 'finetuned')}
    print(f"Average error on held-out sessions: app features {summary['current_app']:.1f}%, "
          f"pretrained {summary['pretrained']:.1f}%, fine-tuned {summary['finetuned']:.1f}% of screen width")

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    final = finetune(pre, recs, args.epochs, device)
    torch.save(final.state_dict(), out / 'gazenet.pt')
    (out / 'report.json').write_text(json.dumps({'summary_pct_width': summary, 'sessions': rows, 'epochs': args.epochs, 'calib_dots': args.calib_dots}, indent=2))
    print(f'Saved {out / "gazenet.pt"} (fine-tuned on all sessions) and report.json')
    if summary['finetuned'] > summary['pretrained']:
        print('Note: fine-tuning did worse than the pretrained model on held-out sessions; use the pretrained model until there is more data.')
    if min(summary['pretrained'], summary['finetuned']) >= summary['current_app']:
        print("Note: the model does not beat the app's current features yet; keep the current tracking.")
    return 0


if __name__ == '__main__':
    sys.exit(main())
