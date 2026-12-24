import { Decimal128, Double, Int32, Long } from '../client/bson';

/**
 * Turning user-typed text into a BSON number, in one place: the sandbox's shell constructors
 * (`sandboxGlobals.ts`), which `documentCodegen` calls when a document or a cell is saved from the
 * result viewer. The BSON constructors do not validate (`Long.fromString('abc')` is `Long(0)` and
 * wraps past 2^63; `new Int32('abc')` is `Int32(0)`), and `parseInt`/`parseFloat` stop at the first
 * bad character (`'42abc'` is 42, `'1.9'` is 1 for `parseInt`). Each would write a number the user
 * never typed, so: check first, convert second, and name the value in the error.
 */

/**
 * Canonical decimal text for a signed integer, so an accepted string can be compared against
 * what `Long.fromString` made of it: `+007` and `007` are both `7`, and `-0` is `0`.
 */
function canonicalIntegerText(text: string): string {
  const unsigned = text.replace(/^\+/, '').replace(/^(-?)0+(\d)/, '$1$2');
  return unsigned === '-0' ? '0' : unsigned;
}

export function toLong(label: string, value: number | string): Long {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError(`${label}: ${value} is not a valid 64-bit integer`);
    }
    return Long.fromNumber(Math.trunc(value));
  }
  const text = value.trim();
  if (!/^[+-]?\d+$/.test(text)) {
    throw new TypeError(`${label}: "${value}" is not a valid 64-bit integer`);
  }
  const long = Long.fromString(text);
  // fromString wraps around rather than throwing, so the round trip is the only overflow check.
  if (long.toString() !== canonicalIntegerText(text)) {
    throw new TypeError(`${label}: "${value}" is out of the 64-bit integer range`);
  }
  return long;
}

export function toInt32(label: string, value: number | string): Int32 {
  // A NUMBER is truncated — `NumberInt(5.7)` is 5 in the shell, and the caller wrote the fraction
  // on purpose. TEXT is not: someone typing "1.9" into an int32 cell has made a mistake, and
  // `parseInt` would silently store 1.
  if (typeof value === 'string' && !/^[+-]?\d+$/.test(value.trim())) {
    throw new TypeError(`${label}: "${value}" is not a valid 32-bit integer`);
  }
  const num = typeof value === 'number' ? value : Number(value.trim());
  if (!Number.isFinite(num)) {
    throw new TypeError(`${label}: "${value}" is not a valid 32-bit integer`);
  }
  const truncated = Math.trunc(num);
  if (truncated > 2147483647 || truncated < -2147483648) {
    throw new TypeError(`${label}: ${value} is out of the 32-bit integer range`);
  }
  return new Int32(truncated);
}

export function toDouble(label: string, value: number | string): Double {
  if (typeof value === 'number') return new Double(value);
  const text = value.trim();
  const num = Number(text);
  // `Number('')` is 0 and `Number('abc')` is NaN — neither is a double the user asked for,
  // though a literal `NaN` is a perfectly good one.
  if (text === '' || (Number.isNaN(num) && !/^nan$/i.test(text))) {
    throw new TypeError(`${label}: "${value}" is not a valid number`);
  }
  return new Double(num);
}

export function toDecimal128(label: string, value: number | string): Decimal128 {
  const text = typeof value === 'number' ? String(value) : value.trim();
  try {
    return Decimal128.fromString(text);
  } catch {
    throw new TypeError(`${label}: "${value}" is not a valid Decimal128`);
  }
}
