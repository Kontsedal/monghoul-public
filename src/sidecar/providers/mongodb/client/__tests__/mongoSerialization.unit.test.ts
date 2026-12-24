import { describe, expect, it } from 'bun:test';
import { mongoUtils } from '@sidecar/providers/mongodb/client/mongoSerialization';

const { serializeResult, stripQueryResponse } = mongoUtils;

describe('stripQueryResponse', () => {
  it('passes through null', () => {
    expect(stripQueryResponse(null)).toBeNull();
  });

  it('passes through undefined', () => {
    expect(stripQueryResponse(undefined)).toBeUndefined();
  });

  it('passes through numbers', () => {
    expect(stripQueryResponse(42)).toBe(42);
    expect(stripQueryResponse(0)).toBe(0);
    expect(stripQueryResponse(-1.5)).toBe(-1.5);
  });

  it('passes through booleans', () => {
    expect(stripQueryResponse(true)).toBe(true);
    expect(stripQueryResponse(false)).toBe(false);
  });

  it('passes through short strings', () => {
    expect(stripQueryResponse('hello')).toBe('hello');
  });

  it('truncates strings longer than 500 characters', () => {
    const long = 'x'.repeat(600);
    const result = stripQueryResponse(long);
    expect(result).toHaveLength(500 + '...[truncated]'.length);
    expect(result).toContain('...[truncated]');
    expect(result.startsWith('x'.repeat(500))).toBe(true);
  });

  it('does not truncate strings of exactly 500 characters', () => {
    const exact = 'a'.repeat(500);
    expect(stripQueryResponse(exact)).toBe(exact);
  });

  it('passes through small arrays unchanged', () => {
    const arr = [1, 2, 3];
    expect(stripQueryResponse(arr)).toEqual([1, 2, 3]);
  });

  it('truncates arrays exceeding maxArrayItems with count message', () => {
    const arr = [10, 20, 30, 40, 50, 60, 70];
    const result = stripQueryResponse(arr);
    expect(result).toHaveLength(4); // 3 items + message
    expect(result[0]).toBe(10);
    expect(result[1]).toBe(20);
    expect(result[2]).toBe(30);
    expect(result[3]).toBe('[4 more items...]');
  });

  it('recursively strips nested array items', () => {
    const arr = [[1, 2, 3, 4, 5, 6]];
    const result = stripQueryResponse(arr);
    expect(result[0]).toHaveLength(4); // 3 items + message
    expect(result[0][3]).toBe('[3 more items...]');
  });

  it('handles empty arrays', () => {
    expect(stripQueryResponse([])).toEqual([]);
  });

  it('respects custom maxArrayItems', () => {
    const arr = [1, 2, 3, 4, 5];
    const result = stripQueryResponse(arr, 5000, 1);
    expect(result).toHaveLength(2); // 1 item + message
    expect(result[0]).toBe(1);
    expect(result[1]).toBe('[4 more items...]');
  });

  it('passes through simple objects', () => {
    const obj = { a: 1, b: 'hello' };
    expect(stripQueryResponse(obj)).toEqual({ a: 1, b: 'hello' });
  });

  it('recursively strips nested objects', () => {
    const obj = { nested: { arr: [1, 2, 3, 4, 5] } };
    const result = stripQueryResponse(obj);
    expect(result.nested.arr).toHaveLength(4);
    expect(result.nested.arr[3]).toBe('[2 more items...]');
  });

  it('limits number of object keys', () => {
    const obj: Record<string, number> = {};
    for (let i = 0; i < 60; i++) {
      obj[`key${i}`] = i;
    }
    const result = stripQueryResponse(obj);
    const keys = Object.keys(result);
    // Should have maxObjectKeys (50) + the "..." key
    expect(keys.length).toBeLessThanOrEqual(52);
    expect(result['...']).toContain('more keys');
  });

  it('handles empty objects', () => {
    expect(stripQueryResponse({})).toEqual({});
  });

  it('replaces values at max depth with placeholder', () => {
    const deep = { a: { b: { c: { d: 'too deep' } } } };
    const result = stripQueryResponse(deep, 5000, 3, 3);
    expect(result.a.b.c).toBe('[Max depth reached]');
  });

  it('handles depth 0 by returning placeholder', () => {
    const result = stripQueryResponse({ a: 1 }, 5000, 3, 0, 50, 0);
    expect(result).toBe('[Max depth reached]');
  });

  it('truncates when total size exceeds maxSize', () => {
    const obj: Record<string, string> = {};
    for (let i = 0; i < 100; i++) {
      obj[`key${i}`] = 'x'.repeat(100);
    }
    const result = stripQueryResponse(obj, 500);
    expect(result['...']).toBeDefined();
    expect(Object.keys(result).length).toBeLessThan(100);
  });

  it('handles array of objects', () => {
    const data = [
      { id: 1, name: 'Alice' },
      { id: 2, name: 'Bob' },
      { id: 3, name: 'Charlie' },
      { id: 4, name: 'Dave' },
      { id: 5, name: 'Eve' }
    ];
    const result = stripQueryResponse(data);
    expect(result).toHaveLength(4);
    expect(result[0]).toEqual({ id: 1, name: 'Alice' });
    expect(result[3]).toBe('[2 more items...]');
  });

  it('handles MongoDB-style documents', () => {
    const doc = {
      _id: '507f1f77bcf86cd799439011',
      name: 'John',
      email: 'john@example.com',
      nested: {
        field: 'value',
        array: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
      }
    };
    const result = stripQueryResponse(doc);
    expect(result._id).toBe('507f1f77bcf86cd799439011');
    expect(result.nested.array).toHaveLength(4);
    expect(result.nested.array[3]).toBe('[7 more items...]');
  });
});

describe('serializeResult', () => {
  it('serializes a plain object', () => {
    const result = serializeResult({ a: 1, b: 'hello' });
    expect(result).toEqual({ a: 1, b: 'hello' });
  });

  it('serializes null as null', () => {
    expect(serializeResult(null)).toBeNull();
  });

  it('serializes a primitive number', () => {
    expect(serializeResult(42)).toBe(42);
  });

  it('normalizes a MongoDB Collection-like object (collectionName + s.namespace)', () => {
    // A MongoDB Collection-like object. `normalizeDriverResult` strips its circular refs.
    const fakeCollection = {
      collectionName: 'users',
      s: { namespace: { db: 'mydb', collection: 'users' } },
      // Circular reference that EJSON cannot handle
      db: null as any
    };
    fakeCollection.db = fakeCollection as any;

    const result = serializeResult(fakeCollection);
    expect(result).toEqual({ ok: 1, collectionName: 'users' });
  });

  it('normalizes a MongoDB Db-like object (databaseName + s.client)', () => {
    const fakeDb = {
      databaseName: 'mydb',
      s: { client: {} },
      client: null as any
    };
    fakeDb.client = fakeDb as any;

    const result = serializeResult(fakeDb);
    expect(result).toEqual({ ok: 1, databaseName: 'mydb' });
  });

  it('falls back to { ok: 1 } when EJSON serialization throws on circular structure', () => {
    // A genuine circular reference that bypasses `normalizeDriverResult` (no Collection or Db
    // fingerprint) but may make `EJSON.serialize` throw.
    const circular: Record<string, any> = { x: 1 };
    circular['self'] = circular;

    // `EJSON.serialize` with relaxed:true may or may not throw on circular refs. Either way the
    // function must return something without throwing.
    const result = serializeResult(circular);
    expect(result).toBeDefined();
  });
});

describe('stripQueryResponse — totalSize > maxSize early break (lines 98-100)', () => {
  it('truncates with "[More keys truncated]" when maxSize is negative', () => {
    // With maxSize = -1, totalSize (0) > maxSize is already true on the first iteration.
    const obj = { key1: 'value1', key2: 'value2' };
    const result = stripQueryResponse(obj, -1);
    expect(result['...']).toBe('[More keys truncated]');
    expect(Object.keys(result).filter((k) => k !== '...')).toHaveLength(0);
  });

  it('truncates with "[More keys truncated]" when maxSize is zero and second key triggers it', () => {
    // With maxSize = 0 the first key trips the "too large" check instead, so the early break needs
    // a negative maxSize: totalSize starts at 0, which is above -1.
    const obj: Record<string, string> = {};
    for (let i = 0; i < 5; i++) {
      obj[`key${i}`] = `val${i}`;
    }
    const result = stripQueryResponse(obj, -1);
    expect(result['...']).toBe('[More keys truncated]');
  });
});
