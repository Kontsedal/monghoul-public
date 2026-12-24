import { describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@shared/connectionTypes';
import type { AdminClients } from '@sidecar/providers/mongodb/client/adminClients';
import { StatsService } from '@sidecar/providers/mongodb/schema/statsService';
import { StaleProfileRevisionError } from '@sidecar/providers/providerUnavailable';
import { rejection } from '@tests/helpers/rejection';

/**
 * The `stats` feature: each read opens its own client through the admin role with the caller's
 * signal, releases it on every exit, and writes no stats a stop ended.
 */

const connection = { id: 'p1', name: 'p1', uri: 'mongodb://h', databases: [] } as ConnectionData;

function setup(db: Record<string, unknown>, acquireError?: Error) {
  const writes: unknown[] = [];
  const signals: AbortSignal[] = [];
  let released = 0;
  const admin = {
    acquire: async (_connection: ConnectionData, signal: AbortSignal) => {
      signals.push(signal);
      if (acquireError) throw acquireError;
      return {
        client: { db: () => db },
        release: async () => {
          released++;
        }
      };
    }
  } as unknown as AdminClients;
  const catalog = {
    setDbSizeStats: async (input: unknown) => {
      writes.push(input);
    },
    setCollectionSizeStats: async (input: unknown) => {
      writes.push(input);
    }
  };
  const service = new StatsService(catalog as never, admin);
  return { service, writes, signals, released: () => released };
}

describe('StatsService', () => {
  it('reads a database size with the caller signal, stores it and releases the client', async () => {
    const { service, writes, signals, released } = setup({
      stats: async () => ({ dataSize: 10, storageSize: 20, indexSize: 5 })
    });
    const signal = new AbortController().signal;
    const size = await service.calculateDbSize(connection, 'db', signal);
    expect(size).toMatchObject({ dataSize: 10, storageSize: 20, indexSize: 5 });
    expect(signals).toHaveLength(1);
    expect(signals[0]).toBe(signal);
    expect(writes).toHaveLength(1);
    expect(released()).toBe(1);
  });

  it('a stop during the read stores nothing and still releases the client', async () => {
    const controller = new AbortController();
    const { service, writes, released } = setup({
      stats: async () => {
        controller.abort(new Error('Operation cancelled'));
        return { dataSize: 10 };
      }
    });
    await rejection(service.calculateDbSize(connection, 'db', controller.signal));
    expect(writes).toEqual([]);
    expect(released()).toBe(1);
  });

  it('a collection that does not exist has empty stats and stores nothing', async () => {
    const { service, writes } = setup({
      listCollections: () => ({ toArray: async () => [] })
    });
    const stats = await service.calculateCollectionStats(
      connection,
      'db',
      'gone',
      new AbortController().signal
    );
    expect(stats.documentCount).toBe(0);
    expect(writes).toEqual([]);
  });

  it('a stop during collStats stores nothing', async () => {
    const controller = new AbortController();
    const { service, writes } = setup({
      listCollections: () => ({ toArray: async () => [{ name: 'c' }] }),
      command: async () => {
        controller.abort(new Error('Operation cancelled'));
        return { size: 1, storageSize: 1, count: 1, avgObjSize: 1, totalIndexSize: 1, nindexes: 1 };
      }
    });
    await rejection(service.calculateCollectionStats(connection, 'db', 'c', controller.signal));
    expect(writes).toEqual([]);
  });

  it('the replica set status maps the members', async () => {
    const { service } = setup({
      command: async () => ({
        set: 'rs0',
        members: [{ name: 'h:1', health: 1, state: 1, stateStr: 'PRIMARY', self: true, x: 1 }]
      })
    });
    expect(await service.replicaSetStatus(connection, new AbortController().signal)).toEqual({
      setName: 'rs0',
      members: [{ name: 'h:1', health: 1, state: 1, stateStr: 'PRIMARY', self: true }]
    });
  });

  it('a server that is no replica set, or a failed open, reads as null, as in v1', async () => {
    const notReplica = setup({
      command: async () => {
        throw new Error('not running with --replSet');
      }
    });
    expect(
      await notReplica.service.replicaSetStatus(connection, new AbortController().signal)
    ).toBe(null);
    const down = setup({}, new Error('connect ECONNREFUSED'));
    expect(await down.service.replicaSetStatus(connection, new AbortController().signal)).toBe(
      null
    );
  });

  it('a stop and a configuration an edit ended reach the caller', async () => {
    const stale = setup({}, new StaleProfileRevisionError('p1'));
    expect(
      await rejection(stale.service.replicaSetStatus(connection, new AbortController().signal))
    ).toBeInstanceOf(StaleProfileRevisionError);

    const controller = new AbortController();
    const stopped = setup({
      command: async () => {
        controller.abort(new Error('Operation cancelled'));
        throw new Error('the client closed');
      }
    });
    expect(
      ((await rejection(stopped.service.replicaSetStatus(connection, controller.signal))) as Error)
        .message
    ).toBe('the client closed');
  });
});
