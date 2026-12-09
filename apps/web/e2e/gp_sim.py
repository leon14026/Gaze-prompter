"""
Shared simulation for the end-to-end tests: a virtual person whose gaze is head direction plus
eye-in-head direction (like a real one), fed into the app through `tracker.inject`.

    window.__vg.x / .y    where the person looks (normalised viewport)
    window.__vg.hx / .hy  extra head turn / tilt in radians (to test head movement)
    window.__vg.dx / .dy  a drift: the eyes report this much further right / down than they look
    window.__vg.on        send frames
    window.__vg.auto      during calibration, follow the dot by itself (and point the nose when asked)

It does NOT test real faces, cameras or MediaPipe; only the app's own logic on plausible numbers.
"""
import time

SIM = """
(() => {
  window.__vg = {x: 0.5, y: 0.5, hx: 0, hy: 0, dx: 0, dy: 0, on: false, auto: false, phases: []};
  const g = (s) => { let a = 0; for (let i = 0; i < 6; i++) a += Math.random(); return (a - 3) * s * 1.414; };
  const FOV_X = 0.52;
  window.__synth = (tx, ty, yaw, pitch) => {
    const fovY = FOV_X / (window.innerWidth / window.innerHeight);
    const ex = (tx - 0.5) * FOV_X - yaw;
    const ey = (ty - 0.5) * fovY - pitch;
    return [0.45*ex + 0.1*ex*ex + g(0.004), 0.3*ey + g(0.004), 0.5 + 0.6*ey + g(0.02),
            1.2*ex + g(0.03), -1.0*ey + g(0.03), yaw + g(0.008), pitch + g(0.008),
            0.5 - 0.35*yaw + g(0.002), 0.45 + 0.3*pitch + g(0.002), 0.2 + g(0.001)];
  };
  setInterval(() => {
    const v = window.__vg;
    if (!v.on) return;
    let yaw = v.hx, pitch = v.hy;
    const ov = document.querySelector('.calib');
    if (v.auto && ov) {
      const ph = ov.dataset.phase || '';
      if (v.phases[v.phases.length - 1] !== ph) v.phases.push(ph);
      const d = ov.querySelector('.calib-dot');
      if (d && !d.hidden && d.style.left) {
        v.x = parseFloat(d.style.left) / 100;
        v.y = parseFloat(d.style.top) / 100;
      }
      if (ph === 'head') {
        const fovY = FOV_X / (window.innerWidth / window.innerHeight);
        yaw += 0.85 * (v.x - 0.5) * FOV_X;
        pitch += 0.8 * (v.y - 0.5) * fovY;
      }
    }
    // Eye positions in the camera image (person's right eye on the image left), moving a little with the head.
    const sx = 0.5 - 0.35 * yaw, sy = 0.45 + 0.3 * pitch;
    const iris = (v.x - 0.5) * 0.012;
    const marks = [[sx - 0.07 + iris, sy], [sx + 0.07 + iris, sy], [sx - 0.1, sy], [sx - 0.04, sy], [sx + 0.04, sy], [sx + 0.1, sy]]
      .map(([x, y]) => ({x, y}));
    window.__gp.tracker.inject({t: performance.now(), status: 'ok', features: window.__synth(v.x + v.dx, v.y + v.dy, yaw, pitch),
                                interOcular: 0.2, marks});
  }, 33);
})();
"""


def run_calibration(page, shot=None, timeout=150):
    """Click Calibrate, let the virtual person follow along, return the result card's text and the phases seen."""
    page.evaluate('window.__vg.auto = true; window.__vg.phases = []')
    page.click('button:has-text("Calibrate")')
    page.wait_for_selector('.calib[data-phase="intro"] .calib-dot:not([hidden])', timeout=30000)
    page.keyboard.press('Space')
    if shot:
        time.sleep(3)
        page.screenshot(path=shot)
    page.wait_for_selector('.calib-card', timeout=timeout * 1000)
    phases = page.evaluate('window.__vg.phases')
    page.evaluate('window.__vg.auto = false')
    return page.inner_text('.calib-card'), phases
