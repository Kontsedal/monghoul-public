import { describe, expect, it } from 'bun:test';
import { ROW_CHANGES_COMMAND } from '@shared/providers/postgresql/postgresqlEdit';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import type { WriteReceipt } from '@shared/providers/writeReceipts';
import type { QueryResult, StoredQueryResult } from '@shared/types';
import { OperationRegistry } from '@sidecar/providers/run/operationRegistry';
import {
  type AvailableRead,
  assistantResult,
  BOUND_ERROR_TEXT,
  createOperationResults,
  resultErrorText,
  resultOutcome
} from '@sidecar/providers/run/operationResults';
import type {
  AnyCoordinatedOutcome,
  CoordinatedOutcome,
  RunTarget
} from '@sidecar/providers/run/queryRunCoordinator';
import {
  type HeldProviderResult,
  providerLatestOperation
} from '@sidecar/workspace/tabs/providerTabRuns';
import type { WorkspaceModel } from '@sidecar/workspace/workspaceModel';

/**
 * An operation's own result, by its ID, as the MCP read gets it: the kept outcome first, then the
 * tab that may still hold it, and never the tab's later result.
 */

type Held = Awaited<ReturnType<WorkspaceModel['findResultOfOperation']>>;

function harness(
  held: Record<string, Held> = {},
  running: Record<string, RunTarget> = {},
  heldSql: Record<string, HeldProviderResult> = {},
  receipts: Record<string, WriteReceipt> = {}
) {
  const registry = new OperationRegistry<AnyCoordinatedOutcome>();
  const asked: string[] = [];
  const results = createOperationResults({
    queryRunCoordinator: { registry, runningTarget: (operationId) => running[operationId] },
    workspaceModel: {
      findResultOfOperation: async (operationId: string) => {
        asked.push(operationId);
        return held[operationId];
      },
      providerTabRuns: {
        heldResult: async (operationId: string) => {
          asked.push(`sql:${operationId}`);
          return heldSql[operationId];
        }
      }
    },
    writeReceipts: { get: (operationId: string) => receipts[operationId] ?? null }
  });
  return { registry, results, asked };
}

const RESULT: QueryResult = { value: [{ _id: 1 }], operationId: 'op-1' };
const PG_RESULT: SqlResult = {
  version: 1,
  providerId: 'postgresql',
  operationId: 'op-pg',
  requestDigest: 'd',
  status: 'success',
  executedAt: '2026-10-22T00:00:00.000Z',
  executionTimeMs: 1,
  connectionTimeMs: 0,
  resultLimit: 1000,
  statementClass: 'read',
  payload: {
    kind: 'tabular',
    columns: [],
    rows: [],
    completeness: {
      rowsComplete: true,
      valuesComplete: true,
      reason: 'complete',
      continuation: null,
      rerunRequired: false
    }
  }
};
const TARGET = { connectionId: 'c1', database: 'shop', configRevision: 3 };
const completed = (operationId: string, result: QueryResult): CoordinatedOutcome => ({
  state: 'completed',
  operationId,
  target: { providerId: 'mongodb', ...TARGET, tabId: 't1' },
  status: 'success',
  result,
  published: true
});
const heldRow = (stored: StoredQueryResult, session?: QueryResult): Held => ({
  tabId: 't1',
  ...TARGET,
  stored,
  ...(session === undefined ? {} : { session })
});

describe('createOperationResults', () => {
  it('answers a PostgreSQL run while it runs and once it settled', async () => {
    const target = { providerId: 'postgresql', ...TARGET, tabId: 't1' };
    const h = harness({}, { 'op-pg-running': target });
    h.registry.admit('op-pg-running', 'd1');
    expect(await h.results.read('op-pg-running')).toEqual({
      kind: 'running',
      operationId: 'op-pg-running',
      target: { connectionId: 'c1', database: 'shop', configRevision: 3, tabId: 't1' }
    });
    h.registry.admit('op-pg', 'd2');
    h.registry.settle(
      'op-pg',
      {
        ...(completed('op-pg', RESULT) as Extract<CoordinatedOutcome, { state: 'completed' }>),
        target,
        status: 'cancelled',
        result: PG_RESULT
      },
      true
    );
    expect(await h.results.read('op-pg')).toEqual({
      kind: 'available',
      operationId: 'op-pg',
      providerId: 'postgresql',
      target: { connectionId: 'c1', database: 'shop', configRevision: 3, tabId: 't1' },
      payloadAvailability: 'live',
      status: 'cancelled',
      result: PG_RESULT
    });
    expect(h.asked).toEqual([]);
  });

  it("suppresses a grid batch's result: its rows and errors hold draft values", async () => {
    const target = { providerId: 'postgresql', ...TARGET, tabId: 't1' };
    const h = harness();
    h.registry.admit('op-batch', 'd3');
    h.registry.settle(
      'op-batch',
      {
        ...(completed('op-batch', RESULT) as Extract<CoordinatedOutcome, { state: 'completed' }>),
        target,
        status: 'error',
        result: { ...PG_RESULT, command: ROW_CHANGES_COMMAND }
      },
      true
    );
    const answer = await h.results.read('op-batch');
    expect(answer).toMatchObject({ kind: 'available', payloadAvailability: 'suppressed' });
    expect(answer).not.toHaveProperty('result');
  });

  it('gives the error of a run that bound a value as a fixed text, live and stored', async () => {
    const failed: SqlResult = {
      ...PG_RESULT,
      operationId: 'op-b',
      status: 'error',
      boundValues: true,
      error: {
        code: 'QUERY_FAILED',
        message: 'invalid input syntax for type integer: "s3cret"',
        retryable: false,
        sqlState: '22P02',
        detail: 'Key (k)=(s3cret)'
      }
    };
    const h = harness(
      {},
      {},
      {
        'op-h': { tabId: 't2', connectionId: 'c1', database: 'shop', result: failed, session: true }
      }
    );
    h.registry.admit('op-b', 'd4');
    h.registry.settle(
      'op-b',
      {
        ...(completed('op-b', RESULT) as Extract<CoordinatedOutcome, { state: 'completed' }>),
        target: { providerId: 'postgresql', ...TARGET, tabId: 't1' },
        status: 'error',
        result: failed
      },
      true
    );
    for (const operationId of ['op-b', 'op-h']) {
      const answer = (await h.results.read(operationId)) as AvailableRead;
      expect(JSON.stringify(answer)).not.toContain('s3cret');
      // Nor the digest of the values.
      expect(answer).toMatchObject({ result: { requestDigest: '' } });
      expect(resultErrorText(answer)).toBe(BOUND_ERROR_TEXT);
      expect(answer).toMatchObject({ result: { error: { sqlState: '22P02' } } });
    }
    // A run with no bound value keeps the server's words.
    const plain = { ...failed, boundValues: undefined };
    const p = harness(
      {},
      {},
      {
        'op-p': { tabId: 't2', connectionId: 'c1', database: 'shop', result: plain, session: true }
      }
    );
    expect(resultErrorText((await p.results.read('op-p')) as AvailableRead)).toContain('s3cret');
  });

  it("hides a script's step errors and its kept grids' digests, live and stored", async () => {
    const kept: SqlResult = { ...PG_RESULT, operationId: 'op-k', requestDigest: 'kept-digest' };
    const script: SqlResult = {
      ...PG_RESULT,
      operationId: 'op-s',
      status: 'error',
      boundValues: true,
      error: { code: 'QUERY_FAILED', message: 'Statement 2: "s3cret"', retryable: false },
      script: {
        steps: [
          {
            index: 0,
            sourceStartUtf16: 0,
            sourceEndUtf16: 8,
            command: 'SELECT',
            status: 'success',
            executionTimeMs: 1,
            rowCount: 0,
            result: 0
          },
          {
            index: 1,
            sourceStartUtf16: 10,
            sourceEndUtf16: 30,
            command: 'SELECT',
            status: 'error',
            executionTimeMs: 1,
            error: {
              code: 'QUERY_FAILED',
              message: 'invalid input syntax for type integer: "s3cret"'
            }
          }
        ],
        results: [kept]
      }
    };
    const h = harness(
      {},
      {},
      {
        'op-h': { tabId: 't2', connectionId: 'c1', database: 'shop', result: script, session: true }
      }
    );
    h.registry.admit('op-s', 'd4');
    h.registry.settle(
      'op-s',
      {
        ...(completed('op-s', RESULT) as Extract<CoordinatedOutcome, { state: 'completed' }>),
        target: { providerId: 'postgresql', ...TARGET, tabId: 't1' },
        status: 'error',
        result: script
      },
      true
    );
    for (const operationId of ['op-s', 'op-h']) {
      const answer = (await h.results.read(operationId)) as AvailableRead;
      const text = JSON.stringify(answer);
      expect(text).not.toContain('s3cret');
      expect(text).not.toContain('kept-digest');
      expect(answer).toMatchObject({
        result: { script: { steps: [{}, { error: { message: BOUND_ERROR_TEXT } }] } }
      });
    }
  });

  it('answers a run of a provider it does not know as unknown', async () => {
    const h = harness();
    h.registry.admit('op-x', 'd1');
    h.registry.settle(
      'op-x',
      { ...completed('op-x', RESULT), target: { providerId: 'cassandra', ...TARGET } },
      true
    );
    expect(await h.results.read('op-x')).toEqual({ kind: 'unknown', operationId: 'op-x' });
  });

  it('reads a provider tab once the outcome is gone: stored, live from the session, or suppressed', async () => {
    const held = (result: SqlResult, session: boolean): HeldProviderResult => ({
      tabId: 't2',
      connectionId: 'c1',
      database: 'shop',
      result,
      session
    });
    const withheld: SqlResult = { ...PG_RESULT, status: 'error', rowsWithheld: true };
    const h = harness(
      {},
      {},
      {
        'op-s': held(PG_RESULT, false),
        'op-l': held(PG_RESULT, true),
        'op-w': held(withheld, false)
      }
    );
    const target = { connectionId: 'c1', database: 'shop', tabId: 't2' };
    expect(await h.results.read('op-s')).toEqual({
      kind: 'available',
      operationId: 'op-s',
      providerId: 'postgresql',
      target,
      payloadAvailability: 'stored',
      status: 'success',
      result: PG_RESULT
    });
    expect(await h.results.read('op-l')).toMatchObject({ payloadAvailability: 'live' });
    const suppressed = await h.results.read('op-w');
    expect(suppressed).toEqual({
      kind: 'available',
      operationId: 'op-w',
      providerId: 'postgresql',
      target,
      payloadAvailability: 'suppressed',
      status: 'error'
    });
    // A MongoDB tab is asked first, and a provider tab after it.
    expect(h.asked).toEqual(['op-s', 'sql:op-s', 'op-l', 'sql:op-l', 'op-w', 'sql:op-w']);
    if (suppressed.kind !== 'available') throw new Error('expected a result');
    expect(h.results.envelope(suppressed)).toEqual({
      apiVersion: 2,
      operationId: 'op-w',
      providerId: 'postgresql',
      payloadAvailability: 'suppressed',
      projection: { complete: false }
    });
  });

  it('answers a running operation as running, and reads no tab', async () => {
    const h = harness();
    h.registry.admit('op-1', 'd1');
    expect(await h.results.read('op-1')).toEqual({ kind: 'running', operationId: 'op-1' });
    expect(h.asked).toEqual([]);
  });

  it('answers a review that waits for the user as awaiting review, not running', async () => {
    const h = harness();
    h.registry.reserveReview('op-r');
    expect(await h.results.read('op-r')).toEqual({ kind: 'awaiting-review', operationId: 'op-r' });
  });

  it('answers a kept outcome live, with its own target, revision and status', async () => {
    const h = harness({ 'op-1': heldRow({ value: [{ _id: 2 }] }) });
    h.registry.admit('op-1', 'd1');
    h.registry.settle('op-1', completed('op-1', RESULT), true);

    expect(await h.results.read('op-1')).toEqual({
      kind: 'available',
      operationId: 'op-1',
      providerId: 'mongodb',
      target: { ...TARGET, tabId: 't1' },
      payloadAvailability: 'live',
      result: RESULT,
      status: 'success'
    });
    expect(h.asked).toEqual([]);
  });

  it('answers a kept refusal with the status rejected', async () => {
    const h = harness();
    h.registry.admit('op-1', 'd1');
    h.registry.settle(
      'op-1',
      {
        state: 'rejected',
        operationId: 'op-1',
        target: { providerId: 'mongodb', ...TARGET },
        message: 'no',
        result: { error: 'no' },
        published: false
      },
      true
    );
    expect(await h.results.read('op-1')).toMatchObject({ status: 'rejected' });
  });

  it('reads the tab once the outcome was evicted, in this process too', async () => {
    const stored: StoredQueryResult = { value: [{ _id: 1 }], operationId: 'op-1' };
    let now = 0;
    const h = harness({ 'op-1': heldRow(stored) });
    const registry = new OperationRegistry<CoordinatedOutcome>({ now: () => now });
    const results = createOperationResults({
      queryRunCoordinator: { registry, runningTarget: () => undefined },
      workspaceModel: {
        findResultOfOperation: async () => heldRow(stored),
        providerTabRuns: { heldResult: async () => undefined }
      }
    });
    registry.admit('op-1', 'd1');
    registry.settle('op-1', completed('op-1', RESULT), true, true);
    now = 6 * 60 * 1000;
    expect(await results.read('op-1')).toMatchObject({
      kind: 'available',
      payloadAvailability: 'stored',
      result: stored
    });
    expect(h.asked).toEqual([]);
  });

  it('reads the tab once the outcome is gone: stored from the disk', async () => {
    const stored: StoredQueryResult = { value: [{ _id: 1 }], operationId: 'op-1' };
    const h = harness({ 'op-1': heldRow(stored) });
    expect(await h.results.read('op-1')).toMatchObject({
      kind: 'available',
      payloadAvailability: 'stored',
      result: stored,
      target: { ...TARGET, tabId: 't1' }
    });
  });

  it('answers live from the session copy, and suppressed once it is gone', async () => {
    const stored: StoredQueryResult = { operationId: 'op-1', documentsWithheld: true };
    const session: QueryResult = { value: [{ _id: 1 }], operationId: 'op-1' };
    const withCopy = harness({ 'op-1': heldRow(stored, session) });
    const read = await withCopy.results.read('op-1');
    expect(read).toMatchObject({ payloadAvailability: 'live', result: session });
    expect(read.kind === 'available' && 'documentsWithheld' in (read.result ?? {})).toBe(false);

    const afterRestart = harness({ 'op-1': heldRow(stored) });
    const suppressed = await afterRestart.results.read('op-1');
    expect(suppressed).toMatchObject({ kind: 'available', payloadAvailability: 'suppressed' });
    expect(suppressed.kind === 'available' && suppressed.result).toBeUndefined();
  });

  it('answers expired for an admitted operation nothing holds, and unknown for any other ID', async () => {
    const h = harness();
    h.registry.reserveReview('op-spent');
    h.registry.release('op-spent');
    expect(await h.results.read('op-spent')).toEqual({ kind: 'expired', operationId: 'op-spent' });
    expect(await h.results.read('op-never')).toEqual({ kind: 'unknown', operationId: 'op-never' });
  });

  it('wraps a read in the v2 envelope, an expired one with no provider and no result, within a budget', async () => {
    const h = harness();
    h.registry.admit('op-1', 'd1');
    h.registry.settle('op-1', completed('op-1', RESULT), true);
    const read = await h.results.read('op-1');
    if (read.kind !== 'available') throw new Error('expected a result');
    expect(h.results.envelope(read)).toEqual({
      apiVersion: 2,
      operationId: 'op-1',
      providerId: 'mongodb',
      payloadAvailability: 'live',
      result: { version: 1, providerId: 'mongodb', value: [{ _id: 1 }] },
      projection: { complete: true }
    });
    // The caller's budget is the one held.
    expect(h.results.envelope(read, 50).projection).toMatchObject({ complete: false });
    expect(h.results.envelope({ kind: 'expired', operationId: 'op-x' })).toEqual({
      apiVersion: 2,
      operationId: 'op-x',
      payloadAvailability: 'expired',
      projection: { complete: false }
    });
  });
});

describe('the outcome of a read', () => {
  const read = (patch: Partial<AvailableRead>): AvailableRead =>
    ({
      kind: 'available',
      operationId: 'op',
      target: { connectionId: 'c1' },
      payloadAvailability: 'stored',
      providerId: 'postgresql',
      ...patch
    }) as AvailableRead;
  const failed: SqlResult = {
    ...PG_RESULT,
    status: 'error',
    error: { code: 'QUERY_FAILED', message: 'relation "x" does not exist', retryable: false }
  };

  it("names a PostgreSQL failure by its safe message, and MongoDB's by its text", () => {
    expect(resultErrorText(read({ result: failed }))).toBe('relation "x" does not exist');
    expect(resultErrorText(read({ result: PG_RESULT }))).toBeUndefined();
    expect(resultErrorText(read({ providerId: 'mongodb', result: { error: 'boom' } }))).toBe(
      'boom'
    );
  });

  it('takes the status first, then the failure text', () => {
    expect(resultOutcome(read({ status: 'cancelled', result: failed }))).toBe('cancelled');
    expect(resultOutcome(read({ result: failed }))).toBe('error');
    expect(resultOutcome(read({ result: PG_RESULT }))).toBe('success');
    expect(resultOutcome(read({ status: 'rejected', result: failed }))).toBe('error');
  });
});

describe('providerLatestOperation', () => {
  const tab = (patch: Partial<ProviderQueryTab>) =>
    ({ type: 'provider-query', ...patch }) as ProviderQueryTab;

  it('names the run in flight first, then the run that wrote the result', () => {
    const result = { ...PG_RESULT, operationId: 'op-done' };
    expect(
      providerLatestOperation(
        tab({ execution: { operationId: 'op-now', startedAt: '2026-10-22T00:00:00.000Z' }, result })
      )
    ).toBe('op-now');
    expect(providerLatestOperation(tab({ result }))).toBe('op-done');
    expect(providerLatestOperation(tab({ result: { unavailable: 'version' } }))).toBeUndefined();
    expect(providerLatestOperation(tab({}))).toBeUndefined();
  });
});

describe('a write no outcome and no tab keeps', () => {
  it("a deleted profile's write answers nothing, from its receipt or its draft", async () => {
    const h = harness(
      {},
      {},
      {
        'op-gone': {
          tabId: 't9',
          connectionId: 'c1',
          database: 'shop',
          result: PG_RESULT,
          session: false
        }
      },
      {
        'op-gone': {
          operationId: 'op-gone',
          connectionId: null,
          providerId: 'postgresql',
          requestDigest: 'd',
          submittedDigest: 's',
          modifiedByUser: false,
          requesterId: 'mcp',
          targetConnectionId: 'c1',
          configRevision: 3,
          targetDatabase: 'shop',
          sourceTabId: null,
          origin: 'mcp',
          phase: 'committed',
          command: 'DELETE',
          affectedRows: '4',
          createdAt: 1,
          updatedAt: 2
        }
      }
    );
    expect((await h.results.read('op-gone')).kind).not.toBe('available');
  });

  it('answers from its receipt: the outcome, the command, the count, its target and its digests', async () => {
    const receipt: WriteReceipt = {
      operationId: 'op-w',
      connectionId: 'c1',
      providerId: 'postgresql',
      requestDigest: 'd',
      submittedDigest: 's',
      modifiedByUser: false,
      requesterId: 'mcp',
      targetConnectionId: 'c1',
      configRevision: 3,
      targetDatabase: 'shop',
      sourceTabId: null,
      origin: 'mcp',
      phase: 'committed',
      command: 'DELETE',
      affectedRows: '4',
      createdAt: 1,
      updatedAt: 2
    };
    const h = harness({}, {}, {}, { 'op-w': receipt });
    const read = await h.results.read('op-w');
    expect(read).toMatchObject({
      kind: 'available',
      providerId: 'postgresql',
      // The rows are gone, never empty; the identity stays.
      payloadAvailability: 'expired',
      // An unedited write ran what it was sent with: the executed digest is the submitted one,
      // never the run's own execution digest.
      receipt: { submittedDigest: 's', executedDigest: 's', modifiedByUser: false },
      status: 'success',
      target: { connectionId: 'c1', database: 'shop' },
      result: {
        writeOutcome: 'committed',
        payload: { kind: 'command', command: 'DELETE', affectedRows: '4' }
      }
    });
    // An unknown receipt answers unknown.
    const lost = harness(
      {},
      {},
      {},
      { 'op-u': { ...receipt, operationId: 'op-u', phase: 'unknown' } }
    );
    expect(await lost.results.read('op-u')).toMatchObject({ status: 'unknown' });
    expect(await h.results.read('op-none')).toEqual({ kind: 'unknown', operationId: 'op-none' });
  });

  it("a user's own write answers its outcome and no digest", async () => {
    const receipt = {
      operationId: 'op-mine',
      connectionId: 'c1',
      providerId: 'postgresql',
      requestDigest: 'd',
      submittedDigest: 's',
      modifiedByUser: false,
      requesterId: 'user',
      targetConnectionId: 'c1',
      configRevision: 3,
      targetDatabase: 'shop',
      sourceTabId: 't1',
      origin: 'user',
      phase: 'committed',
      command: 'UPDATE',
      affectedRows: '1',
      createdAt: 1,
      updatedAt: 2
    } as WriteReceipt;
    const h = harness({}, {}, {}, { 'op-mine': receipt });
    const read = await h.results.read('op-mine');
    expect(read).toMatchObject({
      kind: 'available',
      status: 'success',
      result: { requestDigest: '' }
    });
    expect(read).not.toHaveProperty('receipt');
  });
});

describe("no digest of the user's values reaches an assistant", () => {
  const receiptOf = (over: Partial<WriteReceipt>): WriteReceipt =>
    ({
      operationId: 'op-e',
      connectionId: 'c1',
      providerId: 'postgresql',
      requestDigest: 'd-user-values',
      submittedDigest: 's',
      modifiedByUser: true,
      requesterId: 'mcp',
      targetConnectionId: 'c1',
      configRevision: 3,
      targetDatabase: 'shop',
      sourceTabId: 't1',
      origin: 'mcp',
      phase: 'committed',
      command: 'UPDATE',
      affectedRows: '1',
      createdAt: 1,
      updatedAt: 2,
      ...over
    }) as WriteReceipt;

  it("an assistant's write the user edited answers no executed digest, from its receipt", async () => {
    const h = harness({}, {}, {}, { 'op-e': receiptOf({}) });
    const read = await h.results.read('op-e');
    expect(read).toMatchObject({
      kind: 'available',
      receipt: { submittedDigest: 's', modifiedByUser: true },
      result: { requestDigest: '' }
    });
    expect(JSON.stringify(read)).not.toContain('d-user-values');
  });

  it('a tab result the restart rebuilt from such a receipt, with no mark, gives no digest either', async () => {
    for (const over of [{}, { requesterId: 'user', modifiedByUser: false, origin: 'user' }]) {
      const rebuilt: SqlResult = {
        ...PG_RESULT,
        operationId: 'op-e',
        requestDigest: 'd-user-values',
        statementClass: 'dml',
        command: 'UPDATE',
        affectedRows: '1',
        writeOutcome: 'committed',
        payload: { kind: 'command', command: 'UPDATE', affectedRows: '1' }
      };
      const h = harness(
        {},
        {},
        {
          'op-e': {
            tabId: 't1',
            connectionId: 'c1',
            database: 'shop',
            result: rebuilt,
            session: false
          }
        },
        { 'op-e': receiptOf(over as Partial<WriteReceipt>) }
      );
      const read = await h.results.read('op-e');
      expect(read).toMatchObject({ kind: 'available', result: { requestDigest: '' } });
      expect(JSON.stringify(read)).not.toContain('d-user-values');
    }
  });

  it("an assistant's own write, not edited, keeps both digests", async () => {
    const h = harness({}, {}, {}, { 'op-e': receiptOf({ modifiedByUser: false }) });
    expect(await h.results.read('op-e')).toMatchObject({
      receipt: { submittedDigest: 's', executedDigest: 's', modifiedByUser: false },
      result: { requestDigest: 'd-user-values' }
    });
  });
});

describe('a statement of a Manual-commit transaction', () => {
  it('an assistant reads none of its rows: they may be changes no other session sees', () => {
    const result = {
      version: 1,
      providerId: 'postgresql',
      operationId: 'op-1',
      requestDigest: 'd',
      status: 'success',
      executedAt: '2026-10-27T00:00:00.000Z',
      executionTimeMs: 1,
      connectionTimeMs: 0,
      resultLimit: 1000,
      statementClass: 'read',
      inTransaction: true,
      payload: {
        kind: 'tabular',
        columns: [],
        rows: [['uncommitted']],
        completeness: {
          rowsComplete: true,
          valuesComplete: true,
          reason: 'complete',
          continuation: null,
          rerunRequired: false
        }
      }
    } as const;
    const read = assistantResult(result as never);
    expect(read.payload?.kind === 'tabular' && read.payload.rows).toEqual([]);
    expect(read.rowsWithheld).toBe(true);
    expect(read.requestDigest).toBe('d');
    // With bound values the digest goes too: both rules hold.
    const bound = assistantResult({
      ...result,
      boundValues: true,
      status: 'error',
      payload: undefined,
      error: { code: 'DATABASE_ERROR', message: 'value 42 is bad', detail: '42', retryable: false }
    } as never);
    expect(bound.requestDigest).toBe('');
    expect(bound.inTransaction).toBe(true);
    expect(bound.error?.message).not.toContain('42');
    expect(bound.error?.detail).toBeUndefined();
  });
});
