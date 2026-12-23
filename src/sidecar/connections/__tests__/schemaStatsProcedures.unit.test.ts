import { describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@shared/connectionTypes';
import { MONGO_SCHEMA_MAX_DOCUMENTS } from '@shared/providers/mongodb/mongodbLimits';
import { createSchemaStatsProcedures } from '@sidecar/connections/schemaStatsProcedures';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import type {
  MongoSchemaFeature,
  MongoStatsFeature
} from '@sidecar/providers/mongodb/mongodbFeatures';
import { createCallerFactory, router } from '@sidecar/trpc';
import { rejection } from '@tests/helpers/rejection';

/**
 * The tRPC schema analysis bounds its sample size. The replica set read takes the request's signal
 * and registers no operation.
 */

const profile = { id: 'p1', name: 'p1', uri: 'mongodb://h', databases: [] } as ConnectionData;

describe('analyzeSchema', () => {
  function callerWithSampleLog() {
    const sampled: number[] = [];
    const schema = {
      analyzeSchema: async (
        _connection: ConnectionData,
        _dbName: string,
        _collectionName: string,
        request: { sampleSize: number }
      ) => {
        sampled.push(request.sampleSize);
        return { fields: [], sampleSize: request.sampleSize, analyzedAt: '2026-01-01' };
      }
    } as unknown as MongoSchemaFeature;
    const appRouter = router(
      createSchemaStatsProcedures({
        features: { schema },
        providerOf: async () => 'mongodb',
        connectionService: { getById: async () => profile },
        operationsModel: new OperationsModel()
      })
    );
    return { caller: createCallerFactory(appRouter)({}), sampled };
  }

  const target = { connectionId: 'p1', dbName: 'db', collectionName: 'c' };

  it('samples the maximum and refuses one document more', async () => {
    const { caller, sampled } = callerWithSampleLog();

    await caller.analyzeSchema({ ...target, sampleSize: MONGO_SCHEMA_MAX_DOCUMENTS });
    expect(
      await rejection(
        caller.analyzeSchema({ ...target, sampleSize: MONGO_SCHEMA_MAX_DOCUMENTS + 1 })
      )
    ).toMatchObject({ code: 'BAD_REQUEST' });
    expect(sampled).toEqual([MONGO_SCHEMA_MAX_DOCUMENTS]);
  });

  it('refuses a sample size that is not a whole number', async () => {
    const { caller, sampled } = callerWithSampleLog();

    expect(await rejection(caller.analyzeSchema({ ...target, sampleSize: 100.5 }))).toMatchObject({
      code: 'BAD_REQUEST'
    });
    expect(sampled).toEqual([]);
  });
});

describe('getReplicaSetStatus', () => {
  it("passes the request's signal to the feature and registers no operation", async () => {
    const seen: AbortSignal[] = [];
    const stats = {
      replicaSetStatus: async (_connection: ConnectionData, signal: AbortSignal) => {
        seen.push(signal);
        return null;
      }
    } as unknown as MongoStatsFeature;
    const operationsModel = new OperationsModel();
    const appRouter = router(
      createSchemaStatsProcedures({
        features: { stats },
        providerOf: async () => 'mongodb',
        connectionService: { getById: async () => profile },
        operationsModel
      })
    );
    const controller = new AbortController();
    const caller = createCallerFactory(appRouter)({}, { signal: controller.signal });

    expect(await caller.getReplicaSetStatus({ connectionId: 'p1' })).toBeNull();
    expect(seen).toHaveLength(1);
    controller.abort(new Error('the request closed'));
    expect(seen[0]?.aborted).toBe(true);
    expect(operationsModel.getAll()).toEqual([]);
  });
});
