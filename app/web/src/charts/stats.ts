// The few statistics the charts state, in one place so the title, the overlay and the table can never disagree.

/** The values as a sorted copy, smallest first. */
export function sorted(values: readonly number[]): number[] {
  return [...values].sort((a, b) => a - b);
}

/**
 * The q-th quantile (0 to 1) of values already sorted ascending, by linear interpolation between the two nearest ranks
 * (the usual "type 7" rule: position q * (n - 1)). Null for no values.
 */
export function quantile(ascending: readonly number[], q: number): number | null {
  const n = ascending.length;
  if (n === 0) return null;
  const pos = Math.min(1, Math.max(0, q)) * (n - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const a = ascending[lo] ?? 0;
  const b = ascending[hi] ?? a;
  return a + (b - a) * (pos - lo);
}

export const median = (ascending: readonly number[]): number | null => quantile(ascending, 0.5);
