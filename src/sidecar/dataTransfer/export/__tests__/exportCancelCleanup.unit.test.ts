/**
 * What a cancelled or failed collection export reports: the log row and the operation's end. The
 * file is the `transfer` feature's work (`transferFeature.unit.test.ts`, `partFile.unit.test.ts`).
 *
 * No real worker is spawned. `ExportsDeps.features.transfer` is the seam: a fake that stops the
 * route's operation and rejects with the stop's reason reaches the arm with no thread involved.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createExportRouter, type ExportsDeps } from '@sidecar/dataTransfer/export/exports';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import type { FeatureContext } from '@sidecar/operations/outerOperation';
import { createCallerFactory } from '@sidecar/trpc';
import { recordingOwner } from '@tests/helpers/app/logRows';

let dir: string;

beforeEach(() => {
  dir = join(
    tmpdir(),
    `monghoul-export-cancel-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
  mkdirSync(dir, { recursive: true });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/**
 * The router over fakes, plus the two things a case needs to read: the log rows that were written
 * and whether the operation was ever marked failed.
 */
function harness(outcome: 'cancelled' | 'failed' | 'ok', logFails = false) {
  const { owner, logs } = recordingOwner({ failFinish: () => logFails });
  const failures: string[] = [];
  const progress: number[] = [];
  const FAILURE = 'disk full';
  const RESULT = { documentCount: 3 };
  // The transfer feature borrows the route's operation: a cancel is the
  // operation's stop, so the fake stops it and rejects with the stop's reason.
  const operationsModel = new OperationsModel();
  const markAsFailed = operationsModel.markAsFailed.bind(operationsModel);
  operationsModel.markAsFailed = (id, message, options) => {
    failures.push(message);
    markAsFailed(id, message, options);
  };
  const settleTransfer = async (
    _connection: unknown,
    _request: unknown,
    context: FeatureContext
  ) => {
    if (outcome === 'cancelled') {
      operationsModel.stop(context.operationId);
      throw context.signal.reason;
    }
    if (outcome === 'failed') throw new Error(FAILURE);
    return RESULT;
  };

  const deps = {
    connectionService: {
      getById: async () => ({ id: 'conn-1', name: 'Local', uri: 'mongodb://localhost:27017' })
    },
    exportService: {},
    features: { transfer: { exportCollection: settleTransfer } },
    providerOf: async () => 'mongodb',
    queryResultExportService: {},
    operationsModel,
    operationLogsModel: { owner },
    workspaceModel: {},
    // The grants are not this file's subject: a grant here is the path itself.
    dialogGrants: { redeem: (grant: string) => grant }
  } as unknown as ExportsDeps;

  const caller = createCallerFactory(createExportRouter(deps))({}) as unknown as {
    exportToCSV: (input: Record<string, unknown>) => Promise<void>;
  };
  return { caller, logs, failures, progress };
}

/** The export is started and settled asynchronously, so the case has to wait for the arm to run. */
async function settle() {
  for (let i = 0; i < 40; i++) await new Promise((resolve) => setTimeout(resolve, 25));
}

describe('a cancelled collection export', () => {
  it('writes a cancelled log row rather than a failed one', async () => {
    const filePath = join(dir, 'orders.csv');

    const { caller, logs, failures } = harness('cancelled');
    await caller.exportToCSV({
      connectionId: 'conn-1',
      dbName: 'shop',
      collectionName: 'orders',
      grant: filePath,
      operationId: 'op-2'
    });
    await settle();

    expect(logs).toHaveLength(1);
    expect(logs[0]?.end?.state).toBe('cancelled');
    expect(logs[0]).toMatchObject({ category: 'transfer', action: 'export', source: 'sidebar' });
    // The row names the file, never its folder.
    expect(logs[0]?.end?.transfer).toEqual({ format: 'csv', fileName: 'orders.csv' });
    // The registry already holds the verdict. A second one here would contradict the toast.
    expect(failures).toEqual([]);
  });
});

describe('an export that failed for its own reason', () => {
  it('marks the operation failed', async () => {
    const filePath = join(dir, 'orders.csv');

    const { caller, logs, failures } = harness('failed');
    await caller.exportToCSV({
      connectionId: 'conn-1',
      dbName: 'shop',
      collectionName: 'orders',
      grant: filePath,
      operationId: 'op-4'
    });
    await settle();

    expect(failures).toEqual(['disk full']);
    expect(logs.some((row) => row.end?.state === 'cancelled')).toBe(false);
  });
});
