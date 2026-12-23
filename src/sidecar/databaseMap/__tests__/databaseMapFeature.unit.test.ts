import { describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@shared/connectionTypes';
import { DatabaseMapFeature } from '@sidecar/databaseMap/databaseMapFeature';
import { rejection } from '@tests/helpers/rejection';

/**
 * The `databaseMap` feature's reference lookup: the pool gets the request signal, a stop ends a
 * pending read, and the time counts the read only.
 */

const profile = { id: 'p1', name: 'p1', uri: 'mongodb://h', databases: [] } as ConnectionData;
const target = { dbName: 'd', collection: 'c', path: '_id', value: 1 };

function setup(findOne: () => Promise<unknown>) {
  let clock = 0;
  const poolSignals: (AbortSignal | undefined)[] = [];
  const client = {
    db: () => ({ collection: () => ({ findOne }) })
  };
  const feature = new DatabaseMapFeature({
    adminClients: { acquire: async () => ({ client: client as never, release: async () => {} }) },
    pool: {
      getOrCreate: async (_connection: ConnectionData, signal?: AbortSignal) => {
        poolSignals.push(signal);
        clock += 1000;
        return client as never;
      }
    },
    now: () => clock
  });
  return { feature, poolSignals, tick: (ms: number) => (clock += ms) };
}

describe('the databaseMap feature', () => {
  it('reads on the pool under the request signal, and times the read only', async () => {
    let tick: (ms: number) => void = () => {};
    const made = setup(async () => {
      tick(7);
      return { _id: 1 };
    });
    tick = made.tick;
    const request = new AbortController();
    const answer = await made.feature.followReference(profile, target, request.signal);
    expect(answer).toEqual({ document: { _id: 1 }, ms: 7 });
    expect(made.poolSignals).toHaveLength(1);
    expect(made.poolSignals[0]).toBe(request.signal);
  });

  it('a stop ends a read that is still pending', async () => {
    let entered: () => void = () => {};
    const reading = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const { feature } = setup(() => {
      entered();
      return new Promise(() => {});
    });
    const request = new AbortController();
    const pending = rejection(feature.followReference(profile, target, request.signal));
    await reading;
    request.abort();
    expect(((await pending) as Error).name).toBe('AbortError');
  });
});
