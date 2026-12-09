"""
Eye crops exactly like the app makes them (apps/web/src/eyecrop.ts), so a model trained on public
data sees the same kind of picture the browser will give it.

Each crop is 60x36 grayscale, centred between the eye corners, rotated so the corners are level,
and 1.6 times as wide as the corner-to-corner distance. Right eye (person's right) first.
"""
from __future__ import annotations

import cv2
import numpy as np

EYE_W, EYE_H, EYE_SPAN = 60, 36, 1.6

# MediaPipe face mesh indices: right eye outer/inner corner, left eye inner/outer corner, irises.
RIGHT_OUTER, RIGHT_INNER, LEFT_INNER, LEFT_OUTER = 33, 133, 362, 263
RIGHT_IRIS, LEFT_IRIS = 468, 473
MARK_IDS = [RIGHT_IRIS, LEFT_IRIS, RIGHT_OUTER, RIGHT_INNER, LEFT_INNER, LEFT_OUTER]


def to_gray(img: np.ndarray) -> np.ndarray:
    """RGB (not BGR) or gray image to float gray with the browser's luma weights."""
    if img.ndim == 2:
        return img.astype(np.float32)
    r, g, b = img[..., 0].astype(np.float32), img[..., 1].astype(np.float32), img[..., 2].astype(np.float32)
    return 0.299 * r + 0.587 * g + 0.114 * b


def crop_eye(gray: np.ndarray, a: tuple[float, float], b: tuple[float, float]) -> np.ndarray | None:
    """One eye from two corner points in pixels. Returns uint8 (36, 60) or None."""
    ax, ay = a
    bx, by = b
    # Always from the image-left corner to the image-right corner, so crops are never mirrored.
    lx, ly, rx, ry = (ax, ay, bx, by) if ax <= bx else (bx, by, ax, ay)
    dist = float(np.hypot(rx - lx, ry - ly))
    if dist < 2:
        return None
    angle = float(np.arctan2(ry - ly, rx - lx))
    s = EYE_W / (dist * EYE_SPAN)
    cx, cy = (lx + rx) / 2, (ly + ry) / 2
    c, sn = np.cos(angle), np.sin(angle)
    # crop = s * R(-angle) * (p - centre) + (W/2, H/2)
    m = np.array(
        [
            [s * c, s * sn, EYE_W / 2 - s * (c * cx + sn * cy)],
            [-s * sn, s * c, EYE_H / 2 - s * (-sn * cx + c * cy)],
        ],
        np.float32,
    )
    out = cv2.warpAffine(gray, m, (EYE_W, EYE_H), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=0)
    return np.clip(np.rint(out), 0, 255).astype(np.uint8)


def crop_eyes(img: np.ndarray, marks: np.ndarray) -> np.ndarray | None:
    """
    `marks`: (6, 2) normalised image coordinates in the app's order
    [rightIris, leftIris, rightOuter, rightInner, leftInner, leftOuter].
    Returns uint8 (2, 36, 60): right eye, left eye.
    """
    h, w = img.shape[:2]
    gray = to_gray(img)
    px = marks * np.array([w, h], np.float32)
    right = crop_eye(gray, tuple(px[2]), tuple(px[3]))
    left = crop_eye(gray, tuple(px[4]), tuple(px[5]))
    if right is None or left is None:
        return None
    return np.stack([right, left])


def eye_width_px(marks: np.ndarray, w: int, h: int) -> float:
    """Mean corner-to-corner eye width in pixels (used to rescale photos to webcam-like sizes)."""
    px = marks * np.array([w, h], np.float32)
    return float((np.linalg.norm(px[2] - px[3]) + np.linalg.norm(px[4] - px[5])) / 2)
