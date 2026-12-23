import { describe, expect, it, spyOn } from 'bun:test';
import type { EngineCoordinator } from '@sidecar/providers/engineRuntime';
import { createProviderRegistry, providerRegistry } from '@sidecar/providers/providerRegistry';
import { SqliteContexts } from '@sidecar/providers/sqlite/host/sqliteContexts';
import {
  createSqliteRuntime,
  type SqliteRuntimeDeps
} from '@sidecar/providers/sqlite/sqliteRuntime';

/**
 * SQLite's runtime alone: what it builds, what it registers on the coordinator, and its close.
 * Nothing here starts a host process: a host starts at a lease.
 */

function deps(registry = providerRegistry): SqliteRuntimeDeps & { registered: string[] } {
  const registered: string[] = [];
  const coordinator: EngineCoordinator = {
    register: (executor) => {
      registered.push(`${executor.providerId}:${executor.requestKind ?? 'statement'}`);
    },
    newOperationId: () => 'op-1',
    run: async () => {
      throw new Error('no run in this test');
    }
  };
  return {
    registered,
    contexts: new SqliteContexts(),
    profiles: {
      sqliteTarget: async () => {
        throw new Error('no profile in this test');
      },
      sqliteRunProfile: async () => {
        throw new Error('no profile in this test');
      }
    },
    coordinator,
    registry,
    // The models are read only when a run, a write or a catalog read happens.
    models: { workspaceModel: {} } as unknown as SqliteRuntimeDeps['models']
  };
}

describe("SQLite's runtime", () => {
  it('builds its services on the contexts it is given', () => {
    const input = deps();
    const runtime = createSqliteRuntime(input);
    expect(runtime.providerId).toBe('sqlite');
    expect(runtime.connections).toBe(input.contexts);
    expect(runtime.services.sqliteContexts).toBe(input.contexts);
    expect(runtime.services.sqliteMutations.pendingCount('t1')).toBe(0);
    expect(runtime.pendingGridChanges?.('t1')).toBe(0);
    // The Database Map's reader exists when the registry lists the feature.
    expect(runtime.services.sqliteMapReader).toBeDefined();
  });

  it('a registry without the Database Map builds no map reader', () => {
    const registry = createProviderRegistry([{ id: 'sqlite', displayName: 'SQLite' }]);
    const runtime = createSqliteRuntime(deps(registry));
    expect(runtime.services.sqliteMapReader).toBeUndefined();
  });

  it('registers its four executors only when asked, on the coordinator it is given', () => {
    const input = deps();
    const runtime = createSqliteRuntime(input);
    expect(input.registered).toEqual([]);
    runtime.registerExecutors(input.coordinator);
    expect(input.registered.sort()).toEqual([
      'sqlite:row-changes',
      'sqlite:script',
      'sqlite:statement',
      'sqlite:table-import-batch'
    ]);
  });

  it('closes its host processes in its one close step', async () => {
    const input = deps();
    const runtime = createSqliteRuntime(input);
    const closeAll = spyOn(input.contexts, 'closeAll');
    expect(runtime.closeSteps.map((step) => step.name)).toEqual(['the SQLite host processes']);
    for (const step of runtime.closeSteps) await step.close();
    expect(closeAll).toHaveBeenCalledTimes(1);
  });
});
