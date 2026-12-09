# Learned gaze model: data and training

Plan: PLAN.md §4.6 step 5. The goal is a small neural network that looks at the eye crops (plus
head pose) and gives a gaze estimate the existing per-person calibration can map to the screen.
Success measure: on real faces, under 7% of screen width error and the right 3×3 area over 90%
of the time, also after head movement.

## Where the training data comes from

| Source | What it is | Can we ship a model trained on it? |
|---|---|---|
| **Our own recordings** (this folder) | Eye crops + where you looked, from the app's `?collect` recorder, on real laptops and webcams in presenting conditions | Yes, with the consent of everyone recorded |
| MPIIGaze / MPIIFaceGaze | 15 people, laptop webcams, months of everyday use | CC BY-NC-SA 4.0, "non-commercial scientific purposes" only: fine for experiments and comparison, not for the shipped model |
| ETH-XGaze | 110 people, SLR cameras, extreme head poses | CC BY-NC-SA 4.0: experiments only |
| GazeCapture | 1,450 people on phones and tablets | Research-only licence: experiments only |
| Pretrained L2CS-Net weights | Code is MIT, but the weights were trained on Gaze360 / MPIIGaze | The weights inherit the datasets' restrictions: experiments only |

So the shipped model is trained on **our own recordings**. Public datasets can be used on your own
machine to try ideas and to compare against, as long as nothing trained on them ships.

## Recording sessions

1. Open the app with `?collect` at the end of the address:
   `https://leon14026.github.io/Gaze-prompter/?collect`
2. Turn the camera on. In *Training data for the gaze model*, type initials and notes
   (lighting, glasses, laptop or monitor, sitting distance) and tick the consent box.
3. *Record a session* (about 2 minutes, full screen):
   - **Click the dots**: 20 dots at random places. Look at each, then click it. Frames from
     the 0.7 s before each click are the most reliable labels.
   - **Follow the dot**: a dot glides along a random path (about 20 s).
   - **Move your head**: look at a dot while moving your head around (3 × 6 s).
4. The browser downloads `gazeprompter-data-<initials>-<date>.zip` (a few MB). Nothing is uploaded.

What helps most: **many short sessions in different conditions** rather than one long one.
Daylight and lamp light, glasses on and off, laptop on a desk and on your lap, sitting close and
far, different screens. Several people matter even more than many sessions of one person: a
model trained on one face tends to learn that face.

Rough targets: first useful model after about 20 sessions from 1 person (about 40 minutes of
recording); a model that generalises needs 5–10 people with 5+ sessions each.

## Privacy: keep recordings private

The recordings are pictures of people's eyes. **Never commit them to the GitHub repo** (it is
public; `.gitignore` blocks `*.zip` and `ml/data/`). Keep them in a private folder (for example
Google Drive), only record people who agree, and delete a person's files if they ask.

## File format (version 1)

A zip with:

- `session.json`: format, version, time, person, notes, viewport and screen size, camera size,
  eye-crop size, counts, click times.
- `frames.jsonl`: one line per camera frame: `t` (ms), `phase` (`click`/`pursuit`/`head`),
  `target` (normalised viewport x, y or null), `item` (dot or path leg), `status`, `features`
  (the app's 10 hand-made features), `marks` (iris and eye corners in the image), `pose` (4×4
  head pose), `eye` (index into eyes.u8 or -1), `use` (trustworthy label).
- `eyes.u8`: eye crops, 60×36 grayscale, right eye then left eye, one byte per pixel, frames in
  order (`eye` index × 4320 bytes).

Tools (need numpy and Pillow):

```bash
python3 ml/inspect_recording.py ml/data/*.zip --sheet sheet.png   # counts, screen coverage, eye-crop contact sheet
```

```python
from gpdata import load_recording, load_folder
recs = load_folder('ml/data')           # every gazeprompter-data-*.zip in the folder
recs[0].eyes.shape                       # (n, 2, 36, 60)
```

## Next steps

1. Record (see above), check each file with `inspect_recording.py`.
2. Training script (PyTorch): a small CNN on both eye crops + head pose, trained so its output is
   easy for the per-person calibration to map to the screen (a per-session calibration layer
   during training). Evaluate leave-one-person-out and leave-one-session-out, in % of screen width.
3. Export to ONNX, run in the browser (ONNX Runtime Web, WebGL/WebGPU), feed its output into the
   existing calibration as extra features, fall back to the current model on slow machines.
