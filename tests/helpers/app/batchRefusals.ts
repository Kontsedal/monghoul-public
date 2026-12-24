/**
 * The refusals every SQL batch executor makes before it writes, as one table of cases: a grid's
 * row changes and an Import into Table batch, of each engine. An executor refuses a read-only
 * profile and a batch it no longer holds, answers a busy profile with the busy text, and answers
 * a run it already recorded from its receipt, or a conflict when the operation ID belongs to
 * another request or target. A failure's message names the code only, so no server text that
 * quotes a value reaches an assistant. `sqliteBatchRefusals.unit.test.ts` holds SQLite's.
 */
import { describe, expect, it } from 'bun:test';
import {
  CAPABILITY_UNAVAILABLE,
  PREVIEW_EXPIRED,
  WRITE_DISABLED,
  WRITE_IN_PROGRESS
} from '@shared/providers/providerErrors';
import type { WriteReceipt } from '@shared/providers/writeReceipts';
import { WRITE_BUSY_TEXT } from '@sidecar/providers/providerUnavailable';
import { READ_ONLY_TEXT } from '@sidecar/providers/sql/writes/sqlWriteRules';

/** The executor surface the cases read. */
interface BatchExecutor {
  describe(input: never): { title: string; progress: string };
  refuse(input: never): { message: string; result: unknown } | undefined;
  writeBusy?(input: never): unknown;
  recorded?(input: never): unknown;
  refusalResult(input: never, message: string): unknown;
  failedResult(input: never, message: string): unknown;
  isWrite(input: never): boolean;
  storesDocuments(input: never): boolean;
}

export interface BatchRefusalCase {
  /** The words after "the ... executor of". */
  name: string;
  providerId: 'postgresql' | 'clickhouse';
  /** The executor over `stored` as the receipt of `op-1`, holding its batch or not. */
  build(stored: WriteReceipt | null, holds: boolean): BatchExecutor;
  /** The request of the run, with `database: 'shop'` and `digest: 'd1'`. */
  request: Record<string, unknown>;
  /** What the run is called while it runs, with its batch and with none. */
  titles: { held: string; gone: string };
}

/** A committed receipt of `op-1` by the user on profile `p1`, database `shop`. */
export function receipt(providerId: string, over: Partial<WriteReceipt> = {}): WriteReceipt {
  return {
    operationId: 'op-1',
    connectionId: 'p1',
    providerId,
    requestDigest: 'd1',
    submittedDigest: 'd1',
    modifiedByUser: false,
    requesterId: 'user',
    targetConnectionId: 'p1',
    configRevision: 3,
    targetDatabase: 'shop',
    sourceTabId: null,
    origin: 'user',
    phase: 'committed',
    command: 'INSERT',
    affectedRows: '4',
    createdAt: Date.parse('2026-12-21T00:00:00Z'),
    ...over
  } as WriteReceipt;
}

/** The deps every executor shares; nothing here may write. */
export function refusalDeps(stored: WriteReceipt | null) {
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

export function describeBatchRefusals(executor: BatchRefusalCase): void {
  const input = (accessMode = 'read-write', request: Record<string, unknown> = {}) =>
    ({
      operationId: 'op-1',
      profile: {
        id: 'p1',
        providerId: executor.providerId,
        name: 'Shop',
        target: { connectionId: 'p1', revision: 3, config: { accessMode } },
        storeResultDocs: 'off',
        writeProtection: false
      },
      configRevision: 3,
      request: { ...executor.request, ...request },
      origin: 'user',
      policy: { snapshotId: 's1' },
      executionOptions: { resultLimit: 100 }
    }) as never;

  describe(`the ${executor.providerId} executor of ${executor.name}`, () => {
    it('is a write whose result is never stored, named by its batch while it runs', () => {
      const held = executor.build(null, true);
      expect(held.isWrite(input())).toBe(true);
      expect(held.storesDocuments(input())).toBe(false);
      expect(held.describe(input()).title).toBe(executor.titles.held);
      expect(executor.build(null, false).describe(input()).title).toBe(executor.titles.gone);
    });

    it('refuses a read-only profile before it writes', () => {
      const refusal = executor.build(null, true).refuse(input('read-only'));
      expect(refusal?.message).toBe(READ_ONLY_TEXT);
      expect(refusal?.result).toMatchObject({
        providerId: executor.providerId,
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

    it("answers a capability refusal and a failure in the engine's own result", () => {
      const built = executor.build(null, true);
      expect(built.refusalResult(input(), 'No grant.')).toMatchObject({
        providerId: executor.providerId,
        error: { code: CAPABILITY_UNAVAILABLE, message: 'No grant.' }
      });
      expect(built.failedResult(input(), 'Lost.')).toMatchObject({
        error: { code: 'QUERY_FAILED', message: 'Lost.' }
      });
    });

    it('answers a run it already recorded from its receipt', () => {
      expect(executor.build(null, true).recorded?.(input())).toBeUndefined();
      expect(executor.build(receipt(executor.providerId), true).recorded?.(input())).toMatchObject({
        status: 'success',
        result: {
          providerId: executor.providerId,
          status: 'success',
          writeOutcome: 'committed',
          affectedRows: '4'
        }
      });
    });

    it('answers a conflict when the operation ID belongs to another request or target', () => {
      for (const other of [
        receipt(executor.providerId, { submittedDigest: 'd2' }),
        receipt(executor.providerId, { requesterId: 'mcp' } as Partial<WriteReceipt>),
        receipt(executor.providerId, { targetConnectionId: 'p2' }),
        receipt(executor.providerId, { targetDatabase: 'other' })
      ]) {
        expect(executor.build(other, true).recorded?.(input())).toBe('conflict');
      }
    });

    it("names only the code in a failure's message", () => {
      const outcome = executor
        .build(receipt(executor.providerId, { phase: 'rolled-back' }), true)
        .recorded?.(input());
      expect(outcome).toMatchObject({ status: 'error' });
      expect((outcome as { message: string }).message).toMatch(/^The query failed \([A-Z_]+\)\.$/);
    });
  });
}
