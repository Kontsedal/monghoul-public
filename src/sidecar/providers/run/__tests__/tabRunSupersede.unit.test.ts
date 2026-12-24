import { describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { withAbort } from '@sidecar/platform/abort';
import {
  createMongoQueryExecutor,
  type MongoRunRequest,
  mongoRunInput
} from '@sidecar/providers/mongodb/script/mongoQueryExecutor';
import { QueryCancelledError } from '@sidecar/providers/run/abortReasons';
import { QueryRunCoordinator } from '@sidecar/providers/run/queryRunCoordinator';

/**
 * A newer run of a tab supersedes the older one.
 *
 * The tab row is the only path a result has to the screen. Two runs overlap on one tab when the
 * shortcut is pressed during a run, when a Run follows a Load More, or when an assistant's run and
 * a user's Run meet on one tab. If the older run ended last, it would put its result over the
 * newer one. The coordinator stops it, as Stop does, and only the newest run writes the tab.
 *
 * The pool is a stand-in that holds each connect on a gate, so the order the runs end in is the
 * test's choice. The URI is unroutable: nothing here may reach a server.
 */

const CONNECTION = {
  id: 'c1',
  name: 'Local',
  uri: 'mongodb://198.51.100.1:27017'
} as unknown as ConnectionData;

const FAKE_CLIENT = { db: () => ({}) };

interface Gate {
  promise: Promise<void>;
  open: () => void;
}

function gate(): Gate {
  let open = () => {};
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

type TabWrite =
  | { kind: 'executing'; tabId: string; operationId?: string }
  | { kind: 'result'; tabId: string; result: unknown };

function makeCoordinator(
  options: { holdExecuting?: Record<string, Gate>; connects?: Gate[] } = {}
) {
  const tabWrites: TabWrite[] = [];
  const workspaceModel = {
    setTabExecuting: async (tabId: string, operationId?: string) => {
      await options.holdExecuting?.[operationId ?? '']?.promise;
      tabWrites.push({ kind: 'executing', tabId, operationId });
    },
    setTabResult: async (tabId: string, result: unknown) => {
      tabWrites.push({ kind: 'result', tabId, result });
      return true;
    }
  };
  const stopFns = new Map<string, () => void>();
  const stopped: string[] = [];
  const operationsModel = {
    register: (id: string, stopFn: () => void) => {
      stopFns.set(id, stopFn);
    },
    stop: (id: string) => {
      const stopFn = stopFns.get(id);
      if (!stopFn) return false;
      stopFns.delete(id);
      stopped.push(id);
      stopFn();
      return true;
    },
    complete: (id: string) => {
      stopFns.delete(id);
    },
    markAsFailed: (id: string) => {
      stopFns.delete(id);
    },
    operations: new Map()
  };
  let call = 0;
  const connectionPool = {
    getOrCreate: (_connection: unknown, signal?: AbortSignal) => {
      const held = options.connects?.[call++]?.promise ?? Promise.resolve();
      const connected = held.then(() => FAKE_CLIENT as never);
      return signal ? withAbort(connected, signal) : connected;
    }
  };
  const coordinator = new QueryRunCoordinator({
    workspaceModel: workspaceModel as never,
    operationsModel: operationsModel as never
  });
  coordinator.register(createMongoQueryExecutor({ connectionPool: connectionPool as never }));
  return { coordinator, tabWrites, stopped, registered: stopFns };
}

function run(operationId: string, code: string, tabId = 't1') {
  const request: MongoRunRequest = {
    operationId,
    tabId,
    connection: CONNECTION,
    database: 'shop',
    text: code,
    owner: { kind: 'user' },
    authorization: { kind: 'user' },
    policy: { sandboxOrigin: 'user', logOrigin: 'user', bypassWriteProtection: false }
  };
  return mongoRunInput(request);
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const results = (writes: TabWrite[]) => writes.filter((w) => w.kind === 'result');

describe('QueryRunCoordinator: a newer run on the same tab', () => {
  it('cancels the older run, and only the newer result reaches the tab', async () => {
    const olderConnects = gate();
    const { coordinator, tabWrites, stopped, registered } = makeCoordinator({
      connects: [olderConnects]
    });

    const older = coordinator.run(run('op-older', "'older'"));
    while (!registered.has('op-older')) await settle();

    const newer = await coordinator.run(run('op-newer', "'newer'"));
    // Let the older run go as if its connect had finished last.
    olderConnects.open();
    const olderOutcome = await older;

    // The older run finished last, and it must not be the result on screen.
    expect(results(tabWrites)).toEqual([{ kind: 'result', tabId: 't1', result: newer.result }]);
    expect(newer.result.value).toBe('newer');
    expect(stopped).toEqual(['op-older']);
    // The older caller still gets its own answer, never the newer run's.
    expect(olderOutcome.result.error).toBe(new QueryCancelledError().message);
    expect(olderOutcome.state === 'completed' && olderOutcome.published).toBe(false);
  });

  it('cancels an older run that registers after the newer one started', async () => {
    // The newer run stops nothing here, because the older run has no operation yet. The older
    // run checks when it registers, and cancels itself.
    const olderExecuting = gate();
    const newerConnects = gate();
    const { coordinator, tabWrites, stopped } = makeCoordinator({
      holdExecuting: { 'op-older': olderExecuting },
      // The older run never reaches the pool; the newer one takes the first gate.
      connects: [newerConnects]
    });

    const older = coordinator.run(run('op-older', "'older'"));
    const newer = coordinator.run(run('op-newer', "'newer'"));
    await settle();
    expect(stopped).toEqual([]);

    olderExecuting.open();
    const olderOutcome = await older;
    expect(olderOutcome.result.error).toBe(new QueryCancelledError().message);

    newerConnects.open();
    const newerOutcome = await newer;
    expect(results(tabWrites)).toEqual([
      { kind: 'result', tabId: 't1', result: newerOutcome.result }
    ]);
  });

  it('leaves a run on another tab alone', async () => {
    const { coordinator, tabWrites, stopped } = makeCoordinator();

    const [first, second] = await Promise.all([
      coordinator.run(run('op-1', "'one'", 't1')),
      coordinator.run(run('op-2', "'two'", 't2'))
    ]);

    expect(stopped).toEqual([]);
    // The two runs are parallel, so either may store its result first.
    const byTab = (writes: ReturnType<typeof results>) =>
      [...writes].sort((a, b) => String(a.tabId).localeCompare(String(b.tabId)));
    expect(byTab(results(tabWrites))).toEqual([
      { kind: 'result', tabId: 't1', result: first.result },
      { kind: 'result', tabId: 't2', result: second.result }
    ]);
  });
});
