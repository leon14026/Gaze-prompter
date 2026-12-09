# Learned gaze model: data and training

Plan: PLAN.md §4.6 step 5. The goal is a small neural network that looks at the eye crops (plus
head pose) and gives a gaze estimate the existing per-person calibration can map to the screen.
Success measure: on real faces, under 7% of screen width error and the right 3×3 area over 90%
of the time, also after head movement.

## Status (v0.6)

- Recorder in the app: built (open the app with `?collect`).
- Pretraining pipeline: built and tested on synthetic eyes; waiting for the Columbia Gaze files.
- Fine-tuning and comparison with the app's current tracking: built and tested on synthetic recordings.
- Browser integration: next, once a real model beats the current tracking.

## Decisions (Dec 2026)

- GazePrompter will never be sold. Data sets limited to "research" or "scientific" use are not
  used. Non-commercial share-alike data is fine.
- Pretraining data: **Columbia Gaze** (non-commercial use only; cite Smith et al., UIST 2013).
  ETH-XGaze was ruled out (at least 130 GB, plus extra licence conditions).
- The trained model file is released under **CC BY-NC-SA 4.0** with credit to Columbia Gaze. The
  app code can have its own licence.

## Where the training data comes from

| Source | What it is | Can we ship a model trained on it? |
|---|---|---|
| **Our own recordings** (this folder) | Eye crops + where you looked, from the app's `?collect` recorder, on real laptops and webcams in presenting conditions | Yes, with the consent of everyone recorded |
| Columbia Gaze | 56 people, 5,880 photos, 5 head poses x 21 gaze directions | Non-commercial use only: **used for pretraining** |
| MPIIGaze / MPIIFaceGaze | 15 people, laptop webcams, months of everyday use | "Non-commercial scientific purposes" only: not used |
| ETH-XGaze | 110 people, SLR cameras, extreme head poses | 130 GB+ and extra conditions: not used |
| GazeCapture | 1,450 people on phones and tablets | Research-only licence: not used |
| Pretrained L2CS-Net weights | Code is MIT, weights trained on Gaze360 (research-only) | Not used |

So the model is pretrained on Columbia Gaze and fine-tuned on **our own recordings**.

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

## Pretraining (Columbia Gaze)

1. Get the Columbia Gaze Data Set from the authors (the download is on the Columbia CAVE / CEAL
   data set pages; it may need a request) and put it in Google Drive, e.g.
   `MyDrive/GazePrompter/columbia_gaze.zip`.
2. Open `ml/GazePrompter_pretrain.ipynb` in Google Colab (File → Open notebook → GitHub →
   `leon14026/Gaze-prompter`) and run the cells. It:
   - finds each face with the same MediaPipe model as the app and cuts eye crops exactly like the
     app (checked pixel for pixel by `tests/crop_parity.py`), at three webcam-like sizes with
     blur, noise and JPEG artefacts;
   - trains GazeNet (`model.py`: a small CNN, about 0.1 M parameters, 0.8 MB as ONNX) to estimate
     where the eyes point relative to the head; Columbia's gaze angles are measured relative to the
     head, which is exactly that;
   - reports the error on 10 people it never saw, then trains on everyone;
   - exports `gazenet.onnx` for the browser and saves everything to your Drive.

Or on any computer: `pip install -r ml/requirements.txt`, then

```bash
python3 ml/columbia.py --src path/to/columbia --out ml/data/columbia.npz
python3 ml/pretrain.py --data ml/data/columbia.npz --out ml/runs/pretrain --final
python3 ml/export_onnx.py --weights ml/runs/pretrain/gazenet.pt --out ml/runs/pretrain/gazenet.onnx
```

## Fine-tuning and the comparison that decides

```bash
python3 ml/finetune.py --pretrained ml/runs/pretrain/gazenet.pt --data ml/data --out ml/runs/finetune
```

Each held-out session is calibrated on its first 10 clicked dots (like the app) and measured on the
rest, for the app's current features, the pretrained model and the fine-tuned model. The model
only goes into the app if it beats the current tracking on sessions it never saw.

## Tests

```bash
python3 ml/tests/run_tests.py      # pipeline on synthetic eyes (~1 minute on CPU)
python3 ml/tests/crop_parity.py    # Python eye crops vs the app's (needs the built app on :4173)
```

Synthetic eyes only prove the code runs; they say nothing about accuracy on real faces.

## Next steps

1. Record (see above), check each file with `inspect_recording.py`.
2. Pretrain on Columbia (above), fine-tune on recordings, compare.
3. Export to ONNX, run in the browser (ONNX Runtime Web, WebGL/WebGPU), feed its output into the
   existing calibration as extra features, fall back to the current model on slow machines.
