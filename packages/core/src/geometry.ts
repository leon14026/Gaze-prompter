export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A cell of the 3x3 placement grid. */
export interface Zone {
  col: 0 | 1 | 2;
  row: 0 | 1 | 2;
}

export function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

export function median(values: number[]): number {
  if (values.length === 0) return NaN;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function pointInRect(p: Point, r: Rect): boolean {
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
}

export function inflateRect(r: Rect, by: number): Rect {
  return { x: r.x - by, y: r.y - by, w: r.w + 2 * by, h: r.h + 2 * by };
}

/** Which of the 3x3 cells contains this point (points outside are clamped to the nearest cell). */
export function zoneOf(x: number, y: number, vw: number, vh: number): Zone {
  const col = clamp(Math.floor((x / vw) * 3), 0, 2) as 0 | 1 | 2;
  const row = clamp(Math.floor((y / vh) * 3), 0, 2) as 0 | 1 | 2;
  return { col, row };
}

export function sameZone(a: Zone, b: Zone): boolean {
  return a.col === b.col && a.row === b.row;
}

/** Human-friendly name such as "B2" (row letter A-C top to bottom, column 1-3). */
export function zoneName(z: Zone): string {
  return `${'ABC'[z.row]}${z.col + 1}`;
}

/** The pixel rectangle of a grid cell. */
export function zoneCell(z: Zone, vw: number, vh: number): Rect {
  return { x: (z.col * vw) / 3, y: (z.row * vh) / 3, w: vw / 3, h: vh / 3 };
}
