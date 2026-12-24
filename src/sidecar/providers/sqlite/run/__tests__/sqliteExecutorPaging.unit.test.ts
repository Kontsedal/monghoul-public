import { describe, expect, it } from 'bun:test';
import { ONLY_READS_PAGE_TEXT } from '@shared/providers/sql/sqlLimits';
import {
  createSqliteExecutor,
  type SqliteRunInput
} from '@sidecar/providers/sqlite/run/sqliteExecutor';
import { sqlitePayloadOf } from '@sidecar/providers/sqlite/run/sqliteReads';

/**
 * The SQLite executor's window: a read takes `rowOffset` and its digest is its own; a write with
 * one is refused, because only a read has windows.
 */

const input = (statementClass: 'read' | 'dml', rowOffset?: number): SqliteRunInput =>
  ({
    operationId: 'op1',
    tabId: 't1',
    profile: {
      id: 'sq1',
      providerId: 'sqlite',
      name: 'Local',
      target: {
        connectionId: 'sq1',
        revision: 1,
        config: { accessMode: 'read-write', queryTimeoutMs: 30_000 }
      },
      storeResultDocs: 'on',
      writeProtection: false
    },
    configRevision: 1,
    request: {
      providerId: 'sqlite',
      version: 1,
      kind: 'sql',
      database: 'main',
      text: statementClass === 'read' ? 'SELECT * FROM t' : 'UPDATE t SET a = 1',
      parameters: []
    },
    origin: 'user',
    owner: { kind: 'user' },
    authorization: { kind: 'user' },
    policy: { statementClass, command: statementClass === 'read' ? 'SELECT' : 'UPDATE' },
    executionOptions: {
      resultLimit: 100,
      ...(rowOffset === undefined ? {} : { rowOffset }),
      timeoutMs: 30_000
    },
    publication: 'query-result'
  }) as unknown as SqliteRunInput;

const executor = createSqliteExecutor({
  reads: { run: async () => ({}) as never },
  tabResults: {} as never
});

describe('a SQLite window', () => {
  it('a read with an offset runs, and its digest is its own; offset 0 keeps the old one', () => {
    expect(executor.refuse(input('read', 1000))).toBeUndefined();
    expect(executor.digest(input('read', 1000))).not.toBe(executor.digest(input('read')));
    expect(executor.digest(input('read', 0))).toBe(executor.digest(input('read')));
  });

  it('a write with an offset is refused: only a read has windows', () => {
    expect(executor.refuse(input('dml', 1000))?.message).toBe(ONLY_READS_PAGE_TEXT);
  });

  it('a window whose first row is over the budget has no row and the byte limit', () => {
    // The host skips the window's first rows, then stops at the row over the budget unkept.
    const payload = sqlitePayloadOf({
      columns: [{ name: 'body', declaredType: 'TEXT' }],
      rows: [],
      more: false,
      byteLimited: true
    });
    expect(payload.rows).toEqual([]);
    expect(payload.completeness).toMatchObject({ rowsComplete: false, reason: 'byte-limit' });
  });
});
