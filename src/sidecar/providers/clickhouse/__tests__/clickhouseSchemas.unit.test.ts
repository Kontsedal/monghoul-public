import { describe, expect, it } from 'bun:test';
import type { ClickhouseConfig } from '@shared/providers/clickhouse/clickhouseConfig';
import { SQL_SOURCE_BYTES } from '@shared/providers/sql/sqlLimits';
import { registerTestSqlProvider } from '@shared/providers/sql/sqlRequest';
import { clickhouseConfigSchema } from '@sidecar/providers/clickhouse/clickhouseConfigSchema';
import {
  clickhouseRequestSchema,
  sqlRequestSchemaFor
} from '@sidecar/providers/sql/run/sqlRequestSchema';
import { decodeSqlResult } from '@sidecar/providers/sql/run/sqlResultCodecs';
import {
  cellOf,
  neutralColumnSchemaOf,
  sqlResultSchemaOf
} from '@sidecar/providers/sql/run/sqlResultSchema';
import z from 'zod';

/**
 * ClickHouse's shared schemas: the strict config, the request (no schema level, no parameters) and
 * the result's neutral columns. The locator and the URL parser have their own cases
 * (`clickhouseLocator.unit.test.ts`, `clickhouseUrl.unit.test.ts`).
 */

const CONFIG: ClickhouseConfig = {
  version: 1,
  host: 'db.example.com',
  port: 8443,
  database: 'default',
  username: 'default',
  tls: { mode: 'verify-system' },
  connectTimeoutMs: 10_000,
  queryTimeoutMs: 30_000,
  resultCap: 1000,
  accessMode: 'read-only'
};

describe('clickhouseConfigSchema', () => {
  it('takes a profile, with a CA file only with verify-ca', () => {
    expect(clickhouseConfigSchema.parse(CONFIG)).toEqual(CONFIG);
    expect(
      clickhouseConfigSchema.safeParse({
        ...CONFIG,
        tls: { mode: 'verify-ca', caPath: 'C:/ca.pem' }
      }).success
    ).toBe(true);
    for (const tls of [
      { mode: 'verify-ca' },
      { mode: 'verify-system', caPath: 'x' },
      { mode: 'disable', caPath: 'x' },
      { mode: 'require' }
    ]) {
      expect({ tls, ok: clickhouseConfigSchema.safeParse({ ...CONFIG, tls }).success }).toEqual({
        tls,
        ok: false
      });
    }
  });

  it('refuses an unknown field, a NUL, a port or a time out of range, and a password', () => {
    for (const bad of [
      { ...CONFIG, password: 'x' },
      { ...CONFIG, database: 'a\u0000b' },
      { ...CONFIG, port: 0 },
      { ...CONFIG, queryTimeoutMs: 600_001 },
      { ...CONFIG, connectTimeoutMs: 999 },
      { ...CONFIG, resultCap: 10_001 },
      { ...CONFIG, host: '   ' }
    ]) {
      expect(clickhouseConfigSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe("ClickHouse's request and result", () => {
  const request = {
    version: 1,
    providerId: 'clickhouse',
    kind: 'sql',
    database: 'default',
    schema: null,
    text: 'SELECT 1',
    parameters: []
  };

  it('a request has no schema level and no parameters', () => {
    expect(clickhouseRequestSchema.parse(request)).toEqual(request as never);
    expect(sqlRequestSchemaFor('clickhouse')).toBe(clickhouseRequestSchema);
    expect(clickhouseRequestSchema.safeParse({ ...request, schema: 'public' }).success).toBe(false);
    expect(
      clickhouseRequestSchema.safeParse({ ...request, parameters: [{ typeOid: null, text: '1' }] })
        .success
    ).toBe(false);
    expect(
      clickhouseRequestSchema.safeParse({ ...request, providerId: 'postgresql' }).success
    ).toBe(false);
  });

  it("a stored result decodes with neutral columns, and refuses PostgreSQL's column fields", () => {
    const result = {
      version: 1,
      providerId: 'clickhouse',
      operationId: 'op-1',
      requestDigest: 'd',
      status: 'success',
      executedAt: '2026-10-24T00:00:00.000Z',
      executionTimeMs: 1,
      connectionTimeMs: 0,
      resultLimit: 1000,
      statementClass: 'read',
      payload: {
        kind: 'tabular',
        columns: [
          {
            id: 'c0',
            ordinal: 0,
            name: 'n',
            typeName: 'Nullable(UInt64)',
            format: 'clickhouse-json',
            category: 'integer'
          }
        ],
        rows: [['18446744073709551615']],
        completeness: {
          rowsComplete: true,
          valuesComplete: true,
          reason: 'complete',
          continuation: null,
          rerunRequired: false
        }
      }
    };
    expect(decodeSqlResult(result)).toEqual(result as never);
    const withOid = structuredClone(result);
    (withOid.payload.columns[0] as Record<string, unknown>)['typeOid'] = 20;
    expect(decodeSqlResult(withOid)).toEqual({ unavailable: 'invalid' });
    expect(decodeSqlResult({ ...result, providerId: 'redis' })).toEqual({ unavailable: 'invalid' });
  });

  it('a stored result keeps a bytes cell apart from the text \\xff; a bad one is refused', () => {
    const resultOf = (rows: unknown[][], valuesComplete = true) => ({
      version: 1,
      providerId: 'clickhouse',
      operationId: 'op-1',
      requestDigest: 'd',
      status: 'success',
      executedAt: '2026-10-26T00:00:00.000Z',
      executionTimeMs: 1,
      connectionTimeMs: 0,
      resultLimit: 1000,
      statementClass: 'read',
      payload: {
        kind: 'tabular',
        columns: [
          {
            id: 'c0',
            ordinal: 0,
            name: 's',
            typeName: 'String',
            format: 'clickhouse-json',
            category: 'text'
          }
        ],
        rows,
        completeness: {
          rowsComplete: true,
          valuesComplete,
          reason: valuesComplete ? 'complete' : 'value-limit',
          continuation: null,
          rerunRequired: !valuesComplete
        }
      }
    });
    const both = resultOf([[{ kind: 'bytes', hex: 'ff01', originalBytes: 2 }], ['\\xff01']]);
    expect(decodeSqlResult(both)).toEqual(both as never);
    // A cut bytes cell means the values are not complete.
    const cut = [[{ kind: 'bytes', hex: 'ff', originalBytes: 9 }]];
    expect(decodeSqlResult(resultOf(cut, false))).toEqual(resultOf(cut, false) as never);
    expect(decodeSqlResult(resultOf(cut, true))).toEqual({ unavailable: 'invalid' });
    for (const bad of [
      { kind: 'bytes', hex: 'FF', originalBytes: 1 },
      { kind: 'bytes', hex: 'f', originalBytes: 1 },
      { kind: 'bytes', hex: 'ff01', originalBytes: 1 },
      { kind: 'bytes', hex: 'ff', originalBytes: 1, extra: true }
    ]) {
      expect({ bad, decoded: decodeSqlResult(resultOf([[bad]])) }).toEqual({
        bad,
        decoded: { unavailable: 'invalid' }
      });
    }
  });
});

describe('the plain request schema and the test provider', () => {
  // A test provider counts only once a test registers it.
  registerTestSqlProvider('test-a');

  const requestOf = (providerId: string, patch: Record<string, unknown> = {}) => ({
    version: 1,
    providerId,
    kind: 'sql',
    database: 'default',
    schema: null,
    text: 'SELECT 1',
    parameters: [],
    ...patch
  });

  it('a test provider has a request schema and a bad name has none', () => {
    const schema = sqlRequestSchemaFor('test-a');
    expect(schema).toBeDefined();
    expect(schema?.safeParse(requestOf('test-a')).success).toBe(true);
    expect(schema?.safeParse(requestOf('clickhouse')).success).toBe(false);
    expect(sqlRequestSchemaFor('test-')).toBeUndefined();
    expect(sqlRequestSchemaFor('Test-a')).toBeUndefined();
    expect(sqlRequestSchemaFor('redis')).toBeUndefined();
  });

  it('a plain request refuses a NUL, an empty database and a parameter; it bounds the text', () => {
    for (const providerId of ['clickhouse', 'test-a']) {
      const schema = sqlRequestSchemaFor(providerId);
      const ok = (patch: Record<string, unknown>) =>
        schema?.safeParse(requestOf(providerId, patch)).success;
      expect([providerId, ok({})]).toEqual([providerId, true]);
      expect([providerId, ok({ database: 'a\u0000b' })]).toEqual([providerId, false]);
      expect([providerId, ok({ database: '' })]).toEqual([providerId, false]);
      expect([providerId, ok({ parameters: [{ typeOid: null, text: '1' }] })]).toEqual([
        providerId,
        false
      ]);
      expect([providerId, ok({ text: 'a'.repeat(SQL_SOURCE_BYTES) })]).toEqual([providerId, true]);
      expect([providerId, ok({ text: 'a'.repeat(SQL_SOURCE_BYTES + 1) })]).toEqual([
        providerId,
        false
      ]);
    }
  });

  it('a stored result of a test provider decodes as a validated copy', () => {
    const result = {
      version: 1,
      providerId: 'test-a',
      operationId: 'op-1',
      requestDigest: 'd',
      status: 'success',
      executedAt: '2026-10-24T00:00:00.000Z',
      executionTimeMs: 1,
      connectionTimeMs: 0,
      resultLimit: 1000,
      statementClass: 'read',
      payload: {
        kind: 'tabular',
        columns: [
          {
            id: 'c0',
            ordinal: 0,
            name: 'n',
            typeName: 'Int',
            format: 'test-text',
            category: 'integer'
          }
        ],
        rows: [['1']],
        completeness: {
          rowsComplete: true,
          valuesComplete: true,
          reason: 'complete',
          continuation: null,
          rerunRequired: false
        }
      }
    };
    const decoded = decodeSqlResult(result);
    expect(decoded).toEqual(result as never);
    expect(decoded).not.toBe(result as never);
    expect(decodeSqlResult({ ...result, providerId: 'test-A' })).toEqual({
      unavailable: 'invalid'
    });
  });

  it('each neutral engine takes its own value format only', () => {
    const result = {
      version: 1,
      providerId: 'test-a',
      operationId: 'op-1',
      requestDigest: 'd',
      status: 'success',
      executedAt: '2026-10-24T00:00:00.000Z',
      executionTimeMs: 1,
      connectionTimeMs: 0,
      resultLimit: 1000,
      statementClass: 'read',
      payload: {
        kind: 'tabular',
        columns: [
          { id: 'c0', ordinal: 0, name: 'n', typeName: 'Int', format: 'x', category: 'integer' }
        ],
        rows: [['1']],
        completeness: {
          rowsComplete: true,
          valuesComplete: true,
          reason: 'complete',
          continuation: null,
          rerunRequired: false
        }
      }
    };
    const withFormat = (providerId: string, format: string) => ({
      ...result,
      providerId,
      payload: { ...result.payload, columns: [{ ...result.payload.columns[0], format }] }
    });
    expect(
      'unavailable' in (decodeSqlResult(withFormat('clickhouse', 'clickhouse-json')) ?? {})
    ).toBe(false);
    expect('unavailable' in (decodeSqlResult(withFormat('test-a', 'test-text')) ?? {})).toBe(false);
    for (const [providerId, format] of [
      ['clickhouse', 'postgres-text'],
      ['clickhouse', 'test-text'],
      ['test-a', 'clickhouse-json']
    ] as const) {
      expect(decodeSqlResult(withFormat(providerId, format))).toEqual({ unavailable: 'invalid' });
    }
  });
});

describe('cellOf and allowBytes', () => {
  it('makes raw bytes a bytes cell, cut at the value bound', () => {
    expect(cellOf(Uint8Array.of(0xff, 0x01))).toEqual({
      kind: 'bytes',
      hex: 'ff01',
      originalBytes: 2
    });
    expect(cellOf(Uint8Array.of(0xff, 0x01, 0x02), 4)).toEqual({
      kind: 'bytes',
      hex: 'ff01',
      originalBytes: 3
    });
    expect(cellOf('\\xff')).toBe('\\xff');
  });

  it('an engine with no allowBytes refuses a bytes cell', () => {
    const plain = sqlResultSchemaOf(z.literal('clickhouse'), neutralColumnSchemaOf('x'));
    const typed = sqlResultSchemaOf(z.literal('clickhouse'), neutralColumnSchemaOf('x'), {
      allowBytes: true
    });
    const result = {
      version: 1,
      providerId: 'clickhouse',
      operationId: 'op-1',
      requestDigest: 'd',
      status: 'success',
      executedAt: '2026-10-26T00:00:00.000Z',
      executionTimeMs: 1,
      connectionTimeMs: 0,
      resultLimit: 1000,
      statementClass: 'read',
      payload: {
        kind: 'tabular',
        columns: [
          { id: 'c0', ordinal: 0, name: 's', typeName: 'String', format: 'x', category: 'text' }
        ],
        rows: [[{ kind: 'bytes', hex: 'ff', originalBytes: 1 }]],
        completeness: {
          rowsComplete: true,
          valuesComplete: true,
          reason: 'complete',
          continuation: null,
          rerunRequired: false
        }
      }
    };
    expect(plain.safeParse(result).success).toBe(false);
    expect(typed.safeParse(result).success).toBe(true);
  });
});

describe('a bytes cell in a json column', () => {
  it('is refused: a json column holds JSON text', () => {
    const typed = sqlResultSchemaOf(z.literal('clickhouse'), neutralColumnSchemaOf('x'), {
      allowBytes: true
    });
    const result = {
      version: 1,
      providerId: 'clickhouse',
      operationId: 'op-1',
      requestDigest: 'd',
      status: 'success',
      executedAt: '2026-10-26T00:00:00.000Z',
      executionTimeMs: 1,
      connectionTimeMs: 0,
      resultLimit: 1000,
      statementClass: 'read',
      payload: {
        kind: 'tabular',
        columns: [
          { id: 'c0', ordinal: 0, name: 'd', typeName: 'Dynamic', format: 'x', category: 'json' }
        ],
        rows: [[{ kind: 'bytes', hex: 'ff', originalBytes: 1 }]],
        completeness: {
          rowsComplete: true,
          valuesComplete: true,
          reason: 'complete',
          continuation: null,
          rerunRequired: false
        }
      }
    };
    expect(typed.safeParse(result).success).toBe(false);
  });
});
