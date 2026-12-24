/**
 * Two checks on a stored JSON value: its nesting, counted with no recursion, so a deep row cannot
 * overflow the stack, and an equality that ignores key order.
 */

/** The most nested levels a stored tab row may have; a real row has fewer than ten. */
export const STORED_TAB_DEPTH = 64;

/**
 * The nested levels of a JSON value: 1 for an object or an array with no object inside, 0 for a
 * scalar. It stops counting past `limit`, so a deep value costs no more than `limit` levels.
 */
export function jsonDepth(value: unknown, limit = Number.POSITIVE_INFINITY): number {
  let deepest = 0;
  const stack: [unknown, number][] = [[value, 1]];
  while (stack.length > 0) {
    const [item, depth] = stack.pop() as [unknown, number];
    if (item === null || typeof item !== 'object') continue;
    deepest = Math.max(deepest, depth);
    if (deepest > limit) return deepest;
    for (const child of Object.values(item)) stack.push([child, depth + 1]);
  }
  return deepest;
}

/** The JSON text of a value with each object's keys sorted. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

/** Whether two JSON values are equal with no regard to key order. Call it on a bounded value. */
export function sameJson(a: unknown, b: unknown): boolean {
  return canonical(a) === canonical(b);
}
