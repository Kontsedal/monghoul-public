import { describe, expect, it } from 'bun:test';
import type { RunOwner } from '@shared/providers/queryRun';
import { startTransportGeneration } from '@sidecar/mcp/transport/transportGeneration';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import {
  InvalidOperationIdError,
  OperationExpiredError,
  RequestConflictError
} from '@sidecar/providers/providerUnavailable';
import { QueryCancelledError, QueryTimeoutError } from '@sidecar/providers/run/abortReasons';
import {
  type ExecutorOutcome,
  PROVIDER_MISMATCH_TEXT,
  type QueryExecutor,
  QueryRunCoordinator,
  type QueryRunInput
} from '@sidecar/providers/run/queryRunCoordinator';
import type { RunAuthorizer } from '@sidecar/providers/run/runAuthorization';
import { rejection } from '@tests/helpers/rejection';

/**
 * The run coordinator with a test-only provider.
 *
 * The provider is a key-value store: its request has a key and no database, no text and no SQL,
 * and its result has no rows. It runs through registration, cancellation, supersession and
 * publication with no cast to a MongoDB or SQL type, as the shared contracts must allow.
 */

interface KeyValueRequest {
  providerId: 'test-key-value';
  kind: 'native';
  key: string;
}

interface KeyValueProfile {
  id: string;
  providerId: 'test-key-value';
  responseByteCap: number;
}

type KeyValueInput = QueryRunInput<KeyValueRequest, { readOnly: true }, KeyValueProfile>;

interface Harness {
  coordinator: QueryRunCoordinator;
  operations: OperationsModel;
  writes: Array<{ kind: 'executing' | 'result'; tabId: string; value?: unknown }>;
  logRows: Array<Record<string, unknown>>;
  gates: Map<string, () => void>;
  signals: Map<string, AbortSignal>;
}

function harness(
  options: {
    tabGone?: boolean;
    executorThrows?: boolean;
    logStoreDown?: boolean;
    /** The tab result write throws, every time. */
    resultStoreDown?: boolean;
    /** The operations store throws on every settlement, so the run itself throws. */
    settleDown?: boolean;
    /** The log row begins and cannot end. */
    finishDown?: boolean;
    /** The executor's end fields throw; the owner works. */
    logFinishThrows?: boolean;
    authorize?: RunAuthorizer;
  } = {}
): Harness {
  const writes: Harness['writes'] = [];
  const logRows: Harness['logRows'] = [];
  const gates = new Map<string, () => void>();
  const signals = new Map<string, AbortSignal>();
  const operations = new OperationsModel();
  if (options.settleDown) {
    operations.complete = () => {
      throw new Error('operations store down');
    };
    operations.markAsFailed = () => {
      throw new Error('operations store down');
    };
  }
  const coordinator = new QueryRunCoordinator({
    ...(options.authorize === undefined ? {} : { authorize: options.authorize }),
    workspaceModel: {
      setTabExecuting: async (tabId: string) => {
        writes.push({ kind: 'executing', tabId });
      },
      setTabResult: async (tabId: string, result: { value?: unknown }) => {
        if (options.resultStoreDown) throw new Error('result store down');
        if (options.tabGone) return false;
        writes.push({ kind: 'result', tabId, value: result.value });
        return true;
      }
    } as never,
    operationsModel: operations,
    operationLogs: {
      // One row per begin; finish merges into it (the owner's compare-and-set: once).
      begin: (row: Record<string, unknown>) => {
        if (options.logStoreDown) throw new Error('log store down');
        logRows.push({ ...row, ended: false });
        return { logId: `log-${logRows.length}` };
      },
      finish: async (operationId: string, end: Record<string, unknown>) => {
        if (options.logStoreDown || options.finishDown) throw new Error('log store down');
        const row = logRows.find((r) => r['operationId'] === operationId && r['ended'] === false);
        if (row) Object.assign(row, end, { ended: true });
        return row !== undefined;
      }
    } as never
  });
  const executor: QueryExecutor<KeyValueRequest, { readOnly: true }, KeyValueProfile> = {
    providerId: 'test-key-value',
    describe: (input) => ({ title: `Get ${input.request.key}`, progress: 'Reading…' }),
    digest: (input) => `kv:${input.request.key}`,
    refuse: (input) =>
      input.request.key === 'forbidden' ? { message: 'That key is not readable.' } : undefined,
    storesDocuments: () => true,
    async execute(input, ctx) {
      if (options.executorThrows) throw new Error('executor broke');
      signals.set(ctx.operationId, ctx.signal);
      await new Promise<void>((resolve, reject) => {
        gates.set(ctx.operationId, resolve);
        ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason), { once: true });
      }).catch(() => {});
      if (ctx.signal.aborted) {
        const reason = ctx.signal.reason;
        const message = reason instanceof Error ? reason.message : 'aborted';
        return {
          status: reason instanceof QueryTimeoutError ? 'error' : 'cancelled',
          message,
          result: { error: message }
        } satisfies ExecutorOutcome;
      }
      return { status: 'success', result: { value: `value of ${input.request.key}` } };
    },
    logStart(input) {
      return {
        providerId: 'test-key-value',
        origin: input.origin,
        target: { kind: 'saved', version: 1, profileId: input.profile.id, label: 'KV' }
      };
    },
    async logFinish(_input, outcome, meta) {
      if (options.logFinishThrows) throw new Error('end fields broke');
      return {
        state: outcome.status,
        durationMs: meta.durationMs,
        ...(meta.superseded ? { reason: 'superseded' as const } : {})
      };
    },
    track: () => {}
  };
  coordinator.register(executor);
  return { coordinator, operations, writes, logRows, gates, signals };
}

function input(
  operationId: string,
  key: string,
  options: { tabId?: string; owner?: RunOwner; timeoutMs?: number } = {}
): KeyValueInput {
  return {
    operationId,
    ...(options.tabId === undefined ? {} : { tabId: options.tabId }),
    profile: { id: 'kv1', providerId: 'test-key-value', responseByteCap: 4096 },
    configRevision: 1,
    request: { providerId: 'test-key-value', kind: 'native', key },
    origin: 'user',
    owner: options.owner ?? { kind: 'user' },
    policy: { readOnly: true },
    authorization: { kind: 'user' },
    executionOptions: { resultLimit: 1, timeoutMs: options.timeoutMs ?? 10_000 },
    publication: 'query-result'
  };
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

async function untilRegistered(h: Harness, id: string): Promise<void> {
  while (!h.gates.has(id)) await tick();
}

describe('QueryRunCoordinator with a test-only provider', () => {
  it('runs, publishes to its tab and settles once', async () => {
    const h = harness();
    const pending = h.coordinator.run(input('op-1', 'a', { tabId: 't1' }));
    await untilRegistered(h, 'op-1');
    h.gates.get('op-1')!();
    const outcome = await pending;

    expect(outcome).toMatchObject({
      state: 'completed',
      status: 'success',
      published: true,
      operationLogId: 'log-1',
      result: { value: 'value of a' }
    });
    expect(h.writes).toEqual([
      { kind: 'executing', tabId: 't1' },
      { kind: 'result', tabId: 't1', value: 'value of a' }
    ]);
    expect(h.logRows).toHaveLength(1);
    expect(h.operations.operations.get('op-1')?.taskInfo.status).toBe('completed');
  });

  it("a run with activity 'none' makes no log row and settles as any run", async () => {
    const h = harness();
    const pending = h.coordinator.run({
      ...input('op-batch', 'a', { owner: { kind: 'job', operationId: 'op-import' } }),
      activity: 'none'
    });
    await untilRegistered(h, 'op-batch');
    h.gates.get('op-batch')?.();
    const outcome = await pending;
    expect(outcome).toMatchObject({ state: 'completed', status: 'success' });
    expect(outcome.state === 'completed' && outcome.operationLogId).toBeUndefined();
    expect(h.logRows).toEqual([]);
    expect(h.operations.operations.get('op-batch')?.taskInfo.status).toBe('completed');
  });

  it('an ephemeral run keeps no outcome and frees its identity', async () => {
    const h = harness();
    const before = h.coordinator.registry.stats();
    const pending = h.coordinator.run({
      ...input('op-batch', 'a', { owner: { kind: 'job', operationId: 'op-import' } }),
      activity: 'none',
      ephemeral: true
    });
    await untilRegistered(h, 'op-batch');
    h.gates.get('op-batch')?.();
    expect(await pending).toMatchObject({ state: 'completed', status: 'success' });
    expect(h.coordinator.registry.lookup('op-batch').kind).toBe('unknown');
    expect(h.coordinator.registry.stats()).toEqual(before);
  });

  it('cancels through the operation and settles cancelled', async () => {
    const h = harness();
    const pending = h.coordinator.run(input('op-1', 'a'));
    await untilRegistered(h, 'op-1');

    expect(h.coordinator.stop('op-1')).toBe(true);
    const outcome = await pending;
    expect(outcome.state === 'completed' && outcome.status).toBe('cancelled');
    expect(h.signals.get('op-1')?.reason).toBeInstanceOf(QueryCancelledError);
  });

  it('aborts at the deadline with the timeout reason', async () => {
    const h = harness();
    const outcome = await h.coordinator.run(input('op-1', 'a', { timeoutMs: 20 }));

    expect(outcome.state === 'completed' && outcome.status).toBe('error');
    expect(h.signals.get('op-1')?.reason).toBeInstanceOf(QueryTimeoutError);
  });

  it('a newer run supersedes the older one on the same tab, and the older writes nothing', async () => {
    const h = harness();
    const older = h.coordinator.run(input('op-old', 'a', { tabId: 't1' }));
    await untilRegistered(h, 'op-old');
    const newer = h.coordinator.run(input('op-new', 'b', { tabId: 't1' }));
    await untilRegistered(h, 'op-new');
    h.gates.get('op-new')!();
    const [olderOutcome, newerOutcome] = await Promise.all([older, newer]);

    expect(olderOutcome).toMatchObject({ status: 'cancelled', published: false });
    expect(newerOutcome).toMatchObject({ status: 'success', published: true });
    expect(h.writes.filter((w) => w.kind === 'result')).toEqual([
      { kind: 'result', tabId: 't1', value: 'value of b' }
    ]);
    expect(h.logRows[0]).toMatchObject({
      operationId: 'op-old',
      state: 'cancelled',
      reason: 'superseded'
    });
    expect(h.operations.operations.get('op-old')?.taskInfo.status).toBe('cancelled');
  });

  it('a refusal registers nothing and stops nothing', async () => {
    const h = harness();
    const older = h.coordinator.run(input('op-old', 'a', { tabId: 't1' }));
    await untilRegistered(h, 'op-old');
    const refused = await h.coordinator.run(input('op-no', 'forbidden', { tabId: 't1' }));

    // The tab belongs to the run in flight, so the refusal is not on it.
    expect(refused).toMatchObject({
      state: 'rejected',
      message: 'That key is not readable.',
      published: false
    });
    expect(h.operations.operations.has('op-no')).toBe(false);
    expect(h.operations.operations.get('op-old')?.taskInfo.status).toBe('running');
    // Only the run in flight has a row: a refusal begins none.
    expect(h.logRows.map((row) => row['operationId'])).toEqual(['op-old']);
    h.gates.get('op-old')!();
    await older;
  });

  it('a run whose tab is gone publishes nothing and still settles', async () => {
    const h = harness({ tabGone: true });
    const pending = h.coordinator.run(input('op-1', 'a', { tabId: 't-gone' }));
    await untilRegistered(h, 'op-1');
    h.gates.get('op-1')!();
    const outcome = await pending;

    expect(outcome).toMatchObject({ status: 'success', published: false });
    expect(h.operations.operations.get('op-1')?.taskInfo.status).toBe('completed');
  });

  it('an executor that throws still gives one failed settlement', async () => {
    const h = harness({ executorThrows: true });
    const outcome = await h.coordinator.run(input('op-1', 'a'));

    expect(outcome).toMatchObject({ status: 'error', result: { error: 'executor broke' } });
    expect(h.logRows).toHaveLength(1);
    expect(h.operations.operations.get('op-1')?.taskInfo.status).toBe('failed');
  });

  it('a log store that fails does not fail the run, which settles with no row', async () => {
    const h = harness({ logStoreDown: true });
    const pending = h.coordinator.run(input('op-1', 'a', { tabId: 't1' }));
    await untilRegistered(h, 'op-1');
    h.gates.get('op-1')!();

    const outcome = await pending;
    expect(outcome).toMatchObject({ state: 'completed', status: 'success', published: true });
    expect(outcome).not.toHaveProperty('operationLogId');
    expect(h.operations.operations.get('op-1')?.taskInfo.status).toBe('completed');
  });

  it('a log row that cannot end does not fail the run either', async () => {
    const h = harness({ finishDown: true });
    const pending = h.coordinator.run(input('op-1', 'a', { tabId: 't1' }));
    await untilRegistered(h, 'op-1');
    h.gates.get('op-1')!();

    expect(await pending).toMatchObject({
      state: 'completed',
      status: 'success',
      published: true,
      operationLogId: 'log-1'
    });
    expect(h.operations.operations.get('op-1')?.taskInfo.status).toBe('completed');
  });

  it('a detailed end that fails still ends the row with its state', async () => {
    const h = harness({ logFinishThrows: true });
    const pending = h.coordinator.run(input('op-1', 'a', { tabId: 't1' }));
    await untilRegistered(h, 'op-1');
    h.gates.get('op-1')!();

    expect(await pending).toMatchObject({ status: 'success', operationLogId: 'log-1' });
    expect(h.logRows).toEqual([
      expect.objectContaining({ operationId: 'op-1', state: 'success', ended: true })
    ]);
  });

  it('begins the row when it registers, as a running query of its identity', async () => {
    const h = harness();
    // A generation of its own: another suite in the process may have ended a fixed number.
    const generation = startTransportGeneration();
    const tab = h.coordinator.run(input('op-tab', 'a', { tabId: 't1' }));
    const mcp = h.coordinator.run(
      input('op-mcp', 'b', {
        owner: { kind: 'mcp', transportGeneration: generation, sessionId: 's' }
      })
    );
    const job = h.coordinator.run(
      input('op-job', 'c', { owner: { kind: 'job', operationId: 'op-export' } })
    );
    await untilRegistered(h, 'op-tab');
    await untilRegistered(h, 'op-mcp');
    await untilRegistered(h, 'op-job');

    // Begun before the run ends: the rows exist, running, with no end yet.
    const row = (id: string) => h.logRows.find((r) => r['operationId'] === id);
    expect(
      ['op-tab', 'op-mcp', 'op-job'].map((id) => [row(id)?.['state'], row(id)?.['ended']])
    ).toEqual([
      ['running', false],
      ['running', false],
      ['running', false]
    ]);
    expect(row('op-tab')).toMatchObject({
      operationId: 'op-tab',
      parentOperationId: null,
      providerId: 'test-key-value',
      category: 'query',
      action: 'execute',
      origin: 'user',
      source: 'editor',
      connectionId: 'kv1',
      target: { kind: 'saved', profileId: 'kv1' }
    });
    expect(row('op-mcp')).toMatchObject({ source: 'mcp', parentOperationId: null });
    expect(row('op-job')).toMatchObject({ source: 'background', parentOperationId: 'op-export' });

    for (const id of ['op-tab', 'op-mcp', 'op-job']) h.gates.get(id)!();
    await Promise.all([tab, mcp, job]);
    expect(h.logRows.map((r) => [r['state'], r['ended']])).toEqual([
      ['success', true],
      ['success', true],
      ['success', true]
    ]);
    // One monotonic clock for the start and the end: a mixed pair is huge.
    for (const r of h.logRows) {
      expect(r['durationMs']).toBeGreaterThanOrEqual(0);
      expect(r['durationMs']).toBeLessThan(60_000);
    }
  });

  it('a failed publication ends the row once, as failed', async () => {
    const h = harness({ resultStoreDown: true });
    const pending = h.coordinator.run(input('op-1', 'a', { tabId: 't1' }));
    await untilRegistered(h, 'op-1');
    h.gates.get('op-1')!();

    expect(await pending).toMatchObject({ status: 'error', published: false });
    expect(h.logRows.map((row) => [row['state'], row['ended']])).toEqual([['error', true]]);
    expect(h.operations.operations.get('op-1')?.taskInfo.status).toBe('failed');
  });

  it('records the owner, and an MCP owner gives the transport generation', async () => {
    const h = harness();
    const generation = startTransportGeneration();
    const mcp = h.coordinator.run(
      input('op-mcp', 'a', {
        owner: { kind: 'mcp', transportGeneration: generation, sessionId: 's1' }
      })
    );
    const user = h.coordinator.run(input('op-user', 'b'));
    await untilRegistered(h, 'op-mcp');
    await untilRegistered(h, 'op-user');

    const mcpRecord = h.operations.operations.get('op-mcp')?.taskInfo;
    const userRecord = h.operations.operations.get('op-user')?.taskInfo;
    expect(mcpRecord?.owner).toEqual({
      kind: 'mcp',
      transportGeneration: generation,
      sessionId: 's1'
    });
    expect(mcpRecord?.transportGeneration).toBe(generation);
    expect(userRecord?.owner).toEqual({ kind: 'user' });
    expect(userRecord?.transportGeneration).toBeUndefined();
    // The owner stays on the server: the record the renderer sees has none.
    expect(h.operations.getAll().find((o) => o.id === 'op-mcp')).not.toHaveProperty('owner');

    h.gates.get('op-mcp')!();
    h.gates.get('op-user')!();
    await Promise.all([mcp, user]);
  });

  it('refuses a request for a provider no executor registered, before registration', async () => {
    const h = harness();
    const outcome = await h.coordinator.run({
      ...input('op-1', 'a'),
      request: { providerId: 'other', kind: 'native', key: 'a' } as never
    });

    expect(outcome).toMatchObject({ state: 'rejected', message: PROVIDER_MISMATCH_TEXT });
    expect(h.operations.operations.has('op-1')).toBe(false);
  });

  it('refuses a profile of another provider than the request names', async () => {
    const h = harness();
    const outcome = await h.coordinator.run({
      ...input('op-1', 'a'),
      profile: { id: 'm1', providerId: 'mongodb' } as never
    });

    expect(outcome).toMatchObject({ state: 'rejected', message: PROVIDER_MISMATCH_TEXT });
  });

  it('a refused claim releases the review it reserved, so it blocks no rotation', async () => {
    const h = harness();
    const operationId = h.coordinator.reserveReview();
    await h.coordinator.run({
      ...input(operationId, 'a'),
      request: { providerId: 'other', kind: 'native', key: 'a' } as never
    });

    expect(h.coordinator.registry.lookup(operationId)).toEqual({ kind: 'expired' });
  });

  it('a retried ID while it runs answers with the same run and starts no second one', async () => {
    const h = harness();
    const first = h.coordinator.run(input('op-1', 'a'));
    await untilRegistered(h, 'op-1');
    const retry = h.coordinator.run(input('op-1', 'a'));
    h.gates.get('op-1')!();
    const [a, b] = await Promise.all([first, retry]);

    expect(b).toBe(a);
    expect(h.logRows).toHaveLength(1);
  });

  it('a retried tabless ID after it settled answers with the kept outcome', async () => {
    const h = harness();
    const first = h.coordinator.run(input('op-1', 'a'));
    await untilRegistered(h, 'op-1');
    h.gates.get('op-1')!();
    const outcome = await first;

    expect(await h.coordinator.run(input('op-1', 'a'))).toBe(outcome);
    expect(h.logRows).toHaveLength(1);
  });

  it('a reused ID with other input is REQUEST_CONFLICT and runs nothing', async () => {
    const h = harness();
    const first = h.coordinator.run(input('op-1', 'a'));
    await untilRegistered(h, 'op-1');

    const error = await rejection(h.coordinator.run(input('op-1', 'b')));
    expect(error).toBeInstanceOf(RequestConflictError);
    expect(h.operations.operations.size).toBe(1);
    h.gates.get('op-1')!();
    await first;
  });

  it('a retried ID after its run threw is OPERATION_EXPIRED and runs nothing', async () => {
    const h = harness({ settleDown: true });
    const pending = h.coordinator.run(input('op-1', 'a', { tabId: 't1' }));
    await untilRegistered(h, 'op-1');
    h.gates.get('op-1')!();
    await rejection(pending);

    const error = await rejection(h.coordinator.run(input('op-1', 'a', { tabId: 't1' })));
    expect(error).toBeInstanceOf(OperationExpiredError);
    expect(h.operations.operations.size).toBe(1);
  });

  it('a refused run keeps its ID: a retry gets the same refusal', async () => {
    const h = harness();
    const refused = await h.coordinator.run(input('op-no', 'forbidden'));
    expect(await h.coordinator.run(input('op-no', 'forbidden'))).toBe(refused);
  });

  it('refuses a second executor for one provider', () => {
    const h = harness();
    expect(() =>
      h.coordinator.register({ providerId: 'test-key-value' } as QueryExecutor<never, never, never>)
    ).toThrow('already registered');
  });
});

describe('the RunAuthorization check', () => {
  const mcp = {
    kind: 'mcp' as const,
    toolName: 'query_execute',
    scope: { connectionId: 'kv1', database: 'shop' }
  };

  it('refuses an MCP run the settings no longer allow, before registration, and spends its ID', async () => {
    const asked: unknown[] = [];
    const h = harness({
      authorize: (authorization) => {
        asked.push(authorization);
        return authorization.kind === 'mcp' ? 'not allowed' : undefined;
      }
    });
    const operationId = h.coordinator.reserveReview();
    const outcome = await h.coordinator.run({ ...input(operationId, 'a'), authorization: mcp });

    expect(outcome).toMatchObject({ state: 'rejected', message: 'not allowed' });
    expect(asked).toEqual([mcp]);
    expect(h.operations.operations.has(operationId)).toBe(false);
    expect(h.logRows).toHaveLength(0);
    expect(h.coordinator.registry.lookup(operationId)).toEqual({ kind: 'expired' });
  });

  it('runs a user run without asking, and an allowed MCP run', async () => {
    const asked: unknown[] = [];
    const h = harness({
      authorize: (authorization) => {
        asked.push(authorization);
        return undefined;
      }
    });
    const pending = h.coordinator.run({ ...input('op-1', 'a'), authorization: mcp });
    await untilRegistered(h, 'op-1');
    h.gates.get('op-1')!();
    expect((await pending).state).toBe('completed');
    expect(h.coordinator.authorize({ kind: 'user' })).toBeUndefined();
    expect(asked).toEqual([mcp, { kind: 'user' }]);
  });

  it('a client review ID is held by its form, then by its submission', () => {
    const h = harness();
    const id = `${h.coordinator.registry.generation}.client-1`;
    expect(h.coordinator.reserveClientReview(id, 'sub-1')).toBe('reserved');
    expect(h.coordinator.reserveClientReview(id, 'sub-1')).toBe('existing');
    expect(() => h.coordinator.reserveClientReview(id, 'sub-2')).toThrow(RequestConflictError);
    expect(() => h.coordinator.reserveClientReview('client-1', 'sub-1')).toThrow(
      InvalidOperationIdError
    );
    expect(() =>
      h.coordinator.checkClientId(`${h.coordinator.registry.generation}.ok`)
    ).not.toThrow();
  });
});

describe('every run keeps its outcome', () => {
  it('a tab run keeps its own outcome and target after a newer run of its tab', async () => {
    const h = harness();
    const first = h.coordinator.run(input('op-1', 'a', { tabId: 't1' }));
    await untilRegistered(h, 'op-1');
    h.gates.get('op-1')!();
    await first;
    const second = h.coordinator.run(input('op-2', 'b', { tabId: 't1' }));
    await untilRegistered(h, 'op-2');
    h.gates.get('op-2')!();
    await second;

    const kept = h.coordinator.registry.lookup('op-1');
    expect(kept.kind).toBe('settled');
    if (kept.kind !== 'settled') return;
    expect(kept.outcome.result).toMatchObject({ value: 'value of a' });
    expect(kept.outcome.target).toEqual({
      providerId: 'test-key-value',
      connectionId: 'kv1',
      configRevision: 1,
      tabId: 't1'
    });
  });

  it('a refused run names its target too', async () => {
    const h = harness();
    const outcome = await h.coordinator.run({
      ...input('op-1', 'a', { tabId: 't1' }),
      request: { providerId: 'other', kind: 'native', key: 'a' } as never
    });
    expect(outcome.target).toEqual({
      providerId: 'other',
      connectionId: 'kv1',
      configRevision: 1,
      tabId: 't1'
    });
  });
});

describe('retry and claim of an operation ID', () => {
  const mcp = {
    kind: 'mcp' as const,
    toolName: 'query_execute',
    scope: { connectionId: 'kv1', database: 'shop' }
  };

  it('answers a retry of a settled ID with its outcome after the scope narrowed, and writes nothing', async () => {
    let allowed = true;
    const h = harness({ authorize: () => (allowed ? undefined : 'not allowed') });
    const first = h.coordinator.run({ ...input('op-1', 'a', { tabId: 't1' }), authorization: mcp });
    await untilRegistered(h, 'op-1');
    h.gates.get('op-1')!();
    const outcome = await first;
    const writes = h.writes.length;

    allowed = false;
    const retry = await h.coordinator.run({
      ...input('op-1', 'a', { tabId: 't1' }),
      authorization: mcp
    });
    expect(retry).toEqual(outcome);
    expect(h.writes).toHaveLength(writes);
  });

  it('refuses a run that is not the claim under a waiting review’s ID', async () => {
    const h = harness();
    const operationId = h.coordinator.reserveReview();
    const error = await rejection(h.coordinator.run(input(operationId, 'a')));
    expect(error).toBeInstanceOf(RequestConflictError);
    expect(h.operations.operations.has(operationId)).toBe(false);
  });
});

describe('kept results of tab, profile and headless runs', () => {
  async function settled(h: Harness, id: string, tabId?: string) {
    const pending = h.coordinator.run(input(id, 'a', tabId === undefined ? {} : { tabId }));
    await untilRegistered(h, id);
    h.gates.get(id)!();
    await pending;
  }

  it('forgets the kept results of a closed tab, and only those', async () => {
    const h = harness();
    await settled(h, 'op-t1', 't1');
    await settled(h, 'op-t2', 't2');
    expect(h.coordinator.forgetResults({ tabId: 't1' })).toBe(1);
    expect(h.coordinator.registry.lookup('op-t1')).toEqual({ kind: 'expired' });
    expect(h.coordinator.registry.lookup('op-t2').kind).toBe('settled');
  });

  it('forgets the kept results of a deleted profile', async () => {
    const h = harness();
    await settled(h, 'op-1');
    expect(h.coordinator.forgetResults({ connectionId: 'other' })).toBe(0);
    expect(h.coordinator.forgetResults({ connectionId: 'kv1' })).toBe(1);
    expect(h.coordinator.registry.lookup('op-1')).toEqual({ kind: 'expired' });
  });

  it('keeps a tab run’s outcome to go first, and a headless run’s to stay', async () => {
    const h = harness();
    await settled(h, 'op-tab', 't1');
    await settled(h, 'op-headless');
    const entries = (
      h.coordinator.registry as unknown as {
        entries: Map<string, { kept?: { evictFirst: boolean } }>;
      }
    ).entries;
    expect(entries.get('op-tab')?.kept?.evictFirst).toBe(true);
    expect(entries.get('op-headless')?.kept?.evictFirst).toBe(false);
  });

  it('keeps a grid apply’s outcome to stay: it is the only holder of its result', async () => {
    const h = harness();
    const pending = h.coordinator.run({
      ...input('op-apply', 'a', { tabId: 't1' }),
      publication: 'mutation-receipt'
    });
    await untilRegistered(h, 'op-apply');
    h.gates.get('op-apply')!();
    await pending;
    const entries = (
      h.coordinator.registry as unknown as {
        entries: Map<string, { kept?: { evictFirst: boolean } }>;
      }
    ).entries;
    expect(entries.get('op-apply')?.kept?.evictFirst).toBe(false);
  });

  it('stamps the run’s own target on the tab result', async () => {
    const targets: unknown[] = [];
    const h = harness();
    type Write = (tabId: string, result: unknown, options: { target?: unknown }) => unknown;
    const setTabResult = (
      h.coordinator as unknown as { deps: { workspaceModel: { setTabResult: Write } } }
    ).deps.workspaceModel;
    const original = setTabResult.setTabResult;
    setTabResult.setTabResult = (tabId: string, result: unknown, options: { target?: unknown }) => {
      targets.push(options.target);
      return original(tabId, result, options);
    };
    await settled(h, 'op-1', 't1');
    expect(targets).toEqual([{ connectionId: 'kv1', configRevision: 1 }]);
  });
});
