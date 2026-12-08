import { describe, expect, it } from 'vitest';
import { solveLinearSystem } from './linalg';
import { OneEuro, OneEuro2D } from './oneEuro';
import { FixationDetector } from './fixation';
import { gauss, mulberry32 } from '../testUtils';

describe('solveLinearSystem', () => {
  it('solves a 3x3 system with two right-hand sides', () => {
    const A = [
      [2, 1, -1],
      [-3, -1, 2],
      [-2, 1, 2],
    ];
    const B = [
      [8, 1],
      [-11, 0],
      [-3, 2],
    ];
    const X = solveLinearSystem(A, B);
    // Check A X = B
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 2; c++) {
        const v = A[r].reduce((s, a, k) => s + a * X[k][c], 0);
        expect(v).toBeCloseTo(B[r][c], 9);
      }
    }
  });

  it('uses pivoting when the leading entry is zero', () => {
    const X = solveLinearSystem(
      [
        [0, 1],
        [1, 0],
      ],
      [[3], [5]],
    );
    expect(X[0][0]).toBeCloseTo(5);
    expect(X[1][0]).toBeCloseTo(3);
  });

  it('throws on a singular matrix', () => {
    expect(() =>
      solveLinearSystem(
        [
          [1, 2],
          [2, 4],
        ],
        [[1], [2]],
      ),
    ).toThrow();
  });
});

describe('OneEuro', () => {
  it('passes the first sample through and holds a constant', () => {
    const f = new OneEuro(1, 0.01);
    expect(f.filter(100, 0)).toBe(100);
    let v = 0;
    for (let t = 33; t < 1000; t += 33) v = f.filter(100, t);
    expect(v).toBeCloseTo(100, 6);
  });

  it('reduces jitter on a still signal', () => {
    const rand = mulberry32(1);
    const f = new OneEuro(0.8, 0.004);
    const raw: number[] = [];
    const out: number[] = [];
    for (let i = 0; i < 300; i++) {
      const x = 500 + gauss(rand, 30);
      raw.push(x);
      out.push(f.filter(x, i * 33));
    }
    const sd = (a: number[]) => {
      const m = a.reduce((s, v) => s + v, 0) / a.length;
      return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length);
    };
    expect(sd(out.slice(30))).toBeLessThan(sd(raw.slice(30)) * 0.5);
  });

  it('follows a step change within about half a second', () => {
    const f = new OneEuro(0.8, 0.004);
    let v = 0;
    for (let i = 0; i < 30; i++) v = f.filter(0, i * 33);
    for (let i = 30; i < 30 + 15; i++) v = f.filter(1000, i * 33);
    expect(v).toBeGreaterThan(600);
  });

  it('OneEuro2D filters both axes and resets', () => {
    const f = new OneEuro2D(1, 0.01);
    expect(f.filter(10, 20, 0)).toEqual([10, 20]);
    f.reset();
    expect(f.filter(50, 60, 100)).toEqual([50, 60]);
  });
});

describe('FixationDetector', () => {
  const opts = { minDurationMs: 140, dispersionPx: 90, maxWindowMs: 1500 };

  it('reports nothing until the minimum duration has passed', () => {
    const d = new FixationDetector(opts);
    expect(d.update(0, 500, 500)).toBeNull();
    expect(d.update(66, 505, 498)).toBeNull();
    const fix = d.update(150, 502, 503);
    expect(fix).not.toBeNull();
    expect(fix!.x).toBeCloseTo(502.3, 0);
    expect(fix!.durationMs).toBe(150);
  });

  it('breaks on a large jump and re-forms at the new location', () => {
    const d = new FixationDetector(opts);
    for (let t = 0; t <= 300; t += 33) d.update(t, 400, 400);
    expect(d.update(333, 1400, 800)).toBeNull(); // saccade
    let fix = null;
    for (let t = 366; t <= 600; t += 33) fix = d.update(t, 1400, 800);
    expect(fix).not.toBeNull();
    expect(fix!.x).toBeCloseTo(1400, 0);
    expect(fix!.y).toBeCloseTo(800, 0);
  });

  it('tolerates small wobble within the dispersion limit', () => {
    const rand = mulberry32(7);
    const d = new FixationDetector(opts);
    let fix = null;
    for (let t = 0; t <= 800; t += 33) fix = d.update(t, 900 + gauss(rand, 8), 300 + gauss(rand, 8));
    expect(fix).not.toBeNull();
    expect(Math.abs(fix!.x - 900)).toBeLessThan(15);
  });

  it('reset clears state', () => {
    const d = new FixationDetector(opts);
    for (let t = 0; t <= 300; t += 33) d.update(t, 1, 1);
    d.reset();
    expect(d.current()).toBeNull();
  });
});
