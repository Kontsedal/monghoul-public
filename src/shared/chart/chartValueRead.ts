/**
 * How a chart reads one document value. Pure. A chart document is relaxed Extended JSON (or a SQL
 * or Redis row `sqlChartDocuments` wrote in that shape): Int32 and Double are numbers, Long and
 * Decimal128 stay wrapped, a date is `{$date: '…'}` or `{$date: {$numberLong: '…'}}`. These readers
 * match `chartView/helpers.ts`, so the profile (`chartProfile.ts`) reads values as the chart does.
 * The renderer's plain-JSON mark (`markPlainJson`) is not needed: `sqlChartValue` writes a `json`
 * cell as text.
 */

/** An Extended JSON wrapper: an object with one key, and the key starts with `$`. */
export function isExtendedJsonWrapper(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return keys.length === 1 && (keys[0]?.startsWith('$') ?? false);
}

/** The value inside a wrapper, through nested wrappers. Any other value comes back as it is. */
function unwrap(value: Record<string, unknown>): unknown {
  const key = Object.keys(value)[0] as string;
  const inner = value[key];
  return isExtendedJsonWrapper(inner) ? unwrap(inner) : inner;
}

/**
 * The value as the chart shows it. A `$date` becomes its ISO text: `{$date: '…'}` gives the
 * text, and `{$date: {$numberLong: '…'}}` gives the ISO text of those milliseconds. Another
 * wrapper gives its inner value, so a `$numberDecimal` gives its digits as text.
 */
export function extractRawValue(value: unknown): unknown {
  if (!isExtendedJsonWrapper(value)) return value;
  const date = value['$date'];
  if (typeof date === 'string') return date;
  if (isExtendedJsonWrapper(date) && typeof date['$numberLong'] === 'string') {
    // Digits outside the date range give the digits, where `toISOString` would throw.
    const ms = new Date(Number(date['$numberLong']));
    if (!Number.isNaN(ms.getTime())) return ms.toISOString();
  }
  return unwrap(value);
}

/**
 * The value at a dotted path, not unwrapped. `undefined` when a step of the path is missing or
 * is not an object.
 */
export function walkPath(document: unknown, path: string): unknown {
  let current: unknown = document;
  for (const part of path.split('.')) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

/** The value at a dotted path, as the chart shows it. */
export function getValueAtPath(document: unknown, path: string): unknown {
  return extractRawValue(walkPath(document, path));
}

const NUMERIC_WRAPPER_KEYS = new Set([
  '$numberDecimal',
  '$numberLong',
  '$numberInt',
  '$numberDouble'
]);

/**
 * The number a value holds, or `undefined` when it holds none. It reads a plain number and a
 * numeric wrapper. It must get the value before `extractRawValue`, because a `$numberDecimal`
 * unwraps to text, and a text field that holds '284.90' is a category, not a number. A value
 * that is not finite, such as `{$numberDouble: 'NaN'}`, is not a number here.
 */
export function envelopeToNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (!isExtendedJsonWrapper(value)) return undefined;
  const key = Object.keys(value)[0] as string;
  if (!NUMERIC_WRAPPER_KEYS.has(key)) return undefined;
  const inner = value[key];
  const parsed = typeof inner === 'string' ? Number.parseFloat(inner) : Number(inner);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** The number at a dotted path, wrapper included, or `undefined` when the field holds none. */
export function getNumberAtPath(document: unknown, path: string): number | undefined {
  return envelopeToNumber(walkPath(document, path));
}
