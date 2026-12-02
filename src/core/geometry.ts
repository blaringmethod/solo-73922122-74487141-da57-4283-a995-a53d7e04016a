/**
 * 几何工具：曝光框与样点均使用「图像像素索引」坐标。
 * 矩形为闭区间整数像素：x0..x1、y0..y1 全部属于框内。
 * 画布绘制时以 fillRect(x0, y0, x1-x0+1, y1-y0+1) 精确覆盖这些像素。
 */

export interface Vec {
  x: number;
  y: number;
}

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export function clampInt(v: number, lo: number, hi: number): number {
  if (Number.isNaN(v)) return lo;
  return v < lo ? lo : v > hi ? hi : Math.round(v);
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** 闭区间包含判定：像素坐标落在矩形四条边之上也算覆盖。 */
export function rectContains(r: Rect, x: number, y: number): boolean {
  return x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;
}

/** 由拖拽起点/当前点（像素索引）归一化为闭区间矩形。 */
export function normalizeRect(ax: number, ay: number, bx: number, by: number): Rect {
  return {
    x0: Math.min(ax, bx),
    y0: Math.min(ay, by),
    x1: Math.max(ax, bx),
    y1: Math.max(ay, by),
  };
}

export function rectWidthPx(r: Rect): number {
  return r.x1 - r.x0 + 1;
}

export function rectHeightPx(r: Rect): number {
  return r.y1 - r.y0 + 1;
}

/** 覆盖位掩码：第 j 位为 1 表示第 j 个框覆盖点 (x,y)。 */
export function coverageMask(rects: readonly Rect[], x: number, y: number): number {
  let mask = 0;
  for (let j = 0; j < rects.length; j += 1) {
    if (rectContains(rects[j], x, y)) mask |= 1 << j;
  }
  return mask;
}

export function popcount(x: number): number {
  let n = 0;
  while (x !== 0) {
    x &= x - 1;
    n += 1;
  }
  return n;
}
