import {
  extractBooleanValue,
  extractExtendedJSONValue,
  extractNumericValue,
  extractRawValue,
  extractStringValue,
  isExtendedJSONType,
  toExtendedJSON
} from '@renderer/results/values/extendedJSON';
import { describe, expect, it } from 'vitest';

describe('isExtendedJSONType', () => {
  it('returns true for $oid', () => {
    expect(isExtendedJSONType({ $oid: 'abc' })).toBe(true);
  });

  it('returns true for $date', () => {
    expect(isExtendedJSONType({ $date: '2024-01-01' })).toBe(true);
  });

  it('returns true for $numberLong', () => {
    expect(isExtendedJSONType({ $numberLong: '123' })).toBe(true);
  });

  it('returns false for regular object', () => {
    expect(isExtendedJSONType({ name: 'test' })).toBe(false);
  });

  it('returns false for multi-key object', () => {
    expect(isExtendedJSONType({ $oid: 'abc', extra: true })).toBe(false);
  });

  it('returns false for null/undefined/array', () => {
    expect(isExtendedJSONType(null)).toBe(false);
    expect(isExtendedJSONType(undefined)).toBe(false);
    expect(isExtendedJSONType(['$oid'])).toBe(false);
  });
});

describe('extractExtendedJSONValue', () => {
  it('extracts $oid value', () => {
    expect(extractExtendedJSONValue({ $oid: 'abc123' })).toBe('abc123');
  });

  it('extracts nested $date.$numberLong', () => {
    const result = extractExtendedJSONValue({ $date: { $numberLong: '1704067200000' } });
    expect(result).toBe('1704067200000');
  });

  it('returns non-extended objects as-is', () => {
    const obj = { name: 'test' };
    expect(extractExtendedJSONValue(obj)).toBe(obj);
  });
});

describe('extractRawValue', () => {
  it('returns null/undefined as-is', () => {
    expect(extractRawValue(null)).toBeNull();
    expect(extractRawValue(undefined)).toBeUndefined();
  });

  it('extracts extended JSON leaf', () => {
    expect(extractRawValue({ $oid: 'abc' })).toBe('abc');
  });

  it('returns primitives as-is', () => {
    expect(extractRawValue(42)).toBe(42);
    expect(extractRawValue('hello')).toBe('hello');
  });
});

describe('extractNumericValue', () => {
  it('extracts plain number', () => {
    expect(extractNumericValue(42)).toBe(42);
  });

  it('extracts $numberLong', () => {
    expect(extractNumericValue({ $numberLong: '999' })).toBe(999);
  });

  it('extracts numeric string', () => {
    expect(extractNumericValue('3.14')).toBe(3.14);
  });

  it('returns undefined for non-numeric', () => {
    expect(extractNumericValue('abc')).toBeUndefined();
    expect(extractNumericValue(null)).toBeUndefined();
  });
});

describe('extractStringValue', () => {
  it('extracts plain string', () => {
    expect(extractStringValue('hello')).toBe('hello');
  });

  it('converts number to string', () => {
    expect(extractStringValue(42)).toBe('42');
  });

  it('returns undefined for objects', () => {
    expect(extractStringValue({ name: 'test' })).toBeUndefined();
  });
});

describe('extractBooleanValue', () => {
  it('returns true for truthy', () => {
    expect(extractBooleanValue(true)).toBe(true);
    expect(extractBooleanValue(1)).toBe(true);
    expect(extractBooleanValue('yes')).toBe(true);
  });

  it('returns false for falsy', () => {
    expect(extractBooleanValue(false)).toBe(false);
    expect(extractBooleanValue(null)).toBe(false);
    expect(extractBooleanValue(0)).toBe(false);
  });
});

describe('toExtendedJSON', () => {
  it('converts int32', () => {
    expect(toExtendedJSON(42, 'int32')).toEqual({ $numberInt: '42' });
  });

  it('converts long', () => {
    expect(toExtendedJSON(123, 'long')).toEqual({ $numberLong: '123' });
  });

  it('converts objectId', () => {
    expect(toExtendedJSON('abc', 'objectId')).toEqual({ $oid: 'abc' });
  });

  it('converts date', () => {
    expect(toExtendedJSON('2024-01-01', 'date')).toEqual({ $date: '2024-01-01' });
  });

  it('passes through string type as raw', () => {
    expect(toExtendedJSON('hello', 'string')).toBe('hello');
  });

  it('passes through boolean as raw', () => {
    expect(toExtendedJSON(true, 'boolean')).toBe(true);
  });
});
