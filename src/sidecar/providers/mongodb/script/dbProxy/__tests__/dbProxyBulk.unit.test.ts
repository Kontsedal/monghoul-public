import { describe, expect, it } from 'bun:test';
import { createDbProxy } from '@sidecar/providers/mongodb/script/dbProxy/dbProxy';
import {
  createWriteGuard,
  WriteProtectionError
} from '@sidecar/providers/mongodb/script/dbProxy/writeGuard';

/**
 * A bulk builder writes at `execute()`, after the call that made it. The write must get the run's
 * signal, so Stop and the timeout reach it, be held until it settles, and be noted as a write.
 */

class FakeBulk {
  readonly seen: Array<{ signal?: AbortSignal } | undefined> = [];
  release: () => void = () => {};
  insert(_doc: unknown): this {
    return this;
  }
  execute(options?: { signal?: AbortSignal }): Promise<string> {
    this.seen.push(options);
    return new Promise((resolve) => {
      this.release = () => resolve('done');
    });
  }
}

function setup(protectedDatabases?: string[]) {
  const builders: FakeBulk[] = [];
  const collection = {
    initializeOrderedBulkOp: () => {
      const bulk = new FakeBulk();
      builders.push(bulk);
      return bulk;
    },
    initializeUnorderedBulkOp: () => {
      const bulk = new FakeBulk();
      builders.push(bulk);
      return bulk;
    }
  };
  const db: any = { databaseName: 'shop', collection: () => collection };
  const controller = new AbortController();
  const writeGuard = protectedDatabases
    ? createWriteGuard({
        connectionName: 'prod',
        writeProtection: { enabled: true, protectedDatabases },
        dbName: 'shop'
      })
    : undefined;
  const made = createDbProxy(db, controller.signal, { writeGuard });
  return { ...made, proxy: made.proxy as any, builders, controller };
}

describe('a bulk builder', () => {
  for (const [label, protectedDatabases] of [
    ['with no write protection', undefined],
    ['on a database outside the protected list', ['warehouse']]
  ] as const) {
    it(`gives execute the signal, notes the write and is held until it settles, ${label}`, async () => {
      const { proxy, builders, controller, settlePending, getObservations } = setup(
        protectedDatabases ? [...protectedDatabases] : undefined
      );
      const bulk = proxy.orders.initializeUnorderedBulkOp();
      // A chained call reaches the same execute.
      void bulk.insert({ a: 1 }).execute({ ordered: false });
      const [builder] = builders;
      expect(builder?.seen[0]?.signal).toBe(controller.signal);
      expect(getObservations().written).toEqual([{ dbName: 'shop', collectionName: 'orders' }]);

      let settled = false;
      const waiting = settlePending().then(() => {
        settled = true;
      });
      await Bun.sleep(5);
      expect(settled).toBe(false);
      builder?.release();
      await waiting;
      expect(settled).toBe(true);
    });
  }

  it('is refused on a protected database, before any builder exists', () => {
    const { proxy, builders } = setup(['shop']);
    expect(() => proxy.orders.initializeOrderedBulkOp()).toThrow(WriteProtectionError);
    expect(builders).toEqual([]);
  });
});
