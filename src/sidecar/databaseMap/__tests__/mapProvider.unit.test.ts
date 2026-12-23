import { describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@shared/connectionTypes';
import { endColumns } from '@shared/databaseMap/databaseMap';
import type { DatabaseMapModel } from '@sidecar/databaseMap/databaseMapModel';
import { createDatabaseMapRouter } from '@sidecar/databaseMap/databaseMapRouter';
import type { MapProvider } from '@sidecar/databaseMap/mapProvider';
import {
  createProviderRegistry,
  MONGODB_PROVIDER,
  type ProviderRegistry
} from '@sidecar/providers/providerRegistry';
import { TelemetryEvents } from '@sidecar/telemetry';
import { createCallerFactory, providerErrorCode } from '@sidecar/trpc';
import { rejection } from '@tests/helpers/rejection';
import { spyTelemetry } from '@tests/helpers/telemetrySpy';

/**
 * The Database Map's provider seam: the router picks the map provider of the profile's provider; a
 * profile whose provider has none is refused before any stored part is read or written; MongoDB's
 * map says its provider.
 */

type TrpcError = { code: string; cause?: unknown };

const MONGO = { id: 'm1', name: 'm1', uri: 'mongodb://h', databases: [] } as ConnectionData;
const MAP = {
  connectionId: 'p1',
  dbName: 'shop',
  collections: [],
  relationships: [],
  findings: [],
  scan: null
};

function setup(
  options: {
    providers?: MapProvider[];
    providerOf?: (id: string) => string | undefined;
    registry?: ProviderRegistry;
  } = {}
) {
  const touched: string[] = [];
  const model = new Proxy(
    {},
    {
      get: (_target, method: string) => {
        if (method === 'then') return undefined;
        return (...args: unknown[]) => {
          touched.push(method);
          if (method === 'get') return Promise.resolve({ ...MAP, connectionId: 'm1' });
          if (method === 'stopScan') return true;
          if (method === 'setVerdict' || method === 'removeRelationship') return { ok: args };
          if (method === 'deleteMap') return { deleted: true };
          if (method === 'getHints') return Promise.resolve({ relationships: [] });
          return undefined;
        };
      }
    }
  ) as DatabaseMapModel;
  const caller = createCallerFactory(
    createDatabaseMapRouter({
      features: {
        databaseMap: {
          openClient: async () => {
            throw new Error('not used');
          },
          followReference: async () => ({ document: null, ms: 1 })
        }
      },
      providerOf: async (id) =>
        options.providerOf ? options.providerOf(id) : id === 'm1' ? 'mongodb' : 'postgresql',
      connectionService: {
        getById: async (id: string) => (id === 'm1' ? MONGO : undefined)
      } as never,
      databaseMapModel: model,
      ...(options.providers ? { mapProviders: options.providers } : {}),
      ...(options.registry ? { registry: options.registry } : {}),
      kv: { get: () => null, set: () => {} }
    })
  )({});
  return { caller, touched };
}

function fakeProvider(calls: unknown[][]): MapProvider {
  return {
    providerId: 'postgresql',
    check: async (connectionId) => {
      calls.push(['check', connectionId]);
    },
    map: async (target) => {
      calls.push(['map', target]);
      return { ...MAP, providerId: 'postgresql' };
    },
    follow: async (target) => {
      calls.push(['follow', target]);
      return { document: { id: '7' }, ms: 2 };
    },
    startScan: async (target, input) => {
      calls.push(['startScan', target, input]);
      return { scanId: 's1', alreadyRunning: true };
    },
    addLine: async (input) => {
      calls.push(['addLine', input.source, input.end, input.origin]);
      return { id: 'r1' } as never;
    }
  };
}

describe('the map provider seam', () => {
  it("routes a profile to its provider's map, scan, line and reference", async () => {
    const calls: unknown[][] = [];
    const { caller, touched } = setup({ providers: [fakeProvider(calls)] });
    const target = { connectionId: 'p1', dbName: 'shop' };
    expect(await caller.get(target)).toMatchObject({ providerId: 'postgresql' });
    expect(
      await caller.followReference({ ...target, collection: 'sales.orders', path: 'id', value: 7 })
    ).toEqual({ document: { id: '7' }, ms: 2 });
    expect(await caller.startScan({ ...target, only: ['sales.orders'] })).toEqual({
      scanId: 's1',
      alreadyRunning: true
    });
    const source = { collection: 'sales.orders', path: 'customer_id' };
    const end = { collection: 'sales.customers', path: 'id' };
    await caller.addRelationship({ ...target, source, target: end });
    expect(calls.filter(([name]) => name !== 'check')).toEqual([
      ['map', target],
      ['follow', { ...target, collection: 'sales.orders', path: 'id', value: 7 }],
      [
        'startScan',
        expect.objectContaining(target),
        { options: { sampleSize: 100, deadlineSeconds: 120, verify: true }, only: ['sales.orders'] }
      ],
      ['addLine', source, end, 'user']
    ]);
    // The stored parts stay the model's, after the provider's check.
    const before = calls.length;
    await caller.stopScan(target);
    await caller.setVerdict({ ...target, relationshipId: 'r1', verdict: 'confirmed' });
    await caller.setFindingHidden({ ...target, findingId: 'f1', hidden: true });
    expect(calls.slice(before)).toEqual([
      ['check', 'p1'],
      ['check', 'p1'],
      ['check', 'p1']
    ]);
    expect(touched).toEqual(['stopScan', 'setVerdict', 'setFindingHidden']);
  });

  it("a scan that starts sends database_map:scanned with its provider's engine", async () => {
    const provider = fakeProvider([]);
    provider.startScan = async () => ({ scanId: 's1', alreadyRunning: false });
    const { caller } = setup({ providers: [provider] });
    const telemetry = spyTelemetry();
    try {
      await caller.startScan({ connectionId: 'p1', dbName: 'shop' });
      expect(telemetry.tracked).toEqual([
        [TelemetryEvents.DATABASE_MAP_SCANNED, { provider: 'postgresql', kind: 'full' }]
      ]);
    } finally {
      telemetry.restore();
    }
  });

  it('a provider with no map is refused before the model; a missing profile is NOT_FOUND', async () => {
    const { caller, touched } = setup();
    for (const call of [
      () => caller.get({ connectionId: 'p1', dbName: 'shop' }),
      () => caller.stopScan({ connectionId: 'p1', dbName: 'shop' }),
      () => caller.deleteMap({ connectionId: 'p1', dbName: 'shop', keepDecisions: true })
    ]) {
      const error = await rejection<TrpcError>(call());
      expect(providerErrorCode(error.cause)).toBe('CAPABILITY_UNAVAILABLE');
    }
    expect(touched).toEqual([]);
    const gone = setup({ providerOf: () => undefined });
    const error = await rejection<TrpcError>(gone.caller.get({ connectionId: 'x', dbName: 'd' }));
    expect(error.code).toBe('NOT_FOUND');
    expect(gone.touched).toEqual([]);
  });

  it('a build with no PostgreSQL refuses its profile as unregistered', async () => {
    const { caller, touched } = setup({ registry: createProviderRegistry([MONGODB_PROVIDER]) });
    const error = await rejection<TrpcError>(caller.get({ connectionId: 'p1', dbName: 'shop' }));
    expect(providerErrorCode(error.cause)).toBe('PROVIDER_UNAVAILABLE');
    expect(touched).toEqual([]);
  });

  it("a MongoDB profile whose row is gone is NOT_FOUND before a stored part's write", async () => {
    const gone = setup({ providerOf: () => 'mongodb' });
    for (const call of [
      () => gone.caller.stopScan({ connectionId: 'm2', dbName: 'd' }),
      () =>
        gone.caller.setFindingHidden({
          connectionId: 'm2',
          dbName: 'd',
          findingId: 'f',
          hidden: true
        })
    ]) {
      expect((await rejection<TrpcError>(call())).code).toBe('NOT_FOUND');
    }
    expect(gone.touched).toEqual([]);
  });

  it("MongoDB's map says its provider, and its stored profile gone is NOT_FOUND", async () => {
    const { caller } = setup();
    expect(await caller.get({ connectionId: 'm1', dbName: 'shop' })).toMatchObject({
      connectionId: 'm1',
      providerId: 'mongodb'
    });
    const gone = setup({ providerOf: () => 'mongodb' });
    const error = await rejection<TrpcError>(gone.caller.get({ connectionId: 'm2', dbName: 'd' }));
    expect(error.code).toBe('NOT_FOUND');
  });
});

describe('the lookups of a result', () => {
  it("a provider's hints answer getHints; MongoDB and a gone profile read the model", async () => {
    const calls: unknown[][] = [];
    const hints = { relationships: [], scannedAt: '2026-10-22T13:00:00.000Z' };
    const provider: MapProvider = {
      ...fakeProvider(calls),
      hints: async (target) => {
        calls.push(['hints', target]);
        return hints;
      }
    };
    const { caller, touched } = setup({ providers: [provider] });
    expect(await caller.getHints({ connectionId: 'p1', dbName: 'shop' })).toEqual(hints);
    expect(calls).toEqual([['hints', { connectionId: 'p1', dbName: 'shop' }]]);
    expect(touched).toEqual([]);
    expect(await caller.getHints({ connectionId: 'm1', dbName: 'shop' })).toEqual({
      relationships: []
    });
    const gone = setup({ providers: [provider], providerOf: () => undefined });
    await gone.caller.getHints({ connectionId: 'x', dbName: 'd' });
    expect([touched, gone.touched]).toEqual([['getHints'], ['getHints']]);
  });

  it("a key's columns go to the provider's follow; an empty list is refused", async () => {
    const calls: unknown[][] = [];
    const { caller } = setup({ providers: [fakeProvider(calls)] });
    const input = {
      connectionId: 'p1',
      dbName: 'shop',
      collection: 'sales.customers',
      path: 'id',
      columns: ['id', 'region'],
      value: ['7', 'eu']
    };
    await caller.followReference(input);
    expect(calls.filter(([name]) => name === 'follow')).toEqual([['follow', input]]);
    const error = await rejection<TrpcError>(caller.followReference({ ...input, columns: [] }));
    expect(error.code).toBe('BAD_REQUEST');
  });
});

describe("a provider's own scan", () => {
  it('Stop goes to the provider; Delete Map waits while its scan runs', async () => {
    const calls: unknown[][] = [];
    let scanning = true;
    const provider: MapProvider = {
      ...fakeProvider(calls),
      stopScan: (target) => {
        calls.push(['stopScan', target]);
        return true;
      },
      isScanning: () => scanning
    };
    const { caller, touched } = setup({ providers: [provider] });
    const target = { connectionId: 'p1', dbName: 'shop' };
    expect(await caller.stopScan(target)).toEqual({ stopped: true });
    expect(calls.filter(([name]) => name === 'stopScan')).toEqual([['stopScan', target]]);
    const error = await rejection<TrpcError>(caller.deleteMap({ ...target, keepDecisions: true }));
    expect(error.code).toBe('CONFLICT');
    expect(touched).toEqual([]);
    scanning = false;
    await caller.deleteMap({ ...target, keepDecisions: true });
    expect(touched).toEqual(['deleteMap']);
  });

  it('Delete Map waits while an Add Relationship of the database is in flight', async () => {
    let adding = true;
    const provider: MapProvider = { ...fakeProvider([]), isAdding: () => adding };
    const { caller, touched } = setup({ providers: [provider] });
    const target = { connectionId: 'p1', dbName: 'shop' };
    const error = await rejection<TrpcError & { message: string }>(
      caller.deleteMap({ ...target, keepDecisions: true })
    );
    expect(error.code).toBe('CONFLICT');
    expect(error.message).toBe(
      'A relationship is being added to this map. Wait for it, then delete the map.'
    );
    expect(touched).toEqual([]);
    adding = false;
    await caller.deleteMap({ ...target, keepDecisions: true });
    expect(touched).toEqual(['deleteMap']);
  });
});

describe('the ends of a line', () => {
  it("a composite end keeps its columns in key order; MongoDB's end is its one path", () => {
    expect(endColumns({ collection: 'a', path: 'x', columns: ['x', 'y'] })).toEqual(['x', 'y']);
    expect(endColumns({ collection: 'a', path: 'user.id' })).toEqual(['user.id']);
  });
});
