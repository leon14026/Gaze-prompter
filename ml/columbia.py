#!/usr/bin/env python3
"""
Turn the Columbia Gaze Data Set into training data in the app's eye-crop format.

The data set (non-commercial use only; please cite Smith et al., "Gaze Locking: Passive Eye
Contact Detection for Human-Object Interaction", UIST 2013) has 5,880 photos of 56 people:
5 head poses (camera positions 0, +-15, +-30 degrees) x 7 horizontal (0, +-5, +-10, +-15) x 3
vertical (0, +-10) gaze directions. The person's head faces the wall of targets, so the gaze
angles are relative to the head: exactly what an eye-crop model should learn.

Files are named like 0001_2m_-15P_10V_-5H.jpg (person, distance, head pose P, vertical V,
horizontal H). Each photo is found with the same MediaPipe face model the app uses, then shrunk
to several webcam-like sizes (eyes 20 to 45 px wide) and re-compressed, and both eyes are cropped
exactly like the app does.

    python3 ml/columbia.py --src "Columbia Gaze Data Set" --out ml/data/columbia.npz

Needs: numpy, opencv-python-headless, mediapipe (and the face model from apps/web/public/models).
"""
from __future__ import annotations

import argparse
import re
import sys
import time
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from eyecrop import MARK_IDS, crop_eyes, eye_width_px  # noqa: E402

NAME = re.compile(r'^(\d+)_(\d+)m_(-?\d+)P_(-?\d+)V_(-?\d+)H$', re.IGNORECASE)
DEFAULT_MODEL = Path(__file__).resolve().parent.parent / 'apps' / 'web' / 'public' / 'models' / 'face_landmarker.task'
# Eye widths (corner to corner, px) to simulate: a webcam at arm's length gives roughly 20-45 px.
EYE_SIZES = (22.0, 30.0, 42.0)


def parse_name(path: Path) -> dict | None:
    m = NAME.match(path.stem)
    if not m:
        return None
    person, dist, pose, v, hz = (int(g) for g in m.groups())
    return {'person': person, 'distance_m': dist, 'head': pose, 'v': v, 'h': hz}


def find_images(src: Path) -> list[tuple[Path, dict]]:
    out = []
    for p in sorted(src.rglob('*')):
        if p.suffix.lower() not in ('.jpg', '.jpeg', '.png'):
            continue
        info = parse_name(p)
        if info:
            out.append((p, info))
    return out


def make_landmarker(model_path: Path):
    import mediapipe as mp
    from mediapipe.tasks.python import BaseOptions
    from mediapipe.tasks.python.vision import FaceLandmarker, FaceLandmarkerOptions, RunningMode

    opts = FaceLandmarkerOptions(
        base_options=BaseOptions(model_asset_path=str(model_path)),
        running_mode=RunningMode.IMAGE,
        num_faces=1,
        min_face_detection_confidence=0.3,
    )
    lm = FaceLandmarker.create_from_options(opts)

    def detect(rgb: np.ndarray) -> np.ndarray | None:
        res = lm.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(rgb)))
        if not res.face_landmarks:
            return None
        pts = res.face_landmarks[0]
        return np.array([[pts[i].x, pts[i].y] for i in MARK_IDS], np.float32)

    return detect


def webcam_like(rgb: np.ndarray, scale: float, rng: np.random.Generator) -> np.ndarray:
    """Shrink, blur a little, add sensor noise and JPEG artefacts, like a laptop camera."""
    small = cv2.resize(rgb, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    if rng.random() < 0.5:
        small = cv2.GaussianBlur(small, (3, 3), rng.uniform(0.3, 1.0))
    noisy = small.astype(np.float32) + rng.normal(0, rng.uniform(1, 5), small.shape)
    small = np.clip(noisy, 0, 255).astype(np.uint8)
    ok, enc = cv2.imencode('.jpg', cv2.cvtColor(small, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, int(rng.integers(45, 90))])
    return cv2.cvtColor(cv2.imdecode(enc, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB) if ok else small


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--src', required=True, help='folder with the Columbia Gaze images (any layout)')
    ap.add_argument('--out', default='ml/data/columbia.npz')
    ap.add_argument('--model', default=str(DEFAULT_MODEL), help='face_landmarker.task')
    ap.add_argument('--limit', type=int, default=0, help='only the first N images (quick check)')
    ap.add_argument('--seed', type=int, default=0)
    args = ap.parse_args()

    images = find_images(Path(args.src))
    if not images:
        print(f'No images named like 0001_2m_-15P_10V_-5H.jpg under {args.src}')
        return 1
    if args.limit:
        images = images[: args.limit]
    print(f'{len(images)} images from {len({i["person"] for _, i in images})} people')

    detect = make_landmarker(Path(args.model))
    rng = np.random.default_rng(args.seed)
    eyes, gaze, head, person, size = [], [], [], [], []
    missed = 0
    t0 = time.time()
    for k, (path, info) in enumerate(images):
        bgr = cv2.imread(str(path), cv2.IMREAD_COLOR)
        if bgr is None:
            missed += 1
            continue
        rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
        # Find the face on a smaller copy (faster; landmarks are in normalised coordinates).
        f = 1280 / rgb.shape[1]
        marks = detect(cv2.resize(rgb, None, fx=f, fy=f, interpolation=cv2.INTER_AREA))
        if marks is None:
            missed += 1
            continue
        full_eye = eye_width_px(marks, rgb.shape[1], rgb.shape[0])
        for target in EYE_SIZES:
            img = webcam_like(rgb, target / full_eye, rng)
            crop = crop_eyes(img, marks)
            if crop is None:
                continue
            eyes.append(crop)
            gaze.append((info['h'], info['v']))
            head.append(info['head'])
            person.append(info['person'])
            size.append(target)
        if (k + 1) % 200 == 0:
            print(f'  {k + 1}/{len(images)} images, {len(eyes)} crops, {missed} without a face, {time.time() - t0:.0f} s')

    if not eyes:
        print('No faces were found.')
        return 1
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(
        out,
        eyes=np.stack(eyes),
        gaze=np.array(gaze, np.float32),  # degrees, relative to the head: (horizontal, vertical)
        head=np.array(head, np.float32),  # camera position (head pose) in degrees
        person=np.array(person, np.int32),
        eye_px=np.array(size, np.float32),
    )
    print(f'Saved {len(eyes)} eye-crop pairs to {out} ({missed} images without a face)')
    return 0


if __name__ == '__main__':
    sys.exit(main())
