import { describe, expect, it } from 'bun:test';
import {
  toDecimal128,
  toDouble,
  toInt32,
  toLong
} from '@sidecar/providers/mongodb/script/bsonNumerics';

/**
 * The number converters behind the shell constructors, tested directly.
 *
 * This is the one path that writes a number into a user's document (`documentCodegen` emits calls
 * to it for every cell save). The failure it prevents is silent: `Long.fromString('abc')` answers
 * `Long(0)`, `new Int32('abc')` answers `Int32(0)`, and `parseInt('42abc')` answers 42. Each would
 * overwrite a visible field with a number the user never typed, so every rejection below is a
 * value that MUST NOT reach Mongo.
 */

const INT64_MAX = '9223372036854775807';
const INT64_MIN = '-9223372036854775808';

describe('toLong', () => {
  it('accepts a decimal string at both ends of the 64-bit range', () => {
    expect(toLong('v', INT64_MAX).toString()).toBe(INT64_MAX);
    expect(toLong('v', INT64_MIN).toString()).toBe(INT64_MIN);
  });

  it('accepts a signed, zero-padded string and normalises it', () => {
    expect(toLong('v', '+007').toString()).toBe('7');
    expect(toLong('v', '-007').toString()).toBe('-7');
    expect(toLong('v', '-0').toString()).toBe('0');
    expect(toLong('v', '0000').toString()).toBe('0');
  });

  it('trims surrounding whitespace', () => {
    expect(toLong('v', '  42  ').toString()).toBe('42');
  });

  it('rejects one past each end of the range rather than wrapping', () => {
    // `Long.fromString` wraps silently, so the round-trip comparison is the only overflow check.
    expect(() => toLong('qty', '9223372036854775808')).toThrow(
      'qty: "9223372036854775808" is out of the 64-bit integer range'
    );
    expect(() => toLong('qty', '-9223372036854775809')).toThrow('out of the 64-bit integer range');
  });

  it('rejects the strings parseInt would silently truncate', () => {
    for (const bad of ['42abc', '1.5.9', '1.9', '', ' ', 'abc', '0x1f', '1e3', '--1', '+']) {
      expect(() => toLong('qty', bad)).toThrow('is not a valid 64-bit integer');
    }
  });

  it('names the label and the offending value in the message', () => {
    expect(() => toLong('order.total', 'abc')).toThrow(
      'order.total: "abc" is not a valid 64-bit integer'
    );
  });

  it('truncates a fractional number, matching the shell', () => {
    expect(toLong('v', 5.7).toString()).toBe('5');
    expect(toLong('v', -5.7).toString()).toBe('-5');
  });

  it('rejects a non-finite number', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(() => toLong('qty', bad)).toThrow('is not a valid 64-bit integer');
    }
  });
});

describe('toInt32', () => {
  it('accepts both ends of the 32-bit range', () => {
    expect(toInt32('v', 2147483647).value).toBe(2147483647);
    expect(toInt32('v', -2147483648).value).toBe(-2147483648);
    expect(toInt32('v', '2147483647').value).toBe(2147483647);
  });

  it('truncates a fractional NUMBER but refuses fractional TEXT', () => {
    // A caller who wrote `NumberInt(5.7)` meant the shell's truncation. Someone typing "1.9" into
    // an int32 cell made a mistake, and silently storing 1 (what `parseInt` does) would hide it.
    expect(toInt32('v', 5.7).value).toBe(5);
    expect(() => toInt32('v', '1.9')).toThrow('is not a valid 32-bit integer');
  });

  it('rejects values outside the 32-bit range', () => {
    expect(() => toInt32('code', 2147483648)).toThrow('is out of the 32-bit integer range');
    expect(() => toInt32('code', -2147483649)).toThrow('is out of the 32-bit integer range');
    expect(() => toInt32('code', '99999999999')).toThrow('is out of the 32-bit integer range');
  });

  it('rejects the strings parseInt would silently truncate', () => {
    for (const bad of ['42abc', '', ' ', 'abc', '1e3', '0x1f']) {
      expect(() => toInt32('code', bad)).toThrow('is not a valid 32-bit integer');
    }
  });

  it('rejects a non-finite number', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(() => toInt32('code', bad)).toThrow('is not a valid 32-bit integer');
    }
  });
});

describe('toDouble', () => {
  it('accepts integers, fractions and exponent notation', () => {
    expect(toDouble('v', 1.5).value).toBe(1.5);
    expect(toDouble('v', '1.5').value).toBe(1.5);
    expect(toDouble('v', '  -2.5e3  ').value).toBe(-2500);
    expect(toDouble('v', '0').value).toBe(0);
  });

  it('accepts a literal NaN, in either case, because that IS a double', () => {
    expect(Number.isNaN(toDouble('v', 'NaN').value)).toBe(true);
    expect(Number.isNaN(toDouble('v', 'nan').value)).toBe(true);
    expect(Number.isNaN(toDouble('v', Number.NaN).value)).toBe(true);
  });

  it('rejects empty text, which Number() would turn into 0', () => {
    expect(() => toDouble('price', '')).toThrow('price: "" is not a valid number');
    expect(() => toDouble('price', '   ')).toThrow('is not a valid number');
  });

  it('rejects text that is not a number at all', () => {
    for (const bad of ['abc', '1.5.9', '42abc']) {
      expect(() => toDouble('price', bad)).toThrow('is not a valid number');
    }
  });
});

describe('toDecimal128', () => {
  it('accepts a high-precision decimal without going through a double', () => {
    expect(toDecimal128('v', '0.1000000000000000000000000000000001').toString()).toBe(
      '0.1000000000000000000000000000000001'
    );
  });

  it('accepts a number by way of its decimal text', () => {
    expect(toDecimal128('v', 1.5).toString()).toBe('1.5');
  });

  it('trims surrounding whitespace', () => {
    expect(toDecimal128('v', '  2.25  ').toString()).toBe('2.25');
  });

  it('rejects text Decimal128 cannot parse', () => {
    for (const bad of ['abc', '', '1.5.9', '42abc']) {
      expect(() => toDecimal128('total', bad)).toThrow('is not a valid Decimal128');
    }
  });

  it('names the label and the offending value in the message', () => {
    expect(() => toDecimal128('invoice.total', 'abc')).toThrow(
      'invoice.total: "abc" is not a valid Decimal128'
    );
  });
});
