import { decodeTreeId, encodeTreeId } from '@renderer/utils/treeIds';
import { describe, expect, it } from 'vitest';

describe('encodeTreeId', () => {
  it('encodes single part', () => {
    const id = encodeTreeId('connection', 'conn1');
    expect(id).toBe('connection:conn1');
  });

  it('encodes multiple parts with separator', () => {
    const id = encodeTreeId('collection', 'conn1', 'testdb', 'users');
    expect(id.startsWith('collection:')).toBe(true);
    // Should decode back correctly
    const parts = decodeTreeId(id, 'collection');
    expect(parts).toEqual(['conn1', 'testdb', 'users']);
  });

  it('preserves special characters in parts', () => {
    const id = encodeTreeId('db', 'conn:with:colons', 'db.with.dots');
    const parts = decodeTreeId(id, 'db');
    expect(parts).toEqual(['conn:with:colons', 'db.with.dots']);
  });
});

describe('decodeTreeId', () => {
  it('decodes connection id', () => {
    const id = encodeTreeId('connection', 'my-conn');
    expect(decodeTreeId(id, 'connection')).toEqual(['my-conn']);
  });

  it('decodes db id', () => {
    const id = encodeTreeId('db', 'conn1', 'mydb');
    expect(decodeTreeId(id, 'db')).toEqual(['conn1', 'mydb']);
  });

  it('decodes collection id', () => {
    const id = encodeTreeId('collection', 'c', 'd', 'col');
    expect(decodeTreeId(id, 'collection')).toEqual(['c', 'd', 'col']);
  });

  it('returns empty array for wrong type prefix', () => {
    const id = encodeTreeId('connection', 'conn1');
    expect(decodeTreeId(id, 'db')).toEqual([]);
  });

  it('round-trips correctly', () => {
    const parts = ['conn-123', 'test_db', 'my.collection'];
    const id = encodeTreeId('collection', ...parts);
    expect(decodeTreeId(id, 'collection')).toEqual(parts);
  });
});
