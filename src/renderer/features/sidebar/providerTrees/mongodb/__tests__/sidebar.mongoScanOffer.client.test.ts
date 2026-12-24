import { signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { mongoNavigationController } from '@renderer/features/sidebar/providerTrees/mongodb/sidebar.mongoNavigation';
import { resetScanOffers } from '@renderer/features/tips/scanOffer';
import { encodeTreeId } from '@renderer/utils/treeIds';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A MongoDB database opened in the tree asks about the scan offer: the connection row's own list
 * does not, and each database is asked once.
 */

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  resetScanOffers();
});

function deps(asks: (input: { connectionId: string; dbName: string }) => Promise<unknown>) {
  const never = () => new Promise<never>(() => {});
  return {
    trpc: {
      providerCatalog: { listChildren: { query: never }, describeChildren: { query: never } },
      databaseMap: { offer: { query: asks } }
    },
    tips: { show: vi.fn(), offer: vi.fn(() => true) },
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
  };
}

describe('a database the tree restored at startup', () => {
  it('asks nothing until the user closes it and opens it again', async () => {
    const asks = vi.fn(async (_input: { connectionId: string; dbName: string }) => ({
      offer: false
    }));
    const shop = encodeTreeId('db', 'c1', 'shop');
    const expanded = signal<readonly string[]>([encodeTreeId('connection', 'c1'), shop]);
    const c = createTestController(mongoNavigationController, {
      deps: deps(asks) as never,
      props: { connectionId: 'c1', expandedItems: expanded }
    });
    await settle();
    expect(asks).not.toHaveBeenCalled();
    expanded.set([encodeTreeId('connection', 'c1')]);
    await settle();
    expanded.set([encodeTreeId('connection', 'c1'), shop]);
    await settle();
    expect(asks).toHaveBeenCalledTimes(1);
    c.dispose();
  });
});

describe("the tree's MongoDB member and the scan offer", () => {
  it('asks once for each opened database, and not for the connection row', async () => {
    const asks = vi.fn(async (_input: { connectionId: string; dbName: string }) => ({
      offer: false
    }));
    const never = () => new Promise<never>(() => {});
    const deps = {
      trpc: {
        providerCatalog: { listChildren: { query: never }, describeChildren: { query: never } },
        databaseMap: { offer: { query: asks } }
      },
      tips: { show: vi.fn(), offer: vi.fn(() => true) },
      toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
    };
    const expanded = signal<readonly string[]>([encodeTreeId('connection', 'c1')]);
    const c = createTestController(mongoNavigationController, {
      deps: deps as never,
      props: { connectionId: 'c1', expandedItems: expanded }
    });
    await settle();
    expect(asks).not.toHaveBeenCalled();
    expanded.set([encodeTreeId('connection', 'c1'), encodeTreeId('db', 'c1', 'shop')]);
    await settle();
    // Closed and opened again in the same session: no second ask.
    expanded.set([encodeTreeId('connection', 'c1')]);
    expanded.set([encodeTreeId('connection', 'c1'), encodeTreeId('db', 'c1', 'shop')]);
    await settle();
    expect(asks.mock.calls.map(([input]) => input)).toEqual([
      { connectionId: 'c1', dbName: 'shop' }
    ]);
    c.dispose();
  });
});
