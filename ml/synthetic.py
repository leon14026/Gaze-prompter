"""
Synthetic eyes for testing the pipeline without real data (no faces involved).

Draws simple eye pictures (skin, an almond-shaped eye opening, an iris and pupil whose position
follows the gaze angles, lids that follow vertical gaze), with per-person differences in eye
size, skin and iris tone, iris size and lid shape, plus noise. A model that learns these is not
useful for real eyes; it only proves the training code works end to end.
"""
from __future__ import annotations

import cv2
import numpy as np

H_ANGLES = (-15, -10, -5, 0, 5, 10, 15)
V_ANGLES = (-10, 0, 10)


def draw_eye(h_deg: float, v_deg: float, p: dict, rng: np.random.Generator, w: int = 60, hgt: int = 36) -> np.ndarray:
    scale = 4
    W, H = w * scale, hgt * scale
    img = np.full((H, W), p['skin'], np.float32)
    cx, cy = W / 2, H / 2
    ew, eh = W * p['eye_w'], H * p['eye_h'] * (1 + 0.012 * v_deg)  # lids open a bit when looking up
    mask = np.zeros((H, W), np.uint8)
    cv2.ellipse(mask, (int(cx), int(cy)), (int(ew / 2), int(eh / 2)), 0, 0, 360, 255, -1)
    img[mask > 0] = p['sclera']
    ix = cx + (h_deg / 15) * ew * 0.28
    iy = cy - (v_deg / 10) * eh * 0.22
    iris = np.zeros((H, W), np.uint8)
    cv2.circle(iris, (int(ix), int(iy)), int(eh * p['iris_r']), 255, -1)
    sel = (iris > 0) & (mask > 0)
    img[sel] = p['iris']
    pupil = np.zeros((H, W), np.uint8)
    cv2.circle(pupil, (int(ix), int(iy)), int(eh * p['iris_r'] * 0.45), 255, -1)
    img[(pupil > 0) & (mask > 0)] = 15
    cv2.line(img, (int(cx - ew / 2), int(cy - eh / 2 - 4)), (int(cx + ew / 2), int(cy - eh / 2 - 6)), p['skin'] * 0.6, 6)  # lid crease
    img = cv2.resize(img, (w, hgt), interpolation=cv2.INTER_AREA)
    img = cv2.GaussianBlur(img, (3, 3), rng.uniform(0.3, 1.0))
    img = img * rng.uniform(0.75, 1.25) + rng.normal(0, rng.uniform(2, 6), img.shape)
    return np.clip(img, 0, 255).astype(np.uint8)


def person_params(rng: np.random.Generator) -> dict:
    return {
        'skin': rng.uniform(70, 200),
        'sclera': rng.uniform(170, 240),
        'iris': rng.uniform(25, 110),
        'eye_w': rng.uniform(0.55, 0.72),
        'eye_h': rng.uniform(0.32, 0.5),
        'iris_r': rng.uniform(0.38, 0.5),
    }


def columbia_like(people: int = 30, repeats: int = 3, seed: int = 0) -> dict:
    """Same shape as columbia.py's output: eyes (n,2,36,60) uint8, gaze (n,2) degrees, person (n,)."""
    rng = np.random.default_rng(seed)
    eyes, gaze, person = [], [], []
    for p in range(people):
        params = person_params(rng)
        for _ in range(repeats):
            for h in H_ANGLES:
                for v in V_ANGLES:
                    eyes.append(np.stack([draw_eye(h, v, params, rng), draw_eye(h, v, params, rng)]))
                    gaze.append((h, v))
                    person.append(p + 1)
    return {'eyes': np.stack(eyes), 'gaze': np.array(gaze, np.float32), 'person': np.array(person, np.int32)}
