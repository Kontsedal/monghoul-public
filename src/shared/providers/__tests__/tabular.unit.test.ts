import { describe, expect, it } from 'bun:test';
import { base64ByteCount, redisBytesCut } from '@shared/providers/redis/redisReply';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import type { NativeResultPayload } from '@shared/providers/resultEnvelope';
import * as sql from '@shared/providers/sql/sqlResult';
import * as tabular from '@shared/providers/tabular';

/**
 * The tabular types: `sql/sqlResult.ts` re-exports the same functions from `tabular.ts`, so
 * importers keep working, a signature reads as before, and the Redis reply's byte strings know
 * their cut by their base64 length.
 */

const columns: tabular.SqlColumn[] = [
  {
    id: 'c0',
    ordinal: 0,
    name: 'id',
    typeOid: 23,
    typeName: 'int4',
    format: 'postgres-text',
    category: 'integer',
    source: { relationOid: '16384', attributeNumber: 1 }
  },
  {
    id: 'c1',
    ordinal: 1,
    name: 'n',
    typeName: 'UInt64',
    format: 'clickhouse-json',
    category: 'integer'
  }
];

describe('the tabular types moved to tabular.ts', () => {
  it('sqlResult.ts re-exports the same functions', () => {
    expect(sql.columnSignature).toBe(tabular.columnSignature);
    expect(sql.columnSignatureKey).toBe(tabular.columnSignatureKey);
    expect(sql.isBytesCell).toBe(tabular.isBytesCell);
    expect(sql.isCutCell).toBe(tabular.isCutCell);
    expect(sql.sqlValueBytes).toBe(tabular.sqlValueBytes);
  });

  it('a signature and its key read as they did before the move', () => {
    expect(tabular.columnSignature(columns)).toBe('[["id",23,"16384",1],["n","UInt64",null,null]]');
    expect(tabular.columnSignatureKey(columns)).toBe(tabular.columnSignatureKey([...columns]));
    expect(tabular.columnSignatureKey(columns)).toMatch(/^[0-9a-f]{16}$/);
  });

  it('a bytes cell is cut when its hex is shorter than the value', () => {
    expect(tabular.isCutCell({ kind: 'bytes', hex: 'ff00', originalBytes: 2 })).toBe(false);
    expect(tabular.isCutCell({ kind: 'bytes', hex: 'ff', originalBytes: 2 })).toBe(true);
    expect(tabular.isBytesCell('\\xff')).toBe(false);
  });
});

describe('the Redis reply as JSON', () => {
  it('counts the bytes of base64, with one and two padding characters', () => {
    expect(base64ByteCount('')).toBe(0);
    expect(base64ByteCount(Buffer.from('a').toString('base64'))).toBe(1);
    expect(base64ByteCount(Buffer.from('ab').toString('base64'))).toBe(2);
    expect(base64ByteCount(Buffer.from('abc').toString('base64'))).toBe(3);
    expect(base64ByteCount(Buffer.from([0, 255, 1, 2]).toString('base64'))).toBe(4);
  });

  it('a byte string is cut when its base64 holds fewer bytes than its size', () => {
    const start = Buffer.from('hello').toString('base64');
    expect(redisBytesCut({ base64: start, size: 5 })).toBe(false);
    expect(redisBytesCut({ base64: start, size: 1_100_000 })).toBe(true);
    expect(redisBytesCut({ base64: '', size: 0 })).toBe(false);
  });

  it('a Redis result is a native payload, told apart by its provider', () => {
    const result: RedisResult = {
      version: 1,
      providerId: 'redis',
      operationId: 'op-1',
      requestDigest: 'd',
      status: 'success',
      executedAt: '2026-10-31T00:00:00.000Z',
      executionTimeMs: 1,
      connectionTimeMs: 0,
      database: '0',
      commandClass: 'read',
      reply: { kind: 'integer', text: '9007199254740993' },
      completeness: { complete: true, reason: 'complete' }
    };
    const payload: NativeResultPayload = result;
    expect(payload.providerId).toBe('redis');
  });
});
