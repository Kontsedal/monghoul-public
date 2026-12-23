import {
  formatInlineJSON,
  getDocumentPreview,
  getExtendedJSONType,
  getRawValue,
  getTypeName,
  isExpandable
} from '@renderer/results/values/extendedJSONDisplay';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

describe('getTypeName', () => {
  it('returns Null for null', () => expect(getTypeName(null)).toBe('Null'));
  it('returns Undefined for undefined', () => expect(getTypeName(undefined)).toBe('Undefined'));
  it('returns String for string', () => expect(getTypeName('hello')).toBe('String'));
  it('returns Number for number', () => expect(getTypeName(42)).toBe('Number'));
  it('returns Boolean for boolean', () => expect(getTypeName(true)).toBe('Boolean'));
  it('returns Array for array', () => expect(getTypeName([1, 2])).toBe('Array'));
  it('returns Object for plain object', () => expect(getTypeName({ a: 1 })).toBe('Object'));
  it('returns ObjectId for $oid', () => expect(getTypeName({ $oid: 'abc' })).toBe('ObjectId'));
  it('returns Date for $date', () => expect(getTypeName({ $date: '2024-01-01' })).toBe('Date'));
  it('returns Long for $numberLong', () => expect(getTypeName({ $numberLong: '99' })).toBe('Long'));
});

describe('isExpandable', () => {
  it('returns true for arrays', () => expect(isExpandable([1, 2])).toBe(true));
  it('returns true for plain objects', () => expect(isExpandable({ a: 1 })).toBe(true));
  it('returns false for Extended JSON types', () =>
    expect(isExpandable({ $oid: 'abc' })).toBe(false));
  it('returns false for null', () => expect(isExpandable(null)).toBe(false));
  it('returns false for primitives', () => expect(isExpandable('hello')).toBe(false));
});

describe('getExtendedJSONType', () => {
  it('returns ObjectId for $oid', () =>
    expect(getExtendedJSONType({ $oid: 'abc' })).toBe('ObjectId'));
  it('returns null for non-extended', () =>
    expect(getExtendedJSONType({ name: 'test' })).toBeNull());
  it('returns null for non-object', () => expect(getExtendedJSONType('string' as any)).toBeNull());
});

describe('getRawValue', () => {
  it('returns "null" for null', () => expect(getRawValue(null)).toBe('null'));
  it('returns $oid value', () => expect(getRawValue({ $oid: 'abc123' })).toBe('abc123'));
  it('returns string as-is', () => expect(getRawValue('hello')).toBe('hello'));
  it('returns number as string', () => expect(getRawValue(42)).toBe('42'));
  it('returns JSON for arrays', () => {
    const result = getRawValue([1, 2, 3]);
    expect(result).toContain('[');
  });
  it('returns JSON for objects', () => {
    const result = getRawValue({ name: 'test' });
    expect(result).toContain('name');
  });
});

describe('getDocumentPreview', () => {
  it('generates preview from document fields', () => {
    const doc = { _id: { $oid: 'abc' }, name: 'Alice', age: 30 };
    const preview = getDocumentPreview(doc);
    expect(preview).toContain('name');
    expect(preview).toContain('Alice');
  });

  it('skips _id and metadata fields', () => {
    const doc = { _id: { $oid: 'abc' }, createdAt: '2024-01-01', name: 'Test' };
    const preview = getDocumentPreview(doc);
    expect(preview).not.toContain('_id');
    expect(preview).not.toContain('createdAt');
    expect(preview).toContain('name');
  });

  it('truncates long values', () => {
    const doc = { description: 'A'.repeat(100) };
    const preview = getDocumentPreview(doc);
    expect(preview.length).toBeLessThan(120);
  });

  it('respects maxLength', () => {
    const doc = { a: 'xxx', b: 'yyy', c: 'zzz', d: 'www', e: 'vvv' };
    const preview = getDocumentPreview(doc, 20);
    expect(preview.length).toBeLessThanOrEqual(25); // some slack for last field
  });
});

describe('formatInlineJSON', () => {
  it('renders simple object', () => {
    const { container } = render(formatInlineJSON({ name: 'Alice', age: 30 }));
    const text = container.textContent || '';
    expect(text).toContain('name');
    expect(text).toContain('Alice');
    expect(text).toContain('30');
    expect(text).toContain('{');
    expect(text).toContain('}');
  });

  it('renders array', () => {
    const { container } = render(formatInlineJSON([1, 2, 3]));
    const text = container.textContent || '';
    expect(text).toContain('[');
    expect(text).toContain('1');
    expect(text).toContain('2');
    expect(text).toContain('3');
    expect(text).toContain(']');
  });

  it('renders empty object', () => {
    const { container } = render(formatInlineJSON({}));
    expect(container.textContent).toContain('{}');
  });

  it('renders empty array', () => {
    const { container } = render(formatInlineJSON([]));
    expect(container.textContent).toContain('[]');
  });

  it('truncates with ellipsis when over budget', () => {
    const bigObj: Record<string, string> = {};
    for (let i = 0; i < 20; i++) bigObj[`field${i}`] = `value${i}`;
    const { container } = render(formatInlineJSON(bigObj, 50));
    const text = container.textContent || '';
    expect(text).toContain('…');
  });

  it('shows count when truncated', () => {
    const bigObj: Record<string, string> = {};
    for (let i = 0; i < 10; i++) bigObj[`field${i}`] = `value${i}`;
    const { container } = render(formatInlineJSON(bigObj, 30));
    const text = container.textContent || '';
    expect(text).toContain('(10)');
  });

  it('renders Extended JSON types', () => {
    const doc = { _id: { $oid: 'abc123def456abc123def456' }, name: 'test' };
    const { container } = render(formatInlineJSON(doc));
    const text = container.textContent || '';
    expect(text).toContain('abc123def456abc123def456');
  });

  it('handles nested objects', () => {
    const doc = { address: { city: 'NYC' } };
    const { container } = render(formatInlineJSON(doc, 200));
    const text = container.textContent || '';
    expect(text).toContain('city');
    expect(text).toContain('NYC');
  });
});
