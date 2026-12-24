// Row positions with variable heights (wrapped text, dragged row edges). Rows are windowed, so
// every place that turned `r * rowH` into a pixel (or a pixel into a row) goes through here.

export type RowGeometry = {
  /** Top of row r, from the first data row (rows past the end sit under the last row). */
  top(r: number): number;
  height(r: number): number;
  /** The row at a y offset from the first data row (clamped to 0..count-1). */
  at(y: number): number;
  /** Bottom of the last row. */
  total: number;
  /** Every row has the default height (nothing wraps, nothing was dragged). */
  uniform: boolean;
};

export function uniformGeometry(count: number, rowH: number): RowGeometry {
  return {
    top: (r) => r * rowH,
    height: () => rowH,
    at: (y) => Math.max(0, Math.min(count - 1, Math.floor(y / rowH))),
    total: count * rowH,
    uniform: true,
  };
}

/** `heights[r]` is the pixel height of row r. One prefix-sum pass; lookups are O(log n). */
export function variableGeometry(heights: ArrayLike<number>): RowGeometry {
  const count = heights.length;
  const tops = new Float64Array(count + 1);
  for (let r = 0; r < count; r += 1) tops[r + 1] = (tops[r] as number) + (heights[r] as number);
  return {
    top: (r) => tops[Math.max(0, Math.min(count, r))] as number,
    height: (r) => (r >= 0 && r < count ? (heights[r] as number) : (heights[count - 1] ?? 0)),
    at: (y) => {
      if (count === 0) return 0;
      let lo = 0;
      let hi = count - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if ((tops[mid] as number) <= y) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    },
    total: tops[count] as number,
    uniform: false,
  };
}
