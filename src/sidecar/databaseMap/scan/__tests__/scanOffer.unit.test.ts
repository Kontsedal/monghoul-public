import { describe, expect, it } from 'bun:test';
import type { DatabaseMapModel } from '@sidecar/databaseMap/databaseMapModel';
import { createDatabaseMapRouter } from '@sidecar/databaseMap/databaseMapRouter';
import { createScanOffers, OFFERS_OFF_KEY } from '@sidecar/databaseMap/scan/scanOffer';
import { createCallerFactory } from '@sidecar/trpc';

/**
 * The offer to scan a MongoDB database: the sidecar decides, from the scan rows, the running scans,
 * the declined databases and the switch.
 */

function memoryKv() {
  const values = new Map<string, string>();
  return {
    values,
    get: (key: string) => values.get(key) ?? null,
    set: (key: string, value: string) => void values.set(key, value)
  };
}

function setup(options: { scanned?: string[]; running?: string[]; related?: string[] } = {}) {
  const kv = memoryKv();
  const scanned = new Set(options.scanned ?? []);
  const running = new Set(options.running ?? []);
  const offers = createScanOffers({
    kv,
    latestScan: async (connectionId, dbName) =>
      scanned.has(`${connectionId}/${dbName}`) ? { id: 's1' } : null,
    isScanning: (connectionId, dbName) => running.has(`${connectionId}/${dbName}`),
    listRelationships: async (connectionId, dbName) =>
      (options.related ?? []).includes(`${connectionId}/${dbName}`) ? [{ id: 'r1' }] : []
  });
  return { kv, offers, scanned, running };
}

describe('createScanOffers', () => {
  it('offers a database with no scan row, and not one with a scan row', async () => {
    const { offers } = setup({ scanned: ['c1/shop'] });
    expect(await offers.offerFor('c1', 'logs')).toBe(true);
    expect(await offers.offerFor('c1', 'shop')).toBe(false);
  });

  it('a running scan, a declined database and the switch off each stop the offer', async () => {
    const { offers, kv } = setup({ running: ['c1/live'] });
    expect(await offers.offerFor('c1', 'live')).toBe(false);
    offers.decline('c1', 'logs');
    expect(await offers.offerFor('c1', 'logs')).toBe(false);
    // The decline is per database: the same name on another connection is still offered.
    expect(await offers.offerFor('c2', 'logs')).toBe(true);
    offers.setOffersOff(true);
    expect(kv.get(OFFERS_OFF_KEY)).toBe('true');
    expect(offers.offersOff()).toBe(true);
    expect(await offers.offerFor('c2', 'logs')).toBe(false);
    offers.setOffersOff(false);
    expect(await offers.offerFor('c2', 'logs')).toBe(true);
  });
});

describe('the databases never offered', () => {
  it('a system database, and a map with a relationship a person added, are not offered', async () => {
    const { offers } = setup({ related: ['c1/shop'] });
    for (const dbName of ['admin', 'config', 'local']) {
      expect(await offers.offerFor('c1', dbName)).toBe(false);
    }
    expect(await offers.offerFor('c1', 'shop')).toBe(false);
    expect(await offers.offerFor('c1', 'logs')).toBe(true);
  });
});

describe('the offer routes', () => {
  function routes(providerOf: (id: string) => string | undefined) {
    const kv = memoryKv();
    const deleted: string[] = [];
    const model = {
      isScanning: () => false,
      mapRows: { latestScan: async () => null, listRelationships: async () => [] },
      deleteMap: async (input: { dbName: string }) => {
        deleted.push(input.dbName);
        return { removed: 1 };
      }
    } as unknown as DatabaseMapModel;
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
        providerOf: async (id) => providerOf(id),
        connectionService: {
          getById: async (id: string) => (id === 'm1' ? { id: 'm1', name: 'Prod' } : undefined)
        } as never,
        databaseMapModel: model,
        kv
      })
    )({});
    return { caller, kv, deleted };
  }

  it('offers MongoDB only; another engine and a gone profile answer false, never an error', async () => {
    const { caller } = routes((id) =>
      id === 'm1' ? 'mongodb' : id === 'p1' ? 'postgresql' : undefined
    );
    // The answer names the connection, for the tip's words.
    expect(await caller.offer({ connectionId: 'm1', dbName: 'shop' })).toEqual({
      offer: true,
      connectionName: 'Prod'
    });
    for (const connectionId of ['p1', 'gone']) {
      expect(await caller.offer({ connectionId, dbName: 'shop' })).toEqual({ offer: false });
    }
  });

  it('Not now and Delete Map each stop the offer for that database; the switch is kept', async () => {
    const { caller, deleted } = routes(() => 'mongodb');
    await caller.declineOffer({ connectionId: 'm1', dbName: 'shop' });
    expect(await caller.offer({ connectionId: 'm1', dbName: 'shop' })).toEqual({ offer: false });
    // A map the user deleted is not offered again.
    await caller.deleteMap({ connectionId: 'm1', dbName: 'logs', keepDecisions: false });
    expect(deleted).toEqual(['logs']);
    expect(await caller.offer({ connectionId: 'm1', dbName: 'logs' })).toEqual({ offer: false });
    expect(await caller.offersOff()).toEqual({ off: false });
    await caller.setOffersOff({ off: true });
    expect(await caller.offersOff()).toEqual({ off: true });
    expect(await caller.offer({ connectionId: 'm1', dbName: 'other' })).toEqual({ offer: false });
  });
});
