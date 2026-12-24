import { afterAll, beforeEach, describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@shared/connectionTypes';
import { createValidationProcedures } from '@sidecar/connections/validationProcedures';
import { toActivity } from '@sidecar/operations/activity/activityDecoder';
import { OperationLogsModel } from '@sidecar/operations/operationLogsModel';
import { OperationLogsRepository } from '@sidecar/operations/operationLogsRepository';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import * as schema from '@sidecar/platform/storage/schema';
import {
  type AdminLog,
  adminProfile,
  runAdminWrite
} from '@sidecar/providers/mongodb/catalog/adminWrite';
import type { MongoCollectionAdminFeature } from '@sidecar/providers/mongodb/mongodbFeatures';
import { createCallerFactory, router } from '@sidecar/trpc';
import { UIStateModel } from '@sidecar/workspace/uiState/uiStateModel';
import { UIStateRepository } from '@sidecar/workspace/uiState/uiStateRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';
import { rejection } from '@tests/helpers/rejection';

/**
 * The admin write entry: one `admin` row with no Cancel, with the connection and the revision, and
 * one operation-log row for done, failed and cancelled, which the log owner writes.
 */

const { db, sqlite, path } = createTestDatabase('admin-write');
const operationLogsModel = new OperationLogsModel(
  new OperationLogsRepository(db),
  new UIStateModel(new UIStateRepository(db))
);
const activities = () => db.select().from(schema.operationLogs).all().map(toActivity);

beforeEach(() => {
  sqlite.exec('DELETE FROM operation_logs; DELETE FROM connections');
  sqlite.exec(
    "INSERT INTO connections (id, name, uri, created_at, updated_at) VALUES ('p1', 'p1', 'mongodb://h', 1, 1)"
  );
});

afterAll(() => {
  sqlite.close();
  cleanupTestDatabase(path);
});

const connection = {
  id: 'p1',
  name: 'p1',
  uri: 'mongodb://h',
  databases: [],
  configRevision: 3
} as ConnectionData;
const collectionAdmin = {} as MongoCollectionAdminFeature;

function setup() {
  const operationsModel = new OperationsModel();
  const deps = {
    features: { collectionAdmin },
    providerOf: async (id: string) => (id === 'p1' ? 'mongodb' : undefined),
    connectionService: { getById: async (id: string) => (id === 'p1' ? connection : undefined) },
    operationsModel,
    operationLogsModel
  };
  return { deps, operationsModel };
}

const log: AdminLog = {
  action: 'drop',
  source: 'sidebar',
  database: 'db',
  command: 'db.dropDatabase()'
};

describe('runAdminWrite', () => {
  it('registers one admin row with no Cancel, the connection and the revision, and logs success', async () => {
    const { deps, operationsModel } = setup();
    let seen: ReturnType<OperationsModel['getAll']>[number] | undefined;
    const result = await runAdminWrite(
      deps,
      connection,
      'Drop database db',
      log,
      async (context) => {
        seen = operationsModel.getAll().find((op) => op.id === context.operationId);
        return { dropped: true };
      }
    );
    expect(result).toEqual({ dropped: true });
    expect(seen).toMatchObject({
      kind: 'admin',
      title: 'Drop database db',
      connectionId: 'p1',
      cancellable: false,
      status: 'running'
    });
    expect(activities()).toEqual([
      expect.objectContaining({
        operationId: seen?.id,
        providerId: 'mongodb',
        category: 'administration',
        action: 'drop',
        origin: 'user',
        source: 'sidebar',
        connectionId: 'p1',
        state: 'success',
        command: 'db.dropDatabase()',
        targetSnapshot: {
          kind: 'saved',
          version: 1,
          profileId: 'p1',
          configRevision: 3,
          label: 'p1',
          native: { providerId: 'mongodb', database: 'db' }
        }
      })
    ]);
    // The legacy columns stay NULL.
    expect(
      sqlite
        .query(
          'SELECT operation_type, connection_name, db_name, query_code, result_metadata FROM operation_logs'
        )
        .get()
    ).toEqual({
      operation_type: null,
      connection_name: null,
      db_name: null,
      query_code: null,
      result_metadata: null
    });
  });

  it('a failure logs one error row with the message and rethrows', async () => {
    const { deps } = setup();
    const error = await rejection(
      runAdminWrite(deps, connection, 't', log, async () => {
        throw new Error('ns not found');
      })
    );
    expect((error as Error).message).toBe('ns not found');
    expect(activities()).toEqual([
      expect.objectContaining({
        state: 'error',
        error: { code: 'OPERATION_FAILED', message: 'ns not found' }
      })
    ]);
  });

  it('a disconnect logs one cancelled row', async () => {
    const { deps, operationsModel } = setup();
    const write = runAdminWrite(
      deps,
      connection,
      't',
      log,
      (context) =>
        new Promise((_resolve, reject) => {
          context.signal.addEventListener('abort', () => reject(context.signal.reason));
        })
    );
    await Bun.sleep(1);
    expect(operationsModel.stopProfileWork('p1', 'user')).toBe(1);
    await rejection(write);
    expect(activities().map((activity) => activity.state)).toEqual(['cancelled']);
  });

  it('a run that read an older protection is not refused: admin is not a user-code kind', async () => {
    const { deps, operationsModel } = setup();
    operationsModel.raiseProtectionFloor('p1', 9);
    await runAdminWrite(deps, connection, 't', log, async () => 'ok');
    expect(activities().map((activity) => activity.state)).toEqual(['success']);
  });

  it('an index write logs the administration index action', async () => {
    const { deps } = setup();
    await runAdminWrite(
      deps,
      connection,
      't',
      { action: 'index', source: 'tab', database: 'db' },
      async () => 'ok'
    );
    expect(
      sqlite.query('SELECT operation_type, category, action FROM operation_logs').get()
    ).toEqual({ operation_type: null, category: 'administration', action: 'index' });
  });

  it('a rename names its new name only when it completes', async () => {
    const { deps } = setup();
    const rename: AdminLog = {
      action: 'rename',
      source: 'sidebar',
      database: 'db',
      collection: 'old',
      renamedTo: { collection: 'new' }
    };
    await runAdminWrite(deps, connection, 't', rename, async () => 'ok');
    await rejection(
      runAdminWrite(deps, connection, 't', rename, async () => {
        throw new Error('target namespace exists');
      })
    );
    const byState = Object.fromEntries(activities().map((a) => [a.state, a.renamedTo]));
    expect(byState).toEqual({ success: { collection: 'new' }, error: undefined });
  });

  it('a log store that fails leaves the write and its answer as they are', async () => {
    const { deps } = setup();
    const broken = {
      owner: {
        begin: () => {
          throw new Error('database is locked');
        },
        finish: async () => {
          throw new Error('database is locked');
        }
      }
    };
    const result = await runAdminWrite(
      { ...deps, operationLogsModel: broken as never },
      connection,
      't',
      log,
      async () => 'written'
    );
    expect(result).toBe('written');
    expect(activities()).toEqual([]);
  });
});

describe('adminProfile', () => {
  it('returns the profile and the feature, or NOT_FOUND', async () => {
    const { deps } = setup();
    const resolved = await adminProfile(deps, 'p1');
    expect(resolved.connection).toBe(connection);
    expect(resolved.feature).toBe(collectionAdmin);
    expect(((await rejection(adminProfile(deps, 'gone'))) as { code?: string }).code).toBe(
      'NOT_FOUND'
    );
  });
});

describe('getCollectionValidation', () => {
  it("passes the request's signal to the feature and registers no operation", async () => {
    const seen: AbortSignal[] = [];
    const feature = {
      withClient: async (_c: ConnectionData, signal: AbortSignal) => {
        seen.push(signal);
        return { validator: {}, validationLevel: 'off', validationAction: 'error' };
      }
    } as unknown as MongoCollectionAdminFeature;
    const { deps, operationsModel } = setup();
    const appRouter = router(
      createValidationProcedures({ ...deps, features: { collectionAdmin: feature } })
    );
    const controller = new AbortController();
    const caller = createCallerFactory(appRouter)({}, { signal: controller.signal });
    await caller.getCollectionValidation({ connectionId: 'p1', dbName: 'db', collectionName: 'c' });
    controller.abort(new Error('the request closed'));
    expect(seen[0]?.aborted).toBe(true);
    expect(operationsModel.getAll()).toEqual([]);
  });
});
