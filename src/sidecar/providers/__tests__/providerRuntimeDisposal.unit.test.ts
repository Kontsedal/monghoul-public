import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { OperationsModel } from '@sidecar/operations/operationsModel';
import { logger } from '@sidecar/platform/logger';
import { CatalogClients } from '@sidecar/providers/mongodb/client/catalogClients';
import {
  createProviderRuntime,
  type ProviderRuntime,
  type RuntimeModels
} from '@sidecar/providers/providerRuntime';

/**
 * The composition's close order: MongoDB's clients, each engine's in registration order, then the
 * SSH tunnels every client talks through and the OIDC sign-ins.
 */

const built: ProviderRuntime[] = [];
function runtime(): ProviderRuntime {
  // The runtime reads these models only after a run, a write or a profile change.
  const models = {
    workspaceModel: { bindReviews: () => {}, bindResults: () => {} },
    catalogModel: { schemaStore: {} },
    operationsModel: new OperationsModel(),
    operationLogsModel: {}
  } as unknown as RuntimeModels;
  const rt = createProviderRuntime(models, {});
  built.push(rt);
  return rt;
}

afterEach(async () => {
  for (const rt of built.splice(0)) await rt.dispose();
});

describe("the provider runtime's dispose", () => {
  it('closes every owner once, in the stated order', async () => {
    const log: string[] = [];
    const catalog = spyOn(CatalogClients.prototype, 'closeAll').mockImplementation(async () => {
      log.push('catalog');
    });
    const rt = runtime();
    const record = (name: string) => async () => {
      log.push(name);
    };
    spyOn(rt.connectionPool, 'closeAll').mockImplementation(record('pool'));
    spyOn(rt.monitoringClientPool, 'closeAll').mockImplementation(record('monitoring'));
    spyOn(rt.adminClients, 'closeAll').mockImplementation(record('admin'));
    spyOn(rt.postgresqlSessions, 'closeAll').mockImplementation(record('postgresql sessions'));
    spyOn(rt.postgresqlLeases, 'closeAll').mockImplementation(() => {
      log.push('postgresql leases');
    });
    spyOn(rt.postgresqlContexts, 'closeAll').mockImplementation(record('postgresql contexts'));
    spyOn(rt.clickhouseContexts, 'closeAll').mockImplementation(record('clickhouse'));
    spyOn(rt.sqliteContexts, 'closeAll').mockImplementation(record('sqlite'));
    spyOn(rt.redisConnections, 'closeAll').mockImplementation(record('redis'));
    spyOn(rt.sshTunnelManager, 'closeAllTunnels').mockImplementation(record('tunnels'));
    spyOn(rt.oidcSignIns, 'dispose').mockImplementation(record('oidc'));

    await rt.dispose();
    await rt.dispose();
    catalog.mockRestore();

    expect(log).toEqual([
      'pool',
      'monitoring',
      'catalog',
      'admin',
      // An open transaction rolls back before its lease and its client close.
      'postgresql sessions',
      'postgresql leases',
      'postgresql contexts',
      'clickhouse',
      'sqlite',
      'redis',
      'tunnels',
      'oidc'
    ]);
  });

  it('logs a failed close by its name and runs the next', async () => {
    const rt = runtime();
    spyOn(rt.postgresqlContexts, 'closeAll').mockImplementation(async () => {
      throw new Error('close failed');
    });
    const clickhouse = spyOn(rt.clickhouseContexts, 'closeAll').mockImplementation(async () => {});
    const errors = spyOn(logger, 'error');

    await rt.dispose();

    const messages = errors.mock.calls.map((call) => call[1]);
    errors.mockRestore();
    expect(messages).toContain('Error closing the PostgreSQL contexts');
    expect(clickhouse).toHaveBeenCalledTimes(1);
  });
});
