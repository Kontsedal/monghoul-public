/**
 * How a chart reads one value: the Extended JSON unwrap, the dot-path read and the number read
 * that the result profile shares with the chart.
 */
import { describe, expect, it } from 'bun:test';
import {
  envelopeToNumber,
  extractRawValue,
  getNumberAtPath,
  getValueAtPath,
  isExtendedJsonWrapper,
  walkPath
} from '@shared/chart/chartValueRead';

describe('isExtendedJsonWrapper', () => {
  it('accepts an object with one key that starts with $', () => {
    expect(isExtendedJsonWrapper({ $date: '2026-01-01T00:00:00Z' })).toBe(true);
    expect(isExtendedJsonWrapper({ $numberDecimal: '1.5' })).toBe(true);
  });

  it('refuses two keys, a plain key, an array, null and a scalar', () => {
    expect(isExtendedJsonWrapper({ $date: 'x', other: 1 })).toBe(false);
    expect(isExtendedJsonWrapper({ date: 'x' })).toBe(false);
    expect(isExtendedJsonWrapper([{ $date: 'x' }])).toBe(false);
    expect(isExtendedJsonWrapper(null)).toBe(false);
    expect(isExtendedJsonWrapper('$date')).toBe(false);
  });
});

describe('extractRawValue', () => {
  it('gives the ISO text of a $date in either shape', () => {
    expect(extractRawValue({ $date: '2026-03-01T10:00:00Z' })).toBe('2026-03-01T10:00:00Z');
    expect(extractRawValue({ $date: { $numberLong: '0' } })).toBe('1970-01-01T00:00:00.000Z');
  });

  it('gives the digits of a $date whose milliseconds are no date, where toISOString throws', () => {
    expect(extractRawValue({ $date: { $numberLong: '9e99' } })).toBe('9e99');
  });

  it('gives the inner value of another wrapper, through nested wrappers', () => {
    expect(extractRawValue({ $numberDecimal: '284.90' })).toBe('284.90');
    expect(extractRawValue({ $oid: '65a1b2c3d4e5f60718293a4b' })).toBe('65a1b2c3d4e5f60718293a4b');
    expect(extractRawValue({ $outer: { $inner: 7 } })).toBe(7);
  });

  it('gives any other value as it is', () => {
    const plain = { a: 1 };
    expect(extractRawValue(plain)).toBe(plain);
    expect(extractRawValue('text')).toBe('text');
    expect(extractRawValue(null)).toBeNull();
    expect(extractRawValue(undefined)).toBeUndefined();
  });
});

describe('walkPath and getValueAtPath', () => {
  const doc = { a: { b: { $numberLong: '12' }, list: [{ c: 3 }] }, n: null };

  it('reads a dotted path, not unwrapped and unwrapped', () => {
    expect(walkPath(doc, 'a.b')).toEqual({ $numberLong: '12' });
    expect(getValueAtPath(doc, 'a.b')).toBe('12');
  });

  it('reads an array index as the chart does', () => {
    expect(walkPath(doc, 'a.list.0.c')).toBe(3);
  });

  it('gives undefined for a missing step, a null step and a scalar root', () => {
    expect(walkPath(doc, 'a.x.y')).toBeUndefined();
    expect(walkPath(doc, 'n.x')).toBeUndefined();
    expect(walkPath(5, 'a')).toBeUndefined();
  });
});

describe('envelopeToNumber and getNumberAtPath', () => {
  it('reads a plain finite number', () => {
    expect(envelopeToNumber(4.5)).toBe(4.5);
    expect(envelopeToNumber(Number.NaN)).toBeUndefined();
    expect(envelopeToNumber(Number.POSITIVE_INFINITY)).toBeUndefined();
  });

  it('reads each numeric wrapper', () => {
    expect(envelopeToNumber({ $numberLong: '9007199254740993' })).toBe(9007199254740992);
    expect(envelopeToNumber({ $numberDecimal: '284.90' })).toBe(284.9);
    expect(envelopeToNumber({ $numberInt: '7' })).toBe(7);
    expect(envelopeToNumber({ $numberDouble: '1.5' })).toBe(1.5);
  });

  it('reads no number from a non-finite double, a text, a date or another wrapper', () => {
    expect(envelopeToNumber({ $numberDouble: 'NaN' })).toBeUndefined();
    expect(envelopeToNumber({ $numberDouble: 'Infinity' })).toBeUndefined();
    expect(envelopeToNumber('12')).toBeUndefined();
    expect(envelopeToNumber({ $date: '2026-01-01T00:00:00Z' })).toBeUndefined();
    expect(envelopeToNumber({ $oid: '65a1b2c3d4e5f60718293a4b' })).toBeUndefined();
  });

  it('reads the number at a path', () => {
    expect(getNumberAtPath({ price: { $numberDecimal: '3.25' } }, 'price')).toBe(3.25);
    expect(getNumberAtPath({ price: '3.25' }, 'price')).toBeUndefined();
  });
});
