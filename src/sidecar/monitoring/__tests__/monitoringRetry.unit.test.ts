import { describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@shared/connectionTypes';
import { createMonitoringRouter } from '@sidecar/monitoring/monitoring';
import type { MongoMonitoringFeature } from '@sidecar/providers/mongodb/mongodbFeatures';
import { StaleProfileRevisionError } from '@sidecar/providers/providerUnavailable';
import { createCallerFactory } from '@sidecar/trpc';
import { rejection } from '@tests/helpers/rejection';

/**
 * A monitoring read that an edit of the client overtook reads the profile once more: the newer
 * configuration serves it, as v1's pool served it.
 */

const client = {
  db: () => ({
    command: async (cmd: Record<string, unknown>) => {
      if (cmd['replSetGetStatus']) throw new Error('not a replica set');
      return { uptime: 5, version: '7.0.0', host: 'h', connections: {}, opcounters: {}, mem: {} };
    }
  })
};

function setup(staleTimes: number) {
  const revisions: number[] = [];
  let reads = 0;
  const monitoring: MongoMonitoringFeature = {
    client: async (connection) => {
      revisions.push(connection.configRevision ?? 0);
      if (revisions.length <= staleTimes) throw new StaleProfileRevisionError(connection.id);
      return client as never;
    }
  };
  const appRouter = createMonitoringRouter({
    features: { monitoring },
    providerOf: async () => 'mongodb',
    connectionService: {
      getById: async () => {
        reads++;
        return {
          id: 'p1',
          name: 'p1',
          uri: 'mongodb://h',
          databases: [],
          configRevision: reads
        } as ConnectionData;
      }
    },
    monitoringClientPool: { dropClient: async () => {} } as never
  });
  return { caller: createCallerFactory(appRouter)({}), revisions };
}

describe('a monitoring read across an edit of the client', () => {
  it('reads the profile once more and answers from the newer configuration', async () => {
    const { caller, revisions } = setup(1);
    const status = await caller.getServerStatus({ connectionId: 'p1' });
    expect(status.uptime).toBe(5);
    expect(revisions).toEqual([1, 2]);
  });

  it('a second stale answer reaches the caller', async () => {
    const { caller, revisions } = setup(2);
    expect(await rejection(caller.getServerStatus({ connectionId: 'p1' }))).toBeTruthy();
    expect(revisions).toEqual([1, 2]);
  });
});
