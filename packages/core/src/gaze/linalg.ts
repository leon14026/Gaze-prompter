/**
 * Solve A X = B for X (A is n x n, B is n x m) using Gaussian elimination
 * with partial pivoting. Inputs are not modified.
 */
export function solveLinearSystem(A: number[][], B: number[][]): number[][] {
  const n = A.length;
  if (n === 0) return [];
  const m = B[0].length;
  const M: number[][] = A.map((row, i) => [...row, ...B[i]]);

  for (let col = 0; col < n; col++) {
    // pivot
    let pivot = col;
    let best = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > best) {
        best = v;
        pivot = r;
      }
    }
    if (best < 1e-12) throw new Error('Singular matrix');
    if (pivot !== col) [M[pivot], M[col]] = [M[col], M[pivot]];

    const pv = M[col][col];
    for (let c = col; c < n + m; c++) M[col][c] /= pv;

    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col];
      if (f === 0) continue;
      for (let c = col; c < n + m; c++) M[r][c] -= f * M[col][c];
    }
  }

  return M.map((row) => row.slice(n));
}
