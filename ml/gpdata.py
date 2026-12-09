"""
Load GazePrompter training recordings (the .zip files from the app's ?collect recorder).

    from gpdata import load_recording
    rec = load_recording('gazeprompter-data-LT-20261209-1630.zip')
    rec.eyes      # uint8 array, shape (n, 2, 36, 60): right eye, left eye
    rec.target    # float32 (n, 2): where the person looked, normalised viewport coords (0..1)
    rec.features  # float32 (n, 10): the app's hand-made eye/head features
    rec.pose      # float32 (n, 16) head pose matrix (NaN when missing)
    rec.phase     # str array: 'click' | 'pursuit' | 'head'
    rec.meta      # session.json (viewport, camera, person, notes, ...)

Only frames marked `use` (reliable label and both eyes seen) are returned unless all=True.
Needs numpy only.
"""
from __future__ import annotations

import json
import zipfile
from dataclasses import dataclass
from pathlib import Path

import numpy as np


@dataclass
class Recording:
    path: Path
    meta: dict
    eyes: np.ndarray
    target: np.ndarray
    features: np.ndarray
    pose: np.ndarray
    marks: np.ndarray
    phase: np.ndarray
    item: np.ndarray
    t: np.ndarray

    def __len__(self) -> int:
        return len(self.target)

    def summary(self) -> str:
        counts = {p: int((self.phase == p).sum()) for p in ('click', 'pursuit', 'head')}
        m = self.meta
        return (
            f"{self.path.name}: {len(self)} labelled frames "
            f"(click {counts['click']}, pursuit {counts['pursuit']}, head {counts['head']}) "
            f"of {m['frames']} recorded, {m['seconds']} s, viewport {m['viewport']['w']}x{m['viewport']['h']}, "
            f"camera {m['camera']['w']}x{m['camera']['h']}, person '{m.get('person', '')}', notes '{m.get('notes', '')}'"
        )


def load_recording(path: str | Path, all: bool = False) -> Recording:
    path = Path(path)
    with zipfile.ZipFile(path) as z:
        meta = json.loads(z.read('session.json'))
        if meta.get('format') != 'gazeprompter-recording':
            raise ValueError(f'{path} is not a GazePrompter recording')
        if meta.get('version') != 1:
            raise ValueError(f'{path}: unsupported recording version {meta.get("version")}')
        crop = meta['eyeCrop']
        h, w = crop['h'], crop['w']
        raw = np.frombuffer(z.read(crop['file']), dtype=np.uint8)
        eyes_all = raw.reshape(-1, 2, h, w)
        rows = [json.loads(line) for line in z.read('frames.jsonl').decode().splitlines() if line.strip()]

    keep = [r for r in rows if r['eye'] >= 0 and r['target'] is not None and (all or r['use'])]
    n = len(keep)
    nan16 = [float('nan')] * 16
    nan10 = [float('nan')] * 10
    return Recording(
        path=path,
        meta=meta,
        eyes=eyes_all[[r['eye'] for r in keep]] if n else np.zeros((0, 2, h, w), np.uint8),
        target=np.array([r['target'] for r in keep], np.float32).reshape(n, 2),
        features=np.array([r['features'] or nan10 for r in keep], np.float32).reshape(n, 10),
        pose=np.array([r['pose'] or nan16 for r in keep], np.float32).reshape(n, 16),
        marks=np.array([r['marks'] for r in keep], np.float32).reshape(n, 6, 2),
        phase=np.array([r['phase'] for r in keep]),
        item=np.array([r['item'] for r in keep], np.int32),
        t=np.array([r['t'] for r in keep], np.float32),
    )


def load_folder(folder: str | Path) -> list[Recording]:
    """Every recording in a folder (and its subfolders), sorted by file name."""
    return [load_recording(p) for p in sorted(Path(folder).rglob('gazeprompter-data-*.zip'))]
