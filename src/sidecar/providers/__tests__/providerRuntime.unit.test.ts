import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import type { ConnectionsModel } from '@sidecar/connections/connectionsModel';
import type { OperationLogsModel } from '@sidecar/operations/operationLogsModel';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import { createProviderRuntime, type ProviderRuntime } from '@sidecar/providers/providerRuntime';
import type { WorkspaceModel } from '@sidecar/workspace/workspaceModel';
import { readSources, type SourceFile, sampleSource } from '@tests/helpers/sourceCode';

/**
 * The one provider runtime. `app.ts` builds it once and both transports take it, so the owners of
 * clients and tunnels exist once per process.
 */

const built: ProviderRuntime[] = [];
function runtime(operationsModel = new OperationsModel()): ProviderRuntime {
  const rt = createProviderRuntime(
    {
      providerProfilesModel: {} as never,
      connectionsModel: {} as unknown as ConnectionsModel,
      catalogModel: { schemaStore: {} } as never,
      workspaceModel: { bindReviews: () => {}, bindResults: () => {} } as unknown as WorkspaceModel,
      operationsModel,
      operationLogsModel: {} as OperationLogsModel,
      sidebarTreeModel: {} as never,
      uiStateModel: {} as never,
      postgresqlCatalogCache: {} as never,
      postgresqlPins: {} as never,
      clickhouseCatalogCache: {} as never,
      clickhousePins: {} as never,
      sqliteCatalogCache: {} as never,
      sqlitePins: {} as never,
      redisPins: {} as never,
      redisCatalogCache: {} as never,
      writeReceipts: {} as never
    },
    {}
  );
  built.push(rt);
  return rt;
}

afterEach(async () => {
  for (const rt of built.splice(0)) await rt.dispose();
});

/** The sidecar's files, by their path under `src/sidecar/`. */
const sidecar = () =>
  new Map(
    readSources('src/sidecar', /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/).map((file) => [
      file.name.slice('src/sidecar/'.length),
      file
    ])
  );

/**
 * The composition layer: the runtime's own file and each engine's runtime file. Only these build the
 * owners of clients, pools and tunnels.
 */
const COMPOSITION = /^providers\/(providerRuntime\.ts|([a-z]+)\/\2Runtime\.ts)$/;

const OWNERS = [
  'SSHTunnelService',
  'MongoClientFactory',
  'MonitoringClientPool',
  'ConnectionPool',
  'AtlasCredentialStore',
  'StreamFeature',
  'PreviewFeatures',
  'AdminClients',
  'ConnectionService',
  'SyncService',
  'SchemaService',
  'StatsService',
  'UsersService'
];

/** Each owner's construction sites in the parsed code, one entry for each `new`, by file. */
function constructionSites(sources: ReadonlyMap<string, SourceFile>): Map<string, string[]> {
  const sites = new Map<string, string[]>();
  for (const [file, source] of sources) {
    for (const call of source.calls) {
      const owner = OWNERS.find((name) => call === `new ${name}`);
      if (owner) sites.set(owner, [...(sites.get(owner) ?? []), file]);
    }
  }
  return sites;
}

/** Planted files, by their path under `src/sidecar/`. */
const planted = (entries: Array<[string, string]>) =>
  new Map(entries.map(([name, text]) => [name, sampleSource(`src/sidecar/${name}`, text)]));

/** An owner built twice, or built outside the composition layer. */
function ownerViolations(sources: ReadonlyMap<string, SourceFile>): string[] {
  return [...constructionSites(sources)].flatMap(([owner, files]) => [
    ...(files.length > 1 ? [`${owner} is built ${files.length} times`] : []),
    ...files.filter((file) => !COMPOSITION.test(file)).map((file) => `${file}: ${owner}`)
  ]);
}

describe('the provider runtime', () => {
  it('builds one owner of each kind, and the pool and the factory share its tunnel manager', () => {
    const rt = runtime();
    const tunnels = rt.sshTunnelManager;

    // Private fields, read to prove the wiring: one manager for every client path.
    expect((rt.connectionPool as unknown as { tunnels: unknown }).tunnels).toBe(tunnels);
    expect((rt.clientFactory as unknown as { sshTunnelManager: unknown }).sshTunnelManager).toBe(
      tunnels
    );
  });

  it('the pool registers its connect attempts in the operations model of the runtime', () => {
    const operations = new OperationsModel();
    const rt = runtime(operations);
    // A connect shows as an operation row the user can cancel (connectionPool.ts "connecting").
    expect((rt.connectionPool as unknown as { operationsModel: unknown }).operationsModel).toBe(
      operations
    );
  });

  it('each owner is built once, in the composition layer, and app.ts builds one runtime', () => {
    const sources = sidecar();
    expect(ownerViolations(sources)).toEqual([]);
    // The control: the scan finds the pool, built once in MongoDB's runtime.
    expect(constructionSites(sources).get('ConnectionPool')).toEqual([
      'providers/mongodb/mongodbRuntime.ts'
    ]);

    // One call in the whole sidecar: `app.ts` builds the runtime, and the module defines it.
    // `app.ts` calls the builder once; the module that defines it calls it nowhere.
    const calls = [...sources].flatMap(([name, file]) => {
      const count = file.calls.filter((call) => call === 'createProviderRuntime').length;
      return count > 0 ? [`${name}: ${count}`] : [];
    });
    expect(calls.sort()).toEqual(['app.ts: 1']);
  });

  it("every feature that reads the query pool holds the runtime's pool", () => {
    // A second pool would work, but no profile generation would close it, and no edit stop it.
    const rt = runtime();
    const pools = {
      preview: rt.features.preview,
      generated: rt.features.generated,
      stream: rt.features.stream,
      databaseMap: rt.features.databaseMap,
      schema: rt.schemaService
    };
    const notShared = Object.entries(pools)
      .filter(([, feature]) => (feature as unknown as { pool: unknown }).pool !== rt.connectionPool)
      .map(([name]) => name);
    expect(notShared).toEqual([]);
  });

  it('dispose closes the pool, the monitoring clients, the Redis connections and the tunnels once, in that order', async () => {
    const rt = runtime();
    const order: string[] = [];
    spyOn(rt.connectionPool, 'closeAll').mockImplementation(async () => {
      order.push('pool');
    });
    spyOn(rt.monitoringClientPool, 'closeAll').mockImplementation(async () => {
      order.push('monitoring');
    });
    // The Redis connections close before the SSH tunnels they run through.
    spyOn(rt.redisConnections, 'closeAll').mockImplementation(async () => {
      order.push('redis');
    });
    spyOn(rt.sshTunnelManager, 'closeAllTunnels').mockImplementation(async () => {
      order.push('tunnels');
    });

    const broker = spyOn(rt.approvalBroker, 'dispose');

    await rt.dispose();
    await rt.dispose();

    expect(order).toEqual(['pool', 'monitoring', 'redis', 'tunnels']);
    // The approval broker's timers stop with the runtime, once.
    expect(broker).toHaveBeenCalledTimes(1);
  });

  it("the profile service's delete refuses the Redis leases, and a generation end closes them", async () => {
    const rt = runtime();
    const refused = spyOn(rt.redisConnections, 'refuse');
    const floors = spyOn(rt.redisConnections, 'raiseFloor');
    const closes: string[] = [];
    spyOn(rt.redisConnections, 'close').mockImplementation(async (id, below) => {
      closes.push(below === undefined ? id : `${id}<${below}`);
    });
    // Private fields, read to prove the wiring of `profileGates` and `createProfileResources`.
    const service = rt.profileService as unknown as {
      deleteEffects: {
        closeProfile(id: string): number;
        endConfiguration(id: string, revision: number): number;
      };
      resources: {
        dispose(id: string, reason: string, edited?: object): Promise<void>;
      };
    };
    service.deleteEffects.closeProfile('p1');
    service.deleteEffects.endConfiguration('p2', 3);
    expect(refused).toHaveBeenCalledWith('p1');
    expect(floors).toHaveBeenCalledWith('p2', 3);
    await service.resources.dispose('p2', 'edit', {
      changedColumns: ['postgresqlClientKey'],
      revision: 3
    });
    await service.resources.dispose('p3', 'disconnect');
    expect(closes).toEqual(['p2<3', 'p3']);
  });

  it('a close that fails does not stop the ones after it', async () => {
    const rt = runtime();
    spyOn(rt.connectionPool, 'closeAll').mockImplementation(async () => {
      throw new Error('pool close failed');
    });
    const tunnels = spyOn(rt.sshTunnelManager, 'closeAllTunnels').mockImplementation(
      async () => {}
    );

    await rt.dispose();

    expect(tunnels).toHaveBeenCalledTimes(1);
  });
});

describe('the owner rule', () => {
  it('finds an owner built outside the composition layer, and one built twice', () => {
    const fixtures = planted([
      ['providers/providerRuntime.ts', 'const tunnels = new SSHTunnelService();'],
      ['providers/mongodb/mongodbRuntime.ts', 'const pool = new ConnectionPool(tunnels);'],
      ['query/rogueFeature.ts', 'const pool = new ConnectionPool(tunnels);'],
      ['providers/sqlite/sqliteRuntime.ts', 'const tunnels = new SSHTunnelService();'],
      ['query/commented.ts', '// const pool = new ConnectionPool(tunnels);\nexport {};']
    ]);
    expect(ownerViolations(fixtures).sort()).toEqual([
      'ConnectionPool is built 2 times',
      'SSHTunnelService is built 2 times',
      'query/rogueFeature.ts: ConnectionPool'
    ]);
    // A helper beside a runtime file is not the composition layer.
    expect(
      ownerViolations(
        planted([['providers/mongodb/mongodbRuntimeParts.ts', 'new AdminClients();']])
      )
    ).toEqual(['providers/mongodb/mongodbRuntimeParts.ts: AdminClients']);
  });
});
