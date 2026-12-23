/**
 * Quantiles for the histogram and the box plot.
 *
 * Both use the linear interpolation between order statistics that R calls type 7, and NumPy,
 * Excel's PERCENTILE.INC and pandas use by default: for `n` sorted values and a share `p`, the
 * position is `h = (n − 1) × p`, and the quantile lies on the line between the values at
 * `floor(h)` and `floor(h) + 1`.
 */

/** The type 7 quantile of sorted values. `NaN` for no value. */
export function sortedQuantile(sorted: ArrayLike<number>, p: number): number {
  const n = sorted.length;
  if (n === 0) return Number.NaN;
  const h = (n - 1) * p;
  const lo = Math.floor(h);
  const low = sorted[lo] as number;
  if (lo + 1 >= n) return low;
  return low + (h - lo) * ((sorted[lo + 1] as number) - low);
}

/**
 * Moves the `k`-th smallest of `values[0..n)` to index `k`, with no greater value before it and
 * no smaller one after it. Quickselect with a median of three: O(n) on average, in place.
 */
function select(values: Float64Array, n: number, k: number): void {
  let left = 0;
  let right = n - 1;
  while (right > left) {
    const mid = (left + right) >> 1;
    // The median of three as the pivot, so sorted input does not take quadratic time.
    const a = values[left] as number;
    const b = values[mid] as number;
    const c = values[right] as number;
    const pivot = Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));
    let i = left;
    let j = right;
    while (i <= j) {
      while ((values[i] as number) < pivot) i++;
      while ((values[j] as number) > pivot) j--;
      if (i <= j) {
        const swap = values[i] as number;
        values[i] = values[j] as number;
        values[j] = swap;
        i++;
        j--;
      }
    }
    if (k <= j) right = j;
    else if (k >= i) left = i;
    else return;
  }
}

/**
 * The type 7 quantile of the first `n` values, with no sort: two selections and a scan, so O(n)
 * on average. It reorders `values`.
 */
export function selectQuantile(values: Float64Array, n: number, p: number): number {
  if (n === 0) return Number.NaN;
  const h = (n - 1) * p;
  const lo = Math.floor(h);
  select(values, n, lo);
  const low = values[lo] as number;
  if (lo + 1 >= n || h === lo) return low;
  // After the selection every value past `lo` is at least `low`; the smallest of them is next.
  let next = Number.POSITIVE_INFINITY;
  for (let i = lo + 1; i < n; i++) if ((values[i] as number) < next) next = values[i] as number;
  return low + (h - lo) * (next - low);
}
