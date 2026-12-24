import { describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@shared/connectionTypes';
import type { DatabaseMapModel } from '@sidecar/databaseMap/databaseMapModel';
import { createDatabaseMapRouter } from '@sidecar/databaseMap/databaseMapRouter';
import type { MongoDatabaseMapFeature } from '@sidecar/providers/mongodb/mongodbFeatures';
import { createCallerFactory } from '@sidecar/trpc';

/**
 * The Database Map routes: the request's signal reaches the reference lookup and the check of an
 * added relationship.
 */

const profile = { id: 'p1', name: 'p1', uri: 'mongodb://h', databases: [] } as ConnectionData;
const end = { collection: 'a', path: 'b' };

function setup(model: Partial<DatabaseMapModel>) {
  const seen: AbortSignal[] = [];
  const feature: MongoDatabaseMapFeature = {
    openClient: async () => {
      throw new Error('not used');
    },
    followReference: async (_connection, _target, signal) => {
      seen.push(signal);
      return { document: null, ms: 42 };
    }
  };
  const appRouter = createDatabaseMapRouter({
    features: { databaseMap: feature },
    providerOf: async () => 'mongodb',
    connectionService: { getById: async () => profile } as never,
    databaseMapModel: model as DatabaseMapModel,
    kv: { get: () => null, set: () => {} }
  });
  const request = new AbortController();
  return {
    caller: createCallerFactory(appRouter)({}, { signal: request.signal }),
    request,
    seen,
    feature
  };
}

describe('the Database Map routes', () => {
  it('a reference lookup gets the request signal', async () => {
    const { caller, request, seen } = setup({});
    const answer = await caller.followReference({
      connectionId: 'p1',
      dbName: 'd',
      ...end,
      value: 1
    });
    expect(answer).toEqual({ document: null, ms: 42 });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toBe(request.signal);
  });

  it('an added relationship is checked under the request signal, with the feature', async () => {
    const asked: { signal?: AbortSignal; clients: unknown }[] = [];
    const { caller, request, feature } = setup({
      addRelationship: (async (params: { signal?: AbortSignal; clients: unknown }) => {
        asked.push(params);
        return { id: 'r' };
      }) as never
    });
    await caller.addRelationship({ connectionId: 'p1', dbName: 'd', source: end, target: end });
    expect(asked).toHaveLength(1);
    expect(asked[0]?.signal).toBe(request.signal);
    expect(asked[0]?.clients).toBe(feature);
  });
});
