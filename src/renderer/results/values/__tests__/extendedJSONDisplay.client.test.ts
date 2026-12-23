import { describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/theme', () => ({
  getMongoTypeColorCSS: (type: string) => `var(--color-mongo-type-${type})`
}));

import {
  getDocumentPreview,
  getExtendedJSONType,
  getRawValue,
  getTypeName,
  isExpandable
} from '@renderer/results/values/extendedJSONDisplay';

describe('getExtendedJSONType', () => {
  it('returns ObjectId for $oid', () => {
    expect(getExtendedJSONType({ $oid: 'abc' })).toBe('ObjectId');
  });

  it('returns Date for $date', () => {
    expect(getExtendedJSONType({ $date: '2024-01-01T00:00:00Z' })).toBe('Date');
  });

  it('returns Long for $numberLong', () => {
    expect(getExtendedJSONType({ $numberLong: '123' })).toBe('Long');
  });

  it('returns Decimal128 for $numberDecimal', () => {
    expect(getExtendedJSONType({ $numberDecimal: '1.5' })).toBe('Decimal128');
  });

  it('returns Int32 for $numberInt', () => {
    expect(getExtendedJSONType({ $numberInt: '5' })).toBe('Int32');
  });

  it('returns Double for $numberDouble', () => {
    expect(getExtendedJSONType({ $numberDouble: '3.14' })).toBe('Double');
  });

  it('returns Binary for $binary', () => {
    expect(getExtendedJSONType({ $binary: { base64: 'dGVzdA==', subType: '00' } })).toBe('Binary');
  });

  it('returns Timestamp for $timestamp', () => {
    expect(getExtendedJSONType({ $timestamp: { t: 1, i: 1 } })).toBe('Timestamp');
  });

  it('returns RegExp for $regex', () => {
    expect(getExtendedJSONType({ $regex: 'pattern' })).toBe('RegExp');
  });

  // The v2 spelling, and the only one a real result carries.
  it('returns RegExp for $regularExpression', () => {
    expect(getExtendedJSONType({ $regularExpression: { pattern: '^a', options: 'i' } })).toBe(
      'RegExp'
    );
  });

  it('returns MinKey for $minKey', () => {
    expect(getExtendedJSONType({ $minKey: 1 })).toBe('MinKey');
  });

  it('returns MaxKey for $maxKey', () => {
    expect(getExtendedJSONType({ $maxKey: 1 })).toBe('MaxKey');
  });

  it('returns Code for $code', () => {
    expect(getExtendedJSONType({ $code: 'function() {}' })).toBe('Code');
  });

  it('returns Symbol for $symbol', () => {
    expect(getExtendedJSONType({ $symbol: 'sym' })).toBe('Symbol');
  });

  it('returns DBRef for $ref', () => {
    expect(getExtendedJSONType({ $ref: 'coll' })).toBe('DBRef');
  });

  it('returns Undefined for $undefined', () => {
    expect(getExtendedJSONType({ $undefined: true })).toBe('Undefined');
  });

  it('returns null for regular objects', () => {
    expect(getExtendedJSONType({ name: 'Alice' })).toBeNull();
  });

  it('returns null for objects with multiple keys', () => {
    expect(getExtendedJSONType({ $oid: 'x', extra: true })).toBeNull();
  });
});

describe('getTypeName', () => {
  it('returns Null for null', () => {
    expect(getTypeName(null)).toBe('Null');
  });

  it('returns Undefined for undefined', () => {
    expect(getTypeName(undefined)).toBe('Undefined');
  });

  it('returns String for strings', () => {
    expect(getTypeName('hello')).toBe('String');
  });

  it('returns Number for numbers', () => {
    expect(getTypeName(42)).toBe('Number');
  });

  it('returns Boolean for booleans', () => {
    expect(getTypeName(true)).toBe('Boolean');
  });

  it('returns Array for arrays', () => {
    expect(getTypeName([1, 2, 3])).toBe('Array');
  });

  it('returns Object for plain objects', () => {
    expect(getTypeName({ name: 'Alice' })).toBe('Object');
  });

  it('returns ObjectId for $oid extended JSON', () => {
    expect(getTypeName({ $oid: 'abc' })).toBe('ObjectId');
  });

  it('returns Date for $date extended JSON', () => {
    expect(getTypeName({ $date: '2024-01-01T00:00:00Z' })).toBe('Date');
  });
});

describe('isExpandable', () => {
  it('returns false for extended JSON types', () => {
    expect(isExpandable({ $oid: 'x' })).toBe(false);
  });

  it('returns true for arrays', () => {
    expect(isExpandable([1, 2])).toBe(true);
  });

  it('returns true for regular objects', () => {
    expect(isExpandable({ name: 'Alice' })).toBe(true);
  });

  it('returns false for null', () => {
    expect(isExpandable(null)).toBe(false);
  });

  it('returns false for primitives', () => {
    expect(isExpandable('hello')).toBe(false);
    expect(isExpandable(42)).toBe(false);
    expect(isExpandable(true)).toBe(false);
  });
});

describe('getRawValue', () => {
  it('returns "null" for null', () => {
    expect(getRawValue(null)).toBe('null');
  });

  it('returns "undefined" for undefined', () => {
    expect(getRawValue(undefined)).toBe('undefined');
  });

  it('returns string value for $oid', () => {
    expect(getRawValue({ $oid: '507f1f77bcf86cd799439011' })).toBe('507f1f77bcf86cd799439011');
  });

  it('returns date string for $date', () => {
    // getRawValue normalizes $date via resolveDateAbsolute → canonical ISO (toISOString).
    expect(getRawValue({ $date: '2024-01-01T00:00:00Z' })).toBe('2024-01-01T00:00:00.000Z');
  });

  it('returns /pattern/ for $regex', () => {
    expect(getRawValue({ $regex: 'abc.*def' })).toBe('/abc.*def/');
  });

  it('returns /pattern/options for $regularExpression', () => {
    expect(getRawValue({ $regularExpression: { pattern: 'abc.*def', options: 'im' } })).toBe(
      '/abc.*def/im'
    );
  });

  it('returns [Binary] for $binary', () => {
    expect(getRawValue({ $binary: { base64: 'dGVzdA==', subType: '00' } })).toBe('[Binary]');
  });

  it('returns Timestamp(t, i) for $timestamp', () => {
    expect(getRawValue({ $timestamp: { t: 1704067200, i: 1 } })).toBe('Timestamp(1704067200, 1)');
  });

  it('returns MinKey for $minKey', () => {
    expect(getRawValue({ $minKey: 1 })).toBe('MinKey');
  });

  it('returns MaxKey for $maxKey', () => {
    expect(getRawValue({ $maxKey: 1 })).toBe('MaxKey');
  });

  it('returns [Code] for $code', () => {
    expect(getRawValue({ $code: 'function() { return 1; }' })).toBe('[Code]');
  });

  it('returns [DBRef] for $ref', () => {
    expect(getRawValue({ $ref: 'users' })).toBe('[DBRef]');
  });

  it('returns JSON string for arrays and objects', () => {
    expect(getRawValue([1, 2, 3])).toBe(JSON.stringify([1, 2, 3], null, 2));
    expect(getRawValue({ name: 'Alice' })).toBe(JSON.stringify({ name: 'Alice' }, null, 2));
  });

  it('returns string for primitives', () => {
    expect(getRawValue('hello')).toBe('hello');
    expect(getRawValue(42)).toBe('42');
    expect(getRawValue(true)).toBe('true');
  });
});

describe('getDocumentPreview', () => {
  it('returns key-value pairs joined with middle dot', () => {
    const doc = { name: 'Alice', age: 30 };
    expect(getDocumentPreview(doc)).toBe('name: Alice \u00b7 age: 30');
  });

  it('skips _id field', () => {
    const doc = { _id: { $oid: 'abc' }, name: 'Alice' };
    expect(getDocumentPreview(doc)).toBe('name: Alice');
  });

  it('skips createdAt, updatedAt, and __v fields', () => {
    const doc = {
      createdAt: '2024-01-01',
      updatedAt: '2024-06-01',
      __v: 0,
      name: 'Alice'
    };
    expect(getDocumentPreview(doc)).toBe('name: Alice');
  });

  it('skips ObjectId values', () => {
    const doc = { userId: { $oid: '507f1f77bcf86cd799439011' }, name: 'Alice' };
    expect(getDocumentPreview(doc)).toBe('name: Alice');
  });

  it('truncates long values to 22 chars + "..."', () => {
    const doc = { bio: 'This is a very long biography that exceeds the limit' };
    const preview = getDocumentPreview(doc);
    expect(preview).toBe('bio: This is a very long bi...');
  });

  it('shows array length as [N]', () => {
    const doc = { tags: ['a', 'b', 'c'] };
    expect(getDocumentPreview(doc)).toBe('tags: [3]');
  });

  it('respects maxLength parameter', () => {
    const doc = { name: 'Alice', email: 'alice@example.com', city: 'Wonderland' };
    const preview = getDocumentPreview(doc, 30);
    // Should stop adding parts once the preview exceeds maxLength
    expect(preview.length).toBeLessThanOrEqual(30);
  });

  it('returns empty string for document with only skipped fields', () => {
    const doc = { _id: { $oid: 'abc' }, createdAt: '2024-01-01', updatedAt: '2024-06-01' };
    expect(getDocumentPreview(doc)).toBe('');
  });
});
