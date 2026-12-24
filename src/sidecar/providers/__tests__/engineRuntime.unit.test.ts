import { describe, expect, it } from 'bun:test';
import type { SqlMonitoringFeature } from '@sidecar/monitoring/sqlMonitoringFeature';
import type {
  EngineConnections,
  EngineCoordinator,
  EngineRuntime,
  EngineTransfer,
  RegisteredEngine
} from '@sidecar/providers/engineRuntime';
import { registerEngines } from '@sidecar/providers/engineRuntime';
import {
  createProviderRegistry,
  type POSTGRESQL_PROVIDER,
  type REDIS_PROVIDER,
  type SQLITE_PROVIDER
} from '@sidecar/providers/providerRegistry';

/**
 * The registration of the engine runtimes: what the registry holds decides what is registered and
 * built, and an engine's descriptor decides which feature parts its runtime must have.
 */

const connections: EngineConnections = {
  refuse: () => {},
  allow: () => {},
  raiseFloor: () => {},
  openIds: () => [],
  close: async () => {},
  closeAll: async () => {}
};

/** A fake engine that records what the registration did with it. */
function fakeEngine(providerId: string, log: string[], parts: Partial<RegisteredEngine> = {}) {
  const engine: RegisteredEngine = {
    providerId,
    registerExecutors: () => {
      log.push(`${providerId}: executors`);
    },
    closeSteps: [
      {
        name: `the ${providerId} connections`,
        close: async () => {
          log.push(`${providerId}: closed`);
        }
      }
    ],
    ...parts
  };
  return engine;
}

const transfer = (providerId: string, log: string[]) => (): EngineTransfer => {
  log.push(`${providerId}: transfer`);
  return {
    reader: { providerId } as EngineTransfer['reader'],
    writer: { providerId } as EngineTransfer['writer']
  };
};

const monitor = (providerId: string, log: string[]) => (): SqlMonitoringFeature => {
  log.push(`${providerId}: monitoring`);
  return {} as SqlMonitoringFeature;
};

const coordinator: EngineCoordinator = {
  register: () => {},
  newOperationId: () => 'op-1',
  run: async () => {
    throw new Error('no run in this test');
  }
};

describe('registerEngines', () => {
  it('registers the executors and builds the features of only what the registry holds', () => {
    const log: string[] = [];
    const registry = createProviderRegistry([
      { id: 'alpha', displayName: 'Alpha', features: ['transfer'] },
      { id: 'beta', displayName: 'Beta', features: ['monitoring'] }
    ]);
    const registered = registerEngines(registry, coordinator, [
      fakeEngine('alpha', log, {
        transfer: transfer('alpha', log),
        monitoring: monitor('alpha', log)
      }),
      fakeEngine('beta', log, {
        transfer: transfer('beta', log),
        monitoring: monitor('beta', log)
      }),
      // An engine the registry does not hold: nothing of it is registered or built.
      fakeEngine('gamma', log, {
        transfer: transfer('gamma', log),
        monitoring: monitor('gamma', log)
      })
    ]);

    expect(log).toEqual([
      'alpha: executors',
      'alpha: transfer',
      'beta: executors',
      'beta: monitoring'
    ]);
    expect(registered.tableReaders.map((reader): string => reader.providerId)).toEqual(['alpha']);
    expect(registered.tableWriters.map((writer): string => writer.providerId)).toEqual(['alpha']);
    expect(Object.keys(registered.monitoring)).toEqual(['beta']);
  });

  it("closes every engine, registered or not, in the engines' order", async () => {
    const log: string[] = [];
    const registry = createProviderRegistry([{ id: 'beta', displayName: 'Beta' }]);
    const registered = registerEngines(registry, coordinator, [
      fakeEngine('alpha', log),
      fakeEngine('beta', log)
    ]);
    log.length = 0;
    for (const step of registered.closeSteps) await step.close();
    expect(registered.closeSteps.map((step) => step.name)).toEqual([
      'the alpha connections',
      'the beta connections'
    ]);
    expect(log).toEqual(['alpha: closed', 'beta: closed']);
  });

  it("sums the engines' pending grid changes and tells each engine of a closed tab", () => {
    const forgotten: string[] = [];
    const registry = createProviderRegistry([]);
    const registered = registerEngines(registry, coordinator, [
      fakeEngine('alpha', [], { pendingGridChanges: () => 2 }),
      fakeEngine('beta', [], { forgetTab: (tabId) => forgotten.push(`beta ${tabId}`) }),
      fakeEngine('gamma', [], { pendingGridChanges: () => 3 })
    ]);
    expect(registered.pendingGridChanges('t1')).toBe(5);
    registered.forgetTab('t1');
    expect(forgotten).toEqual(['beta t1']);
  });
});

describe('the typed engine runtime', () => {
  const common = {
    connections,
    registerExecutors: () => {},
    closeSteps: []
  };
  const log: string[] = [];

  it('takes a part for each feature its descriptor lists, and refuses one it does not list', () => {
    const postgresql: EngineRuntime<typeof POSTGRESQL_PROVIDER> = {
      ...common,
      providerId: 'postgresql',
      transfer: transfer('postgresql', log),
      monitoring: monitor('postgresql', log)
    };
    const sqlite: EngineRuntime<typeof SQLITE_PROVIDER> = {
      ...common,
      providerId: 'sqlite',
      transfer: transfer('sqlite', log),
      // @ts-expect-error SQLite's descriptor lists no `monitoring`, so its runtime builds none.
      monitoring: monitor('sqlite', log)
    };
    // @ts-expect-error Redis's descriptor lists `monitoring`, so its runtime must build one.
    const redis: EngineRuntime<typeof REDIS_PROVIDER> = {
      ...common,
      providerId: 'redis'
    };
    const misnamed: EngineRuntime<typeof REDIS_PROVIDER> = {
      ...common,
      // @ts-expect-error A runtime answers its own descriptor's ID.
      providerId: 'postgresql',
      monitoring: monitor('redis', log)
    };
    expect([postgresql, sqlite, redis, misnamed].map((engine) => engine.providerId)).toEqual([
      'postgresql',
      'sqlite',
      'redis',
      'postgresql'
    ]);
  });
});
