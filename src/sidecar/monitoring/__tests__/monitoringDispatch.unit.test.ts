import { describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@shared/connectionTypes';
import type {
  MonitorOperations,
  MonitorOperationsInput,
  MonitorSignalInput,
  MonitorSnapshot,
  MonitorSnapshotInput,
  MonitorStatementList,
  MonitorStatementsInput
} from '@shared/providers/monitor/monitorWire';
import { createMonitoringRouter } from '@sidecar/monitoring/monitoring';
import {
  SAMPLE_TIMEOUT_TEXT,
  type SqlMonitoringFeature,
  sqlMonitoringEntry
} from '@sidecar/monitoring/sqlMonitoringFeature';
import type { MongoMonitoringFeature } from '@sidecar/providers/mongodb/mongodbFeatures';
import { createProviderRegistry } from '@sidecar/providers/providerRegistry';
import { StaleProfileRevisionError } from '@sidecar/providers/providerUnavailable';
import { createCallerFactory, providerErrorCode } from '@sidecar/trpc';

const OPERATIONS: MonitorOperations = {
  provider: 'postgresql',
  collectedAt: '2026-10-28T00:00:00.000Z',
  durationMs: 3,
  sessions: [],
  truncated: false,
  hidden: 0,
  seesAllSessions: true
};

import { rejection } from '@tests/helpers/rejection';

/**
 * The Cluster Monitor's dispatch by provider. MongoDB keeps its seven procedures and their client;
 * another engine's profile reaches its own monitor through `snapshot` and `listMonitorDatabases`.
 * Every refusal comes before any client opens.
 */

type TrpcError = { code: string; message: string; cause?: unknown };

const registry = createProviderRegistry([
  { id: 'mongodb', displayName: 'MongoDB', features: ['monitoring'] },
  { id: 'kv', displayName: 'Key-value' },
  { id: 'test-sql', displayName: 'Test SQL', features: ['monitoring'] }
]);

const PROVIDERS: Record<string, string> = {
  mongo: 'mongodb',
  plain: 'kv',
  sql: 'test-sql',
  stray: 'gone'
};

/** The test engine's sample: the fields every engine's sample has. */
const SNAPSHOT = {
  provider: 'test-sql',
  collectedAt: '2026-10-28T00:00:00.000Z',
  durationMs: 3,
  unavailable: []
} as unknown as MonitorSnapshot;

/** The test engine's Statements list. */
const STATEMENTS = {
  provider: 'test-sql',
  collectedAt: '2026-10-28T00:00:00.000Z',
  durationMs: 2,
  extension: null,
  statements: [],
  truncated: false,
  hidden: 0,
  unavailable: null
} as unknown as MonitorStatementList;

/** The commands the fake MongoDB client received, by database. */
const commands: { db: string; cmd: Record<string, unknown> }[] = [];

const mongoClient = {
  db: (db = 'admin') => ({
    command: async (cmd: Record<string, unknown>) => {
      commands.push({ db, cmd });
      if (cmd['replSetGetStatus']) throw new Error('not a replica set');
      if ('profile' in cmd) return { ok: 1, was: 0 };
      return { uptime: 5, version: '7.0.0', host: 'h', connections: {}, opcounters: {}, mem: {} };
    }
  })
};

function setup(
  options: {
    sql?: Partial<SqlMonitoringFeature>;
    writeProtection?: ConnectionData['writeProtection'];
  } = {}
) {
  const order: string[] = [];
  const clients: string[] = [];
  const snapshots: { connectionId: string; input: MonitorSnapshotInput; signal: AbortSignal }[] =
    [];
  const operationCalls: { connectionId: string; input: MonitorOperationsInput }[] = [];
  const signalCalls: { connectionId: string; input: MonitorSignalInput }[] = [];
  const statementCalls: { connectionId: string; input: MonitorStatementsInput }[] = [];
  const monitoring: MongoMonitoringFeature = {
    client: async (connection) => {
      clients.push(connection.id);
      return mongoClient as never;
    }
  };
  const sql: SqlMonitoringFeature = {
    snapshot: async (connectionId, input, signal) => {
      snapshots.push({ connectionId, input, signal });
      return SNAPSHOT;
    },
    databases: async () => ['app', 'postgres'],
    operations: async (connectionId, input) => {
      operationCalls.push({ connectionId, input });
      return OPERATIONS;
    },
    cancelOperation: async (connectionId, input) => {
      signalCalls.push({ connectionId, input });
      return { outcome: 'requested' };
    },
    statements: async (connectionId, input) => {
      statementCalls.push({ connectionId, input });
      return STATEMENTS;
    },
    ...options.sql
  };
  const appRouter = createMonitoringRouter({
    features: { monitoring } as never,
    providerOf: async (id) => {
      order.push(`providerOf ${id}`);
      return PROVIDERS[id];
    },
    connectionService: {
      getById: async (id) =>
        ({
          id,
          name: id,
          uri: 'mongodb://h',
          databases: [],
          ...(options.writeProtection ? { writeProtection: options.writeProtection } : {})
        }) as unknown as ConnectionData
    },
    monitoringClientPool: { dropClient: async () => {} } as never,
    registry,
    sqlMonitoring: { 'test-sql': sql }
  });
  return {
    caller: createCallerFactory(appRouter)({}),
    order,
    clients,
    snapshots,
    operationCalls,
    signalCalls,
    statementCalls
  };
}

type Caller = ReturnType<typeof setup>['caller'];

/** Every monitoring procedure, called for one profile. */
function everyProcedure(caller: Caller, connectionId: string): Array<[string, Promise<unknown>]> {
  return [
    ['getServerStatus', caller.getServerStatus({ connectionId })],
    ['getCurrentOps', caller.getCurrentOps({ connectionId })],
    ['killOp', caller.killOp({ connectionId, opid: 1 })],
    ['listDatabaseNames', caller.listDatabaseNames({ connectionId })],
    ['getProfilerStatus', caller.getProfilerStatus({ connectionId, dbName: 'app' })],
    ['setProfilingLevel', caller.setProfilingLevel({ connectionId, dbName: 'app', level: 0 })],
    ['getProfilerData', caller.getProfilerData({ connectionId, dbName: 'app' })],
    ['snapshot', caller.snapshot({ connectionId })],
    ['listMonitorDatabases', caller.listMonitorDatabases({ connectionId })],
    ['operations', caller.operations({ connectionId })],
    [
      'cancelOperation',
      caller.cancelOperation({
        connectionId,
        pid: 7,
        backendStart: '2026-10-28T08:00:00.000Z',
        action: 'cancel'
      })
    ],
    ['statements', caller.statements({ connectionId })]
  ];
}

describe('the monitoring dispatch by provider', () => {
  it('a provider without the feature: every procedure refuses, and no client opens', async () => {
    const { caller, clients, snapshots } = setup();
    for (const [name, call] of everyProcedure(caller, 'plain')) {
      const error = await rejection<TrpcError>(call);
      expect([name, providerErrorCode(error.cause)]).toEqual([name, 'CAPABILITY_UNAVAILABLE']);
    }
    expect(clients).toEqual([]);
    expect(snapshots).toEqual([]);
  });

  it('a provider this build does not register answers PROVIDER_UNAVAILABLE', async () => {
    const { caller, clients } = setup();
    for (const [name, call] of everyProcedure(caller, 'stray')) {
      const error = await rejection<TrpcError>(call);
      expect([name, providerErrorCode(error.cause)]).toEqual([name, 'PROVIDER_UNAVAILABLE']);
    }
    expect(clients).toEqual([]);
  });

  it("an engine with the feature: the neutral procedures reach its monitor, MongoDB's do not", async () => {
    const { caller, clients, snapshots, operationCalls, signalCalls, statementCalls } = setup();
    expect(await caller.snapshot({ connectionId: 'sql' })).toEqual(SNAPSHOT);
    await caller.snapshot({ connectionId: 'sql', database: 'app', sections: 'slow' });
    expect(snapshots.map(({ connectionId, input }) => [connectionId, input])).toEqual([
      ['sql', { sections: 'tick' }],
      ['sql', { database: 'app', sections: 'slow' }]
    ]);
    expect(await caller.listMonitorDatabases({ connectionId: 'sql' })).toEqual({
      databases: ['app', 'postgres']
    });
    // The Live list: the defaults, then the filters as given.
    expect(await caller.operations({ connectionId: 'sql' })).toEqual(OPERATIONS);
    await caller.operations({
      connectionId: 'sql',
      minDurationSecs: 5,
      includeIdleInTransaction: false
    });
    // Cancel and Terminate: the input as given, the flag only when set.
    expect(
      await caller.cancelOperation({
        connectionId: 'sql',
        pid: 7,
        backendStart: '2026-10-28T08:00:00.000Z',
        action: 'terminate',
        bypassWriteProtection: true
      })
    ).toEqual({ outcome: 'requested' });
    expect(signalCalls).toEqual([
      {
        connectionId: 'sql',
        input: {
          pid: 7,
          backendStart: '2026-10-28T08:00:00.000Z',
          action: 'terminate',
          bypassWriteProtection: true
        }
      }
    ]);
    expect(operationCalls).toEqual([
      { connectionId: 'sql', input: { minDurationSecs: 0, includeIdleInTransaction: true } },
      { connectionId: 'sql', input: { minDurationSecs: 5, includeIdleInTransaction: false } }
    ]);
    // The Statements mode: total time by default, then the order as given.
    expect(await caller.statements({ connectionId: 'sql' })).toEqual(STATEMENTS);
    await caller.statements({ connectionId: 'sql', sort: 'calls' });
    expect(statementCalls).toEqual([
      { connectionId: 'sql', input: { sort: 'totalTime' } },
      { connectionId: 'sql', input: { sort: 'calls' } }
    ]);
    // MongoDB's seven refuse the engine's profile before any client.
    for (const [name, call] of everyProcedure(caller, 'sql').slice(0, 7)) {
      const error = await rejection<TrpcError>(call);
      expect([name, providerErrorCode(error.cause)]).toEqual([name, 'CAPABILITY_UNAVAILABLE']);
    }
    expect(clients).toEqual([]);
  });

  it('MongoDB: the seven procedures each take the monitoring client once; snapshot refuses', async () => {
    const { caller, clients } = setup();
    expect((await caller.getServerStatus({ connectionId: 'mongo' })).uptime).toBe(5);
    expect(clients).toEqual(['mongo']);
    const error = await rejection<TrpcError>(caller.snapshot({ connectionId: 'mongo' }));
    expect(providerErrorCode(error.cause)).toBe('CAPABILITY_UNAVAILABLE');
    expect(clients).toEqual(['mongo']);
  });

  it('a missing profile answers NOT_FOUND', async () => {
    const { caller } = setup();
    const error = await rejection<TrpcError>(caller.snapshot({ connectionId: 'nobody' }));
    expect(error.code).toBe('NOT_FOUND');
  });

  it('a sample an edit overtook runs once more; a second stale answer reaches the caller', async () => {
    let calls = 0;
    const once = setup({
      sql: {
        snapshot: async (connectionId) => {
          calls++;
          if (calls === 1) throw new StaleProfileRevisionError(connectionId);
          return SNAPSHOT;
        }
      }
    });
    expect(await once.caller.snapshot({ connectionId: 'sql' })).toEqual(SNAPSHOT);
    expect(calls).toBe(2);
    calls = 0;
    const always = setup({
      sql: {
        snapshot: async (connectionId) => {
          calls++;
          throw new StaleProfileRevisionError(connectionId);
        }
      }
    });
    const error = await rejection<TrpcError>(always.caller.snapshot({ connectionId: 'sql' }));
    expect(providerErrorCode(error.cause)).toBe('PROFILE_CONFLICT');
    expect(calls).toBe(2);
  });
});

describe('the sample deadline', () => {
  /** Work that ends only when its signal aborts. */
  const waitForAbort = (_feature: SqlMonitoringFeature, signal: AbortSignal) =>
    new Promise<never>((_resolve, reject) => {
      if (signal.aborted) reject(signal.reason);
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });

  const entry = () =>
    sqlMonitoringEntry({
      providerOf: async () => 'test-sql',
      registry,
      sqlMonitoring: { 'test-sql': {} as SqlMonitoringFeature },
      deadlineMs: 50
    });

  it('a sample past the deadline answers TIMEOUT with the plain text', async () => {
    const error = await rejection<TrpcError>(entry()('sql', undefined, waitForAbort));
    expect([error.code, error.message]).toEqual(['TIMEOUT', SAMPLE_TIMEOUT_TEXT]);
  });

  it('the request signal stops the work, and that is not a timeout', async () => {
    const request = new AbortController();
    const running = entry()('sql', request.signal, waitForAbort);
    request.abort(new Error('closed'));
    const error = await rejection<Error>(running);
    expect(error.message).toBe('closed');
  });
});

describe('the profiler switch and write protection', () => {
  const PROTECTED = { enabled: true, protectedDatabases: ['shop'] };

  it('refuses a protected database without the flag, and sends no profile command', async () => {
    commands.length = 0;
    const { caller } = setup({ writeProtection: PROTECTED });
    const error = await rejection<TrpcError>(
      caller.setProfilingLevel({ connectionId: 'mongo', dbName: 'shop', level: 2 })
    );
    expect(error.code).toBe('FORBIDDEN');
    expect(error.message).toBe(
      'Write protection blocked: setProfilingLevel on "shop". Connection "mongo" is write-protected.'
    );
    expect(commands.filter(({ cmd }) => 'profile' in cmd)).toEqual([]);
  });

  it('runs with the flag, and outside the protected scope without one', async () => {
    commands.length = 0;
    const { caller } = setup({ writeProtection: PROTECTED });
    expect(
      await caller.setProfilingLevel({
        connectionId: 'mongo',
        dbName: 'shop',
        level: 1,
        bypassWriteProtection: true
      })
    ).toEqual({ ok: true, was: 0 });
    expect(
      await caller.setProfilingLevel({ connectionId: 'mongo', dbName: 'app', level: 0 })
    ).toEqual({ ok: true, was: 0 });
    expect(commands.filter(({ cmd }) => 'profile' in cmd)).toEqual([
      { db: 'shop', cmd: { profile: 1 } },
      { db: 'app', cmd: { profile: 0 } }
    ]);
  });
});
