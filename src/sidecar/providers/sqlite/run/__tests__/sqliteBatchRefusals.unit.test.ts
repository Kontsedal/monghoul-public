import { describe, expect, it } from 'bun:test';
import {
  PREVIEW_EXPIRED,
  WRITE_DISABLED,
  WRITE_IN_PROGRESS
} from '@shared/providers/providerErrors';
import type { WriteReceipt } from '@shared/providers/writeReceipts';
import { WRITE_BUSY_TEXT } from '@sidecar/providers/providerUnavailable';
import { READ_ONLY_TEXT } from '@sidecar/providers/sql/writes/sqlWriteRules';
import type { SqliteRunProfile } from '@sidecar/providers/sqlite/run/sqliteExecutor';
import {
  createSqliteImportExecutor,
  SqliteImportBatches
} from '@sidecar/providers/sqlite/transfer/sqliteImportExecutor';
import { createSqliteMutationExecutor } from '@sidecar/providers/sqlite/writes/sqliteMutationExecutor';

/**
 * The two SQLite batch executors before they write: a grid's row changes and an Import into Table
 * batch. Each refuses a read-only profile and a batch it no longer holds, answers a busy profile
 * with the busy text, and answers a run it already recorded from its receipt, or a conflict when
 * the operation ID belongs to another request. A failure's message names the code only, so no
 * SQLite text that quotes a file value reaches an assistant.
 */

const PROFILE: SqliteRunProfile = {
  id: 'p1',
  providerId: 'sqlite',
  name: 'Local',
  target: {
    connectionId: 'p1',
    revision: 3,
    config: {
      version: 1,
      path: '/data/app.db',
      queryTimeoutMs: 30_000,
      resultCap: 100,
      accessMode: 'read-write'
    },
    password: undefined,
    sshPassword: undefined
  },
  storeResultDocs: 'off',
  writeProtection: false
};

const READ_ONLY: SqliteRunProfile = {
  ...PROFILE,
  target: { ...PROFILE.target, config: { ...PROFILE.target.config, accessMode: 'read-only' } }
};

function receipt(over: Partial<WriteReceipt> = {}): WriteReceipt {
  return {
    operationId: 'op-1',
    connectionId: 'p1',
    providerId: 'sqlite',
    requestDigest: 'd1',
    submittedDigest: 'd1',
    modifiedByUser: false,
    requesterId: 'user',
    targetConnectionId: 'p1',
    configRevision: 3,
    targetDatabase: 'main',
    sourceTabId: null,
    origin: 'user',
    phase: 'committed',
    command: 'INSERT',
    affectedRows: '4',
    createdAt: Date.parse('2026-12-21T00:00:00Z'),
    ...over
  } as WriteReceipt;
}

/** The deps both executors share; nothing here may write. */
function deps(stored: WriteReceipt | null) {
  const refuse = () => {
    throw new Error('no write in this test');
  };
  return {
    writes: { run: refuse },
    writeReceipts: {
      get: () => stored,
      register: refuse,
      markExecuting: refuse,
      markCommitPending: refuse,
      settle: refuse
    },
    currentRevision: () => 3
  };
}

/** Each executor with a batch it holds, or none, and a way to build its run input. */
const executors = [
  {
    name: 'an Import into Table batch',
    build(stored: WriteReceipt | null, holds: boolean) {
      const batches = new SqliteImportBatches();
      if (holds) {
        batches.put('b1', {
          table: 't',
          factsHash: 'a'.repeat(64),
          clear: false,
          text: 'INSERT INTO main."t" ("n") VALUES (?)',
          rows: [[1]]
        });
      }
      return createSqliteImportExecutor({ ...deps(stored), batches } as never);
    },
    request: {
      version: 1,
      providerId: 'sqlite',
      kind: 'table-import-batch',
      database: 'main',
      batchId: 'b1',
      digest: 'd1'
    }
  },
  {
    name: "a grid's row changes",
    build(stored: WriteReceipt | null, holds: boolean) {
      return createSqliteMutationExecutor({
        ...deps(stored),
        mutations: {
          claimed: () =>
            holds
              ? { table: 't', statements: [{ text: 'UPDATE t SET n = ? WHERE rowid = ?' }] }
              : undefined,
          release: () => {}
        },
        snapshots: { end: () => {} },
        afterWrite: () => {},
        broadcast: () => {}
      } as never);
    },
    request: {
      version: 1,
      providerId: 'sqlite',
      kind: 'row-changes',
      database: 'main',
      mutationId: 'm1',
      digest: 'd1'
    }
  }
];

for (const executor of executors) {
  const input = (profile = PROFILE, request: Record<string, unknown> = {}) =>
    ({
      operationId: 'op-1',
      profile,
      configRevision: 3,
      request: { ...executor.request, ...request },
      origin: 'user',
      policy: { snapshotId: 's1' },
      executionOptions: { resultLimit: 100 }
    }) as never;

  describe(`the SQLite executor of ${executor.name}`, () => {
    it('refuses a read-only profile before it writes', () => {
      const refusal = executor.build(null, true).refuse(input(READ_ONLY));
      expect(refusal?.message).toBe(READ_ONLY_TEXT);
      expect(refusal?.result).toMatchObject({
        status: 'error',
        writeOutcome: 'not-dispatched',
        error: { code: WRITE_DISABLED, message: READ_ONLY_TEXT, retryable: false }
      });
    });

    it('refuses a batch it no longer holds, and lets a held one run', () => {
      expect(executor.build(null, false).refuse(input())?.result).toMatchObject({
        error: { code: PREVIEW_EXPIRED }
      });
      expect(executor.build(null, true).refuse(input())).toBeUndefined();
    });

    it('answers a busy profile with the busy text', () => {
      expect(executor.build(null, true).writeBusy?.(input())).toMatchObject({
        message: WRITE_BUSY_TEXT,
        result: { error: { code: WRITE_IN_PROGRESS } }
      });
    });

    it('answers a run it already recorded from its receipt', () => {
      expect(executor.build(null, true).recorded?.(input())).toBeUndefined();
      expect(executor.build(receipt(), true).recorded?.(input())).toMatchObject({
        status: 'success',
        result: { status: 'success', writeOutcome: 'committed', affectedRows: '4' }
      });
    });

    it('answers a conflict when the operation ID belongs to another request or target', () => {
      for (const other of [
        receipt({ submittedDigest: 'd2' }),
        receipt({ requesterId: 'mcp' } as Partial<WriteReceipt>),
        receipt({ targetConnectionId: 'p2' }),
        receipt({ targetDatabase: 'other' })
      ]) {
        expect(executor.build(other, true).recorded?.(input())).toBe('conflict');
      }
    });

    it("names only the code in a failure's message", () => {
      const outcome = executor.build(receipt({ phase: 'rolled-back' }), true).recorded?.(input());
      expect(outcome).toMatchObject({ status: 'error' });
      expect((outcome as { message: string }).message).toMatch(/^The query failed \([A-Z_]+\)\.$/);
    });
  });
}
