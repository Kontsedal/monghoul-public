import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { toActivity } from '@sidecar/operations/activity/activityDecoder';
import { OperationLogsModel } from '@sidecar/operations/operationLogsModel';
import { OperationLogsRepository } from '@sidecar/operations/operationLogsRepository';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import { withAbort } from '@sidecar/platform/abort';
import * as schema from '@sidecar/platform/storage/schema';
import {
  AUTO_RUN_STOPPED_TEXT,
  createMongoQueryExecutor,
  type MongoRunRequest,
  mongoRunInput
} from '@sidecar/providers/mongodb/script/mongoQueryExecutor';
import { AUTO_RUN_NETWORK_DENIED_MESSAGE } from '@sidecar/providers/mongodb/script/sandboxGlobals';
import { RequestConflictError } from '@sidecar/providers/providerUnavailable';
import { QueryRunCoordinator } from '@sidecar/providers/run/queryRunCoordinator';
import { getTelemetry, TelemetryEvents } from '@sidecar/telemetry';
import { UIStateModel } from '@sidecar/workspace/uiState/uiStateModel';
import { UIStateRepository } from '@sidecar/workspace/uiState/uiStateRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';
import { rejection } from '@tests/helpers/rejection';

/**
 * The MongoDB executor under the run coordinator: the lifecycle half of a run, with its log row,
 * its operation, its telemetry, its connect cancel, its read preference and its sibling
 * databases.
 *
 * The client is a stand-in that records what the driver was asked; the URI is unroutable.
 */

const CONNECTION = {
  id: 'c1',
  name: 'Local',
  uri: 'mongodb://198.51.100.1:27017'
} as unknown as ConnectionData;

interface ClientLog {
  dbCalls: Array<{ name: string; options: unknown }>;
  clones: number;
  inserted: number;
  commands: number;
}

function fakeClient(log: ClientLog) {
  const cursor = (docs: unknown[]) => {
    let index = 0;
    const c: Record<string, unknown> = {
      next: async () => (index < docs.length ? docs[index++] : null),
      toArray: async () => docs.slice(index),
      close: async () => {},
      clone: () => {
        log.clones += 1;
        return { explain: async () => ({}), close: async () => {} };
      }
    };
    return c;
  };
  return {
    db: (name: string, options?: unknown) => {
      log.dbCalls.push({ name, options });
      return {
        databaseName: name,
        command: async () => {
          log.commands += 1;
          return { ok: 1 };
        },
        admin: () => ({ command: async () => ({ ok: 1 }) }),
        setProfilingLevel: async () => {
          log.commands += 1;
          return 'all';
        },
        collection: (collectionName: string) => ({
          collectionName,
          find: () => cursor([{ db: name }]),
          insertOne: async () => {
            log.inserted += 1;
            return { acknowledged: true };
          }
        })
      };
    }
  };
}

const stores: { sqlite: { close: () => void }; path: string }[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) {
    store.sqlite.close();
    cleanupTestDatabase(store.path);
  }
});

function setup(options: { connect?: Promise<void>; connection?: Partial<ConnectionData> } = {}) {
  const log: ClientLog = { dbCalls: [], clones: 0, inserted: 0, commands: 0 };
  const written: unknown[] = [];
  const operationsModel = new OperationsModel();
  // The real log owner on a test store: the cases read the rows it wrote.
  const store = createTestDatabase(`mongo-executor-${++runCount}`);
  stores.push(store);
  const logs = new OperationLogsModel(
    new OperationLogsRepository(store.db),
    new UIStateModel(new UIStateRepository(store.db))
  );
  const rows = () => store.db.select().from(schema.operationLogs).all();
  const coordinator = new QueryRunCoordinator({
    workspaceModel: {
      setTabExecuting: async () => {},
      setTabResult: async () => true
    } as never,
    operationsModel,
    operationLogs: logs.owner
  });
  coordinator.register(
    createMongoQueryExecutor({
      connectionPool: {
        getOrCreate: (_connection: unknown, signal?: AbortSignal) => {
          const connected = (options.connect ?? Promise.resolve()).then(
            () => fakeClient(log) as never
          );
          return signal ? withAbort(connected, signal) : connected;
        }
      } as never,
      operationLogsModel: { prepareQueryResponse: async () => '[stored]' } as never,
      onCollectionsWritten: (_id, list) => written.push(...list)
    })
  );
  const connection = { ...CONNECTION, ...options.connection } as ConnectionData;
  const run = (text: string, overrides: Partial<MongoRunRequest> = {}) =>
    coordinator.run(
      mongoRunInput({
        operationId: overrides.operationId ?? `op-${++runCount}`,
        connection,
        database: 'shop',
        text,
        owner: { kind: 'user' },
        authorization: { kind: 'user' },
        policy: { sandboxOrigin: 'user', logOrigin: 'user', bypassWriteProtection: false },
        ...overrides
      })
    );
  return { coordinator, operationsModel, run, log, rows, written };
}

// A plain counter: an ID with a dot would read as another generation's.
let runCount = 0;
let restore: (() => void) | undefined;
afterEach(() => {
  restore?.();
  restore = undefined;
});

describe('the MongoDB executor under the coordinator', () => {
  it('completes the operation of a successful run, with one success log row', async () => {
    const { run, operationsModel, rows } = setup();
    const outcome = await run("db.collection('orders').find()", { operationId: 'op-ok' });

    expect(outcome.state === 'completed' && outcome.status).toBe('success');
    expect(operationsModel.operations.get('op-ok')?.taskInfo.status).toBe('completed');
    expect(rows()).toHaveLength(1);
    const row = rows()[0]!;
    expect(outcome.state === 'completed' && outcome.operationLogId).toBe(row.id);
    expect(toActivity(row)).toMatchObject({
      operationId: 'op-ok',
      providerId: 'mongodb',
      category: 'query',
      action: 'execute',
      state: 'success',
      origin: 'user',
      source: 'background',
      connectionId: null,
      targetSnapshot: {
        kind: 'saved',
        profileId: 'c1',
        label: 'Local',
        native: { providerId: 'mongodb', database: 'shop', collection: 'orders' }
      },
      counts: { returned: '1' },
      capture: { request: 'stored', response: 'stored' }
    });
    expect(JSON.parse(row.providerRequest ?? '{}')).toMatchObject({
      providerId: 'mongodb',
      kind: 'javascript',
      database: 'shop',
      text: "db.collection('orders').find()"
    });
    // The legacy columns stay NULL. The response is stored.
    expect(row).toMatchObject({
      operationType: null,
      queryResponse: '[stored]',
      collectionName: null,
      dbName: null,
      connectionName: null,
      resultMetadata: null
    });
  });

  it('logs a failure with the policy log origin', async () => {
    const { run, rows, operationsModel } = setup();
    await run("throw new Error('nope')", {
      operationId: 'op-mcp',
      policy: { sandboxOrigin: 'user', logOrigin: 'mcp', bypassWriteProtection: false }
    });

    expect(toActivity(rows()[0]!)).toMatchObject({
      state: 'error',
      origin: 'mcp',
      error: { code: 'QUERY_FAILED', message: 'nope' },
      capture: { request: 'stored', response: 'unavailable' }
    });
    expect(operationsModel.operations.get('op-mcp')?.taskInfo.status).toBe('failed');
  });

  it('a Stop during the connect settles the run as cancelled, and logs it cancelled', async () => {
    let release = () => {};
    const connect = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { run, coordinator, operationsModel, rows } = setup({ connect });
    const pending = run("db.collection('orders').find()", { operationId: 'op-stop' });
    while (!operationsModel.operations.has('op-stop')) await new Promise((r) => setTimeout(r, 0));

    expect(coordinator.stop('op-stop')).toBe(true);
    const outcome = await pending;
    release();

    expect(outcome.state === 'completed' && outcome.status).toBe('cancelled');
    expect(outcome.result.error).toBe('Operation cancelled');
    expect(toActivity(rows()[0]!)).toMatchObject({
      state: 'cancelled',
      error: { code: 'OPERATION_CANCELLED' }
    });
  });

  it('a connect that fails after the deadline reports its own error, not a timeout', async () => {
    let fail: (error: Error) => void = () => {};
    const connect = new Promise<void>((_, reject) => {
      fail = reject;
    });
    const { run } = setup({ connect, connection: { timeout: 20 } });
    const pending = run("db.collection('orders').find()");
    setTimeout(() => fail(new Error('connect ECONNREFUSED 127.0.0.1:1')), 60);
    const outcome = await pending;
    expect(outcome.state === 'completed' && outcome.status).toBe('error');
    expect(outcome.result.error).toBe('connect ECONNREFUSED 127.0.0.1:1');
  });

  it('a connect that succeeds after the deadline runs nothing and reports the timeout', async () => {
    let connected: () => void = () => {};
    const connect = new Promise<void>((resolve) => {
      connected = resolve;
    });
    const { run, log } = setup({ connect, connection: { timeout: 20 } });
    const pending = run("db.collection('orders').find()");
    setTimeout(() => connected(), 60);
    const outcome = await pending;
    expect(outcome.state === 'completed' && outcome.status).toBe('error');
    expect(outcome.result.error).toContain('Query timed out');
    expect(log.dbCalls).toEqual([]);
  });

  it('passes the read preference to the database handle', async () => {
    const { run, log } = setup();
    await run("db.collection('orders').find()", { readPreference: 'secondaryPreferred' });

    expect(log.dbCalls[0]).toEqual({
      name: 'shop',
      options: { readPreference: 'secondaryPreferred' }
    });
  });

  it('opens a sibling database through the guarded path', async () => {
    const { run } = setup();
    const outcome = await run("db.getSiblingDB('other').collection('orders').find()");

    expect(outcome.result.value).toEqual([{ db: 'other' }]);
  });

  it("follows the connection's auto-explain setting", async () => {
    const on = setup();
    await on.run("db.collection('orders').find()");
    expect(on.log.clones).toBe(1);

    const off = setup({ connection: { autoExplain: false } });
    await off.run("db.collection('orders').find()");
    expect(off.log.clones).toBe(0);
  });

  it('reports the written collections, even when the run then fails', async () => {
    const { run, written } = setup();
    await run("await db.collection('orders').insertOne({}); throw new Error('after')");

    expect(written).toEqual([{ dbName: 'shop', collectionName: 'orders' }]);
  });

  it('tracks the operations the run called', async () => {
    const tracked: Array<[string, Record<string, unknown> | undefined]> = [];
    const spy = spyOn(getTelemetry(), 'track').mockImplementation((event, properties) => {
      tracked.push([event, properties as Record<string, unknown>]);
    });
    restore = () => spy.mockRestore();
    const { run } = setup();

    await run("db.collection('orders').find()");
    await run("throw new Error('x')");

    expect(tracked[0]).toEqual([
      TelemetryEvents.QUERY_EXECUTED,
      expect.objectContaining({ success: true, operation: 'find', operation_count: 1 })
    ]);
    expect(tracked[1]?.[0]).toBe(TelemetryEvents.QUERY_FAILED);
    // The engine, as the SQL engines' run events name theirs.
    expect(tracked.map(([, properties]) => properties?.['provider'])).toEqual([
      'mongodb',
      'mongodb'
    ]);
  });

  it('a superseded run logs reason superseded', async () => {
    let release = () => {};
    const connect = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { run, rows, operationsModel } = setup({ connect });
    const older = run("db.collection('orders').find()", { operationId: 'op-a', tabId: 't1' });
    while (!operationsModel.operations.has('op-a')) await new Promise((r) => setTimeout(r, 0));
    release();
    const newer = run("db.collection('orders').find()", { operationId: 'op-b', tabId: 't1' });
    await Promise.all([older, newer]);

    const olderRow = rows().find((row) => row.status === 'cancelled');
    expect(olderRow?.operationId).toBe('op-a');
    expect(JSON.parse(olderRow?.activityMetadata ?? '{}')).toMatchObject({ reason: 'superseded' });
    expect(toActivity(olderRow!)).toMatchObject({ source: 'editor' });
  });
});

describe("the executor's digest", () => {
  it('a reused ID with another cap or another bypass is REQUEST_CONFLICT', async () => {
    const { run } = setup();
    await run("db.collection('orders').find()", { operationId: 'op-digest', resultLimit: 5 });

    const otherCap = await rejection(
      run("db.collection('orders').find()", { operationId: 'op-digest', resultLimit: 6 })
    );
    expect(otherCap).toBeInstanceOf(RequestConflictError);

    const otherBypass = await rejection(
      run("db.collection('orders').find()", {
        operationId: 'op-digest',
        resultLimit: 5,
        policy: { sandboxOrigin: 'user', logOrigin: 'user', bypassWriteProtection: true }
      })
    );
    expect(otherBypass).toBeInstanceOf(RequestConflictError);
  });
});

describe('an auto-run on open', () => {
  const AUTO_RUN = {
    policy: {
      sandboxOrigin: 'autoRun' as const,
      logOrigin: 'user' as const,
      bypassWriteProtection: false
    }
  };

  it('refuses a write the text names before registration, in the stopped state', async () => {
    const { run, log, operationsModel } = setup();
    const outcome = await run("db.collection('orders').insertOne({ a: 1 })", {
      operationId: 'op-auto-1',
      ...AUTO_RUN
    });

    expect(outcome.state).toBe('rejected');
    expect(outcome.result).toMatchObject({ error: AUTO_RUN_STOPPED_TEXT, autoRunStopped: true });
    expect(log.inserted).toBe(0);
    expect(operationsModel.operations.has('op-auto-1')).toBe(false);
  });

  it('stops at a write the text hides, even when the code catches the refusal', async () => {
    const { run, log } = setup();
    const outcome = await run(
      "try { await db.collection('orders')['insert' + 'One']({}) } catch (e) {} 'went on'",
      AUTO_RUN
    );

    expect(outcome.state === 'completed' && outcome.status).toBe('error');
    expect(outcome.result).toMatchObject({ error: AUTO_RUN_STOPPED_TEXT, autoRunStopped: true });
    expect(outcome.result.value).toBeUndefined();
    expect(log.inserted).toBe(0);
  });

  it('protects every target, on a connection with no protection at all', async () => {
    const { run, log } = setup({ connection: { writeProtection: undefined } });
    await run("db.collection('orders')['insert' + 'One']({})", AUTO_RUN);
    expect(log.inserted).toBe(0);
  });

  it('ignores a bypass: nobody confirmed anything', async () => {
    const { run, log } = setup();
    const outcome = await run("db.collection('orders')['insert' + 'One']({})", {
      policy: { ...AUTO_RUN.policy, bypassWriteProtection: true }
    });
    expect(outcome.result.autoRunStopped).toBe(true);
    expect(log.inserted).toBe(0);
  });

  it('stops at db.admin(), an unlisted read command and setProfilingLevel', async () => {
    for (const code of [
      "db['ad' + 'min']().command({ ping: 1 })",
      "db.command({ ['get' + 'Log']: 'global' })",
      "db['setProfiling' + 'Level'](2)"
    ]) {
      const { run, log } = setup();
      const outcome = await run(code, AUTO_RUN);
      expect(outcome.result.autoRunStopped).toBe(true);
      expect(log.commands).toBe(0);
    }
  });

  it('stops at a refused write to a sibling database the code caught', async () => {
    const { run, log } = setup();
    const outcome = await run(
      "try { await db.getSiblingDB('other').collection('x')['insert' + 'One']({}) } catch (e) {} 'went on'",
      AUTO_RUN
    );
    expect(outcome.result.autoRunStopped).toBe(true);
    expect(log.inserted).toBe(0);
  });

  it('stops at db.adminCommand(), and at each stop even when the code catches it', async () => {
    for (const code of [
      "try { await db.adminCommand({ ping: 1 }) } catch (e) {} 'went on'",
      "try { await db['ad' + 'min']().command({ ping: 1 }) } catch (e) {} 'went on'",
      "try { await db.command({ ['get' + 'Log']: 'global' }) } catch (e) {} 'went on'",
      "try { await db['setProfiling' + 'Level'](2) } catch (e) {} 'went on'"
    ]) {
      const { run, log } = setup();
      const outcome = await run(code, AUTO_RUN);
      expect(outcome.result.autoRunStopped).toBe(true);
      expect(outcome.result.value).toBeUndefined();
      expect(log.commands).toBe(0);
    }
  });

  it('keeps the console output of a stopped auto-run', async () => {
    const { run } = setup();
    const outcome = await run(
      "console.log('before'); try { await db.collection('orders')['insert' + 'One']({}) } catch (e) {} 1",
      AUTO_RUN
    );
    expect(outcome.result.autoRunStopped).toBe(true);
    expect(outcome.result.logs).toHaveLength(1);
  });

  it('runs a read', async () => {
    const { run } = setup();
    const outcome = await run("db.collection('orders').find()", AUTO_RUN);
    expect(outcome.state === 'completed' && outcome.status).toBe('success');
    expect(outcome.result.value).toEqual([{ db: 'shop' }]);
    expect(outcome.result.autoRunStopped).toBeUndefined();
  });

  it('withdraws the network globals with its own message', async () => {
    const { run } = setup();
    const outcome = await run(
      "(() => { try { fetch('http://198.51.100.1/'); return 'reached' } catch (e) { return e.message } })()",
      AUTO_RUN
    );
    expect(outcome.result.value).toBe(AUTO_RUN_NETWORK_DENIED_MESSAGE);
  });

  it('an auto-run stopped at the network ends as a stopped auto-run, with its own text', async () => {
    const { run } = setup();
    const outcome = await run("fetch('http://198.51.100.1/')", AUTO_RUN);
    expect(outcome.result.autoRunStopped).toBe(true);
    expect(outcome.result.error).toBe(AUTO_RUN_NETWORK_DENIED_MESSAGE);
  });

  it('a user run of the same write on an unprotected connection writes', async () => {
    const { run, log } = setup({ connection: { writeProtection: undefined } });
    await run("db.collection('orders')['insert' + 'One']({})");
    expect(log.inserted).toBe(1);
  });
});
