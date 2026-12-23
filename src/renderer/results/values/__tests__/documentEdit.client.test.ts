import {
  convertToType,
  formatValueForInput,
  getPlaceholder,
  isNumericType,
  TYPE_CATEGORIES,
  TYPE_LABELS,
  validateValue
} from '@renderer/results/values/documentEdit';
import { describe, expect, it } from 'vitest';

// The `useDocumentEdit` hook is gone: its state machine lives in `resultViewer.controller.ts`
// and is tested in `resultViewer.controller.client.test.ts` ("Inline edit machine"). The suites below
// cover the pure functions that remained.

describe('isNumericType', () => {
  it('returns true for numeric types', () => {
    expect(isNumericType('int32')).toBe(true);
    expect(isNumericType('long')).toBe(true);
    expect(isNumericType('double')).toBe(true);
    expect(isNumericType('decimal128')).toBe(true);
  });

  it('returns false for non-numeric types', () => {
    expect(isNumericType('string')).toBe(false);
    expect(isNumericType('boolean')).toBe(false);
    expect(isNumericType('date')).toBe(false);
    expect(isNumericType('objectId')).toBe(false);
  });
});

describe('convertToType', () => {
  it('converts string input to int32', () => {
    expect(convertToType('42', 'int32')).toEqual({ value: 42 });
  });

  it('converts string input to double', () => {
    expect(convertToType('3.14', 'double')).toEqual({ value: 3.14 });
  });

  it('converts "true" to boolean', () => {
    expect(convertToType('true', 'boolean')).toEqual({ value: true });
  });

  it('converts "false" to boolean', () => {
    expect(convertToType('false', 'boolean')).toEqual({ value: false });
  });

  it('returns null for "null" type', () => {
    expect(convertToType('anything', 'null')).toEqual({ value: null });
  });

  it('returns string as-is for string type', () => {
    expect(convertToType('hello', 'string')).toEqual({ value: 'hello' });
  });

  it('passes through objectId as string', () => {
    expect(convertToType('507f1f77bcf86cd799439011', 'objectId')).toEqual({
      value: '507f1f77bcf86cd799439011'
    });
  });

  it('passes through date as ISO string', () => {
    const result = convertToType('2024-01-01T00:00:00Z', 'date');
    expect(result.value).toContain('2024-01-01');
  });
});

describe('validateValue', () => {
  it('validates int32 — accepts integers', () => {
    expect(validateValue(42, 'int32')).toBeNull();
  });

  it('validates int32 — rejects non-integer', () => {
    expect(validateValue(3.14, 'int32')).toBeTruthy();
  });

  it('validates int32 — rejects out of range', () => {
    expect(validateValue(3000000000, 'int32')).toBeTruthy();
  });

  it('validates double — accepts decimals', () => {
    expect(validateValue(3.14, 'double')).toBeNull();
  });

  it('validates double — rejects NaN', () => {
    expect(validateValue(Number.NaN, 'double')).toBeTruthy();
  });

  it('validates objectId — accepts 24-char hex', () => {
    expect(validateValue('507f1f77bcf86cd799439011', 'objectId')).toBeNull();
  });

  it('validates objectId — rejects short string', () => {
    expect(validateValue('abc', 'objectId')).toBeTruthy();
  });

  it('validates date — accepts ISO format', () => {
    expect(validateValue('2024-01-01T00:00:00Z', 'date')).toBeNull();
  });

  it('validates date — rejects invalid', () => {
    expect(validateValue('not-a-date', 'date')).toBeTruthy();
  });

  it('validates string — always valid', () => {
    expect(validateValue('anything', 'string')).toBeNull();
  });

  it('validates null — always valid', () => {
    expect(validateValue(null, 'null')).toBeNull();
  });
});

describe('formatValueForInput', () => {
  it('formats string', () => {
    expect(formatValueForInput('hello', 'string')).toBe('hello');
  });

  it('formats number', () => {
    expect(formatValueForInput(42, 'int32')).toBe('42');
  });

  it('formats boolean', () => {
    expect(formatValueForInput(true, 'boolean')).toBe('true');
  });

  it('formats null', () => {
    expect(formatValueForInput(null, 'null')).toBe('null');
  });
});

describe('getPlaceholder', () => {
  it('returns placeholder for common types', () => {
    expect(typeof getPlaceholder('string')).toBe('string');
    expect(typeof getPlaceholder('int32')).toBe('string');
    expect(typeof getPlaceholder('objectId')).toBe('string');
    expect(typeof getPlaceholder('date')).toBe('string');
  });
});

describe('TYPE_LABELS', () => {
  it('has labels for all types', () => {
    expect(TYPE_LABELS.string).toBeTruthy();
    expect(TYPE_LABELS.int32).toBeTruthy();
    expect(TYPE_LABELS.long).toBeTruthy();
    expect(TYPE_LABELS.double).toBeTruthy();
    expect(TYPE_LABELS.boolean).toBeTruthy();
    expect(TYPE_LABELS.null).toBeTruthy();
    expect(TYPE_LABELS.objectId).toBeTruthy();
    expect(TYPE_LABELS.date).toBeTruthy();
  });
});

describe('TYPE_CATEGORIES', () => {
  it('is a record of category arrays', () => {
    expect(typeof TYPE_CATEGORIES).toBe('object');
    const values = Object.values(TYPE_CATEGORIES);
    expect(values.length).toBeGreaterThan(0);
    for (const arr of values) {
      expect(Array.isArray(arr)).toBe(true);
    }
  });
});

describe('convertToType — edge cases', () => {
  it('converts empty string to int32 as 0', () => {
    expect(convertToType('', 'int32')).toEqual({ value: 0 });
  });

  it('returns error for NaN int32', () => {
    const result = convertToType('abc', 'int32');
    expect(result.error).toBeTruthy();
  });

  it('returns error for out-of-range int32', () => {
    const result = convertToType('3000000000', 'int32');
    expect(result.error).toContain('Int32 range');
  });

  it('converts to long type', () => {
    expect(convertToType('9999999', 'long')).toEqual({ value: '9999999' });
  });

  it('returns error for non-integer long', () => {
    const result = convertToType('3.14', 'long');
    expect(result.error).toBeTruthy();
  });

  it('converts empty string to long as 0', () => {
    expect(convertToType('', 'long')).toEqual({ value: 0 });
  });

  it('converts empty string to double as 0', () => {
    expect(convertToType('', 'double')).toEqual({ value: 0 });
  });

  it('returns error for NaN double', () => {
    const result = convertToType('abc', 'double');
    expect(result.error).toBeTruthy();
  });

  it('converts to decimal128 type', () => {
    expect(convertToType('123.456', 'decimal128')).toEqual({ value: '123.456' });
  });

  it('returns error for invalid decimal128', () => {
    const result = convertToType('abc', 'decimal128');
    expect(result.error).toBeTruthy();
  });

  it('converts empty string to decimal128 as "0"', () => {
    expect(convertToType('', 'decimal128')).toEqual({ value: '0' });
  });

  it('converts "1" to boolean true', () => {
    expect(convertToType('1', 'boolean')).toEqual({ value: true });
  });

  it('converts "yes" to boolean true', () => {
    expect(convertToType('yes', 'boolean')).toEqual({ value: true });
  });

  it('converts "0" to boolean false', () => {
    expect(convertToType('0', 'boolean')).toEqual({ value: false });
  });

  it('converts "no" to boolean false', () => {
    expect(convertToType('no', 'boolean')).toEqual({ value: false });
  });

  it('converts empty string to boolean false', () => {
    expect(convertToType('', 'boolean')).toEqual({ value: false });
  });

  it('returns error for empty date', () => {
    const result = convertToType('', 'date');
    expect(result.error).toBeTruthy();
  });

  it('returns error for invalid date', () => {
    const result = convertToType('not-a-date', 'date');
    expect(result.error).toBeTruthy();
  });

  it('returns error for empty objectId', () => {
    const result = convertToType('', 'objectId');
    expect(result.error).toBeTruthy();
  });

  it('returns error for invalid objectId format', () => {
    const result = convertToType('xyz', 'objectId');
    expect(result.error).toContain('24 hex');
  });

  it('normalizes objectId to lowercase', () => {
    expect(convertToType('507F1F77BCF86CD799439011', 'objectId')).toEqual({
      value: '507f1f77bcf86cd799439011'
    });
  });
});

describe('validateValue — edge cases', () => {
  it('validates long — accepts integer string', () => {
    expect(validateValue('12345', 'long')).toBeNull();
  });

  it('validates long — rejects non-integer', () => {
    expect(validateValue('3.14', 'long')).toBeTruthy();
  });

  it('validates decimal128 — accepts decimal', () => {
    expect(validateValue('123.456', 'decimal128')).toBeNull();
  });

  it('validates decimal128 — rejects letters', () => {
    expect(validateValue('abc', 'decimal128')).toBeTruthy();
  });

  it('validates empty objectId — returns error', () => {
    expect(validateValue('', 'objectId')).toBeTruthy();
  });

  it('validates int32 — accepts empty string', () => {
    expect(validateValue('', 'int32')).toBeNull();
  });

  it('validates long — accepts empty string', () => {
    expect(validateValue('', 'long')).toBeNull();
  });

  it('validates double — accepts empty string', () => {
    expect(validateValue('', 'double')).toBeNull();
  });

  it('validates decimal128 — accepts empty string', () => {
    expect(validateValue('', 'decimal128')).toBeNull();
  });

  it('validates boolean — always valid', () => {
    expect(validateValue('anything', 'boolean')).toBeNull();
  });
});

describe('formatValueForInput — edge cases', () => {
  it('formats null as empty string for non-null type', () => {
    expect(formatValueForInput(null, 'string')).toBe('');
  });

  it('formats date ISO string', () => {
    const result = formatValueForInput('2024-01-01T00:00:00.000Z', 'date');
    expect(result).toContain('2024-01-01');
  });

  it('formats objectId string as-is', () => {
    expect(formatValueForInput('507f1f77bcf86cd799439011', 'objectId')).toBe(
      '507f1f77bcf86cd799439011'
    );
  });

  it('formats undefined as empty string', () => {
    expect(formatValueForInput(undefined, 'string')).toBe('');
  });

  it('falls through for invalid date string', () => {
    const result = formatValueForInput('not-a-date', 'date');
    expect(result).toBe('not-a-date');
  });
});
