"""
GazeNet: a small CNN that reads both eye crops (2 x 36 x 60, grayscale) and estimates where the
eyes point relative to the head, as (horizontal, vertical) in degrees.

Small on purpose (about 0.1 M parameters, under 0.5 MB as ONNX) so it runs every camera frame
in the browser. Both eyes go through the same feature extractor; their features are joined.
"""
from __future__ import annotations

import torch
from torch import nn


def block(cin: int, cout: int) -> nn.Sequential:
    return nn.Sequential(
        nn.Conv2d(cin, cout, 3, padding=1, bias=False),
        nn.BatchNorm2d(cout),
        nn.ReLU(inplace=True),
        nn.Conv2d(cout, cout, 3, padding=1, bias=False),
        nn.BatchNorm2d(cout),
        nn.ReLU(inplace=True),
        nn.MaxPool2d(2),
    )


class GazeNet(nn.Module):
    def __init__(self, width: int = 16, dropout: float = 0.2):
        super().__init__()
        self.trunk = nn.Sequential(block(1, width), block(width, width * 2), block(width * 2, width * 4))  # 36x60 -> 4x7
        feat = width * 4 * 4 * 7
        self.eye_fc = nn.Sequential(nn.Flatten(), nn.Dropout(dropout), nn.Linear(feat, 64), nn.ReLU(inplace=True))
        self.head = nn.Sequential(nn.Linear(128, 64), nn.ReLU(inplace=True), nn.Linear(64, 2))

    def forward(self, eyes: torch.Tensor) -> torch.Tensor:
        """`eyes`: (n, 2, 36, 60) floats in 0..1. Returns (n, 2) degrees."""
        n = eyes.shape[0]
        x = eyes.reshape(n * 2, 1, eyes.shape[2], eyes.shape[3])
        x = self.eye_fc(self.trunk(normalise(x)))
        x = x.reshape(n, 128)
        return self.head(x) * 10.0  # outputs ~ +-1 map to ~ +-10 degrees


def normalise(x: torch.Tensor) -> torch.Tensor:
    """Per-crop brightness and contrast normalisation (webcam exposure varies a lot)."""
    mean = x.mean(dim=(2, 3), keepdim=True)
    std = x.std(dim=(2, 3), keepdim=True).clamp_min(0.02)
    return (x - mean) / std


def count_params(model: nn.Module) -> int:
    return sum(p.numel() for p in model.parameters())
