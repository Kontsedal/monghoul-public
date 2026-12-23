import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { createMapDecisions } from '@renderer/features/databaseMap/databaseMap.decisions';
import type { MapSelection } from '@renderer/features/databaseMap/databaseMap.types';
import type { DatabaseMap } from '@shared/databaseMap/databaseMap';
import { describe, expect, it, vi } from 'vitest';

/**
 * The decisions about the map's relationships on their own: Dismiss offers an Undo and moves the
 * selection through the canvas, and a failed save takes both back.
 */

const MAP = {
  relationships: [
    {
      id: 'r1',
      source: { collection: 'orders', path: 'customerId' },
      target: { collection: 'customers', path: '_id' }
    }
  ],
  collections: []
} as unknown as DatabaseMap;

function setup(saveFails = false) {
  const moves: MapSelection[] = [];
  const restores: MapSelection[] = [];
  const setVerdict = vi.fn(async () => {
    if (saveFails) throw new Error('disk full');
  });
  const def = defineController((ctx) =>
    createMapDecisions(ctx, {
      map: signal<DatabaseMap | undefined>(MAP),
      moveSelection: (next) => {
        moves.push(next);
        return () => restores.push(next);
      },
      target: () => ({ connectionId: 'c', dbName: 'shop' })
    })
  );
  const c = createTestController(def, {
    deps: {
      trpc: { databaseMap: { setVerdict: { mutate: setVerdict } } },
      toast: { error: vi.fn() }
    } as never,
    props: undefined as never
  });
  return { c, d: c.api, moves, restores, setVerdict };
}

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

describe('createMapDecisions', () => {
  it('offers an Undo and moves the selection to the source collection on Dismiss', async () => {
    const { c, d, moves, restores, setVerdict } = setup();
    d.dismiss('r1');
    await flush();
    expect(d.undo.value).toEqual({
      id: 'r1',
      label: 'orders.customerId → customers',
      source: 'orders'
    });
    expect(moves).toEqual([{ kind: 'collection', name: 'orders' }]);
    expect(restores).toEqual([]);
    expect(setVerdict).toHaveBeenCalledWith({
      connectionId: 'c',
      dbName: 'shop',
      relationshipId: 'r1',
      verdict: 'dismissed'
    });
    c.dispose();
  });

  it('takes the Undo and the move back when the save fails', async () => {
    const { c, d, restores } = setup(true);
    d.dismiss('r1');
    await flush();
    expect(d.undo.value).toBeNull();
    expect(restores).toEqual([{ kind: 'collection', name: 'orders' }]);
    c.dispose();
  });
});
