/**
 * What a cancelled import records, and what it must not touch.
 *
 * `ImportsDeps.features.transfer` is an injected dependency, so a fake that stops the route's
 * operation and rejects with the stop's reason reaches the cancel arms with no thread involved.
 * The whole-database import still uses `importService`.
 *
 * An export owns the file it writes, so cancelling it deletes a half-written artifact. An import
 * does not own its file: the file is the user's source, and the partial artifact lives in the
 * collection as documents already inserted. So the cases check two things:
 *
 *  - **The source file is left alone.** Deleting it would destroy user data that the app was only
 *    asked to read. Nothing in `imports.ts` deletes today. These cases notice if a cleanup call is
 *    ever copied over from the export side.
 *  - **A cancelled import is logged as `cancelled`, not failed and not successful.** Documents
 *    inserted before the cancel stay in the collection, so a `success` row would claim a complete
 *    import of a partial one, and a failure row would contradict the toast the registry already
 *    broadcast.
 *
 * The generic lifecycle (which error counts as a cancel, that `markAsFailed` is skipped) belongs to
 * `runOuterOperation` and its own tests. This file tests the log hook `imports.ts` gives it, one
 * per import path.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createImportRouter, type ImportsDeps } from '@sidecar/dataTransfer/import/imports';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import type { FeatureContext } from '@sidecar/operations/outerOperation';
import { createCallerFactory } from '@sidecar/trpc';
import { recordingOwner } from '@tests/helpers/app/logRows';

let dir: string;

beforeEach(() => {
  dir = join(
    tmpdir(),
    `monghoul-import-cancel-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
  mkdirSync(dir, { recursive: true });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

type Outcome = 'cancelled' | 'failed' | 'ok';

type Caller = {
  importFromJSON: (input: Record<string, unknown>) => Promise<void>;
  importFromCSV: (input: Record<string, unknown>) => Promise<void>;
  importDatabase: (input: Record<string, unknown>) => Promise<void>;
};

/**
 * The router over fakes, plus what a case needs to read back: the log rows written and whether
 * the operation was ever marked failed.
 */
function harness(outcome: Outcome) {
  const { owner, logs } = recordingOwner();
  const failures: string[] = [];
  const FAILURE = 'collection is capped';
  const RESULT = { success: 3, failed: 0 };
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

  // The database import borrows the route's operation too.
  const settleDatabase = async (
    _connection: unknown,
    _request: unknown,
    context: FeatureContext
  ) => {
    if (outcome === 'cancelled') {
      operationsModel.stop(context.operationId);
      throw context.signal.reason;
    }
    if (outcome === 'failed') throw new Error(FAILURE);
    return { success: 3, failed: 0, collections: 1, totalSuccess: 3, totalFailed: 0, errors: [] };
  };

  const deps = {
    connectionService: {
      getById: async () => ({ id: 'conn-1', name: 'Local', uri: 'mongodb://localhost:27017' })
    },
    features: { transfer: { importCollection: settleTransfer, importDatabase: settleDatabase } },
    providerOf: async () => 'mongodb',
    operationsModel,
    // The grants are not this file's subject: a grant here is the path itself.
    dialogGrants: { redeem: (grant: string) => grant },
    operationLogsModel: { owner }
  } as unknown as ImportsDeps;

  const caller = createCallerFactory(createImportRouter(deps))({}) as unknown as Caller;
  return { caller, logs, failures };
}

/** The import is started and settled asynchronously, so a case has to wait for the arm to run. */
async function settle() {
  for (let i = 0; i < 40; i++) await new Promise((resolve) => setTimeout(resolve, 25));
}

/** A source file with content a case can prove is still byte-for-byte there afterwards. */
function sourceFile(name: string) {
  const filePath = join(dir, name);
  const contents = '{"_id":1,"sku":"A-1"}\n{"_id":2,"sku":"A-2"}\n';
  writeFileSync(filePath, contents);
  return { filePath, contents };
}

describe('a cancelled collection import', () => {
  it('writes a cancelled log row rather than a failed one', async () => {
    const { filePath } = sourceFile('orders.json');

    const { caller, logs, failures } = harness('cancelled');
    await caller.importFromJSON({
      connectionId: 'conn-1',
      dbName: 'shop',
      collectionName: 'orders',
      grant: filePath,
      operationId: 'op-1'
    });
    await settle();

    expect(logs).toHaveLength(1);
    expect(logs[0]?.end?.state).toBe('cancelled');
    expect(logs[0]).toMatchObject({ category: 'transfer', action: 'import' });
    expect(logs[0]?.target).toMatchObject({ native: { collection: 'orders' } });
    // The row names the file, never its folder.
    expect(logs[0]?.end?.transfer).toEqual({ format: 'json', fileName: 'orders.json' });
    // The registry already holds the verdict and broadcast its toast.
    expect(failures).toEqual([]);
  });

  /**
   * The inverse of the export's "remove the partial file", and the reason this file exists.
   *
   * The artifact an import leaves behind is rows in a collection, not bytes on disk. The file on
   * disk is the user's own, and the app was asked to read it. If the export's cleanup call is
   * ever copied across — the two modules are read as a pair and their cancel arms look alike —
   * this is what fails.
   */
  it('leaves the source file exactly as it found it', async () => {
    const { filePath, contents } = sourceFile('orders.json');

    const { caller } = harness('cancelled');
    await caller.importFromJSON({
      connectionId: 'conn-1',
      dbName: 'shop',
      collectionName: 'orders',
      grant: filePath,
      operationId: 'op-2'
    });
    await settle();

    expect(existsSync(filePath)).toBe(true);
    expect(readFileSync(filePath, 'utf8')).toBe(contents);
  });

  /** The CSV path builds the same hook with its own format, and nothing else re-runs it. */
  it('records the format the cancelled run was reading', async () => {
    const { filePath } = sourceFile('orders.csv');

    const { caller, logs } = harness('cancelled');
    await caller.importFromCSV({
      connectionId: 'conn-1',
      dbName: 'shop',
      collectionName: 'orders',
      grant: filePath,
      operationId: 'op-3'
    });
    await settle();

    expect(logs[0]?.end?.state).toBe('cancelled');
    expect(logs[0]?.end?.transfer?.format).toBe('csv');
    expect(existsSync(filePath)).toBe(true);
  });
});

describe('an import that failed for its own reason', () => {
  it('marks the operation failed and does not call it cancelled', async () => {
    const { filePath, contents } = sourceFile('orders.json');

    const { caller, logs, failures } = harness('failed');
    await caller.importFromJSON({
      connectionId: 'conn-1',
      dbName: 'shop',
      collectionName: 'orders',
      grant: filePath,
      operationId: 'op-4'
    });
    await settle();

    expect(failures).toEqual(['collection is capped']);
    // Not cancelled: the cancel arm is for a terminated worker, and this worker answered.
    expect(logs.some((row) => row.end?.state === 'cancelled')).toBe(false);
    // A failure is no more entitled to the user's file than a cancel is.
    expect(readFileSync(filePath, 'utf8')).toBe(contents);
  });
});

/**
 * The whole-database import builds its own lifecycle inline rather than going through
 * `startCollectionImport`, so it carries a second copy of the cancel hook — one that names a
 * directory instead of a file, and no collection at all.
 */
describe('a cancelled database import', () => {
  it('logs the directory it was reading and names no collection', async () => {
    const { caller, logs, failures } = harness('cancelled');
    await caller.importDatabase({
      connectionId: 'conn-1',
      dbName: 'shop',
      grant: dir,
      operationId: 'op-5',
      format: 'json'
    });
    await settle();

    expect(logs).toHaveLength(1);
    expect(logs[0]?.end?.state).toBe('cancelled');
    expect(logs[0]?.target).toMatchObject({ native: { database: 'shop' } });
    expect(logs[0]?.target).not.toHaveProperty('native.collection');
    // The folder's own name, never the path to it.
    expect(logs[0]?.end?.transfer?.fileName).toBe(basename(dir));
    expect(failures).toEqual([]);
  });

  /**
   * Collections written before the cancel stay in the database. A `success` row here would claim
   * a complete import of a partial one, which is the reading the log has to rule out.
   */
  it('does not record a partial database import as a success', async () => {
    const { caller, logs } = harness('cancelled');
    await caller.importDatabase({
      connectionId: 'conn-1',
      dbName: 'shop',
      grant: dir,
      operationId: 'op-6',
      format: 'json'
    });
    await settle();

    expect(logs.some((row) => row.end?.state === 'success')).toBe(false);
    expect(logs.some((row) => row.end?.state === 'error')).toBe(false);
  });

  it('leaves the source directory in place', async () => {
    const { filePath, contents } = sourceFile('orders.json');

    const { caller } = harness('cancelled');
    await caller.importDatabase({
      connectionId: 'conn-1',
      dbName: 'shop',
      grant: dir,
      operationId: 'op-7',
      format: 'json'
    });
    await settle();

    expect(existsSync(dir)).toBe(true);
    expect(readFileSync(filePath, 'utf8')).toBe(contents);
  });
});

describe('a database import that completes', () => {
  it("names the collection count in the row's transfer facts", async () => {
    const { caller, logs } = harness('ok');
    await caller.importDatabase({
      connectionId: 'conn-1',
      dbName: 'shop',
      grant: dir,
      operationId: 'op-8',
      format: 'json'
    });
    await settle();

    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ category: 'transfer', action: 'import', source: 'sidebar' });
    expect(logs[0]?.end?.state).toBe('success');
    expect(logs[0]?.end?.counts).toEqual({ affected: '3' });
    // The transfer facts hold the count.
    expect(logs[0]?.end?.transfer).toEqual({
      format: 'json',
      fileName: basename(dir),
      collections: '1',
      failed: '0'
    });
  });
});
