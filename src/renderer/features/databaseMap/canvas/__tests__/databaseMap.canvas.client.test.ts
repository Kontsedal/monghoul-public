import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { createMapCanvas } from '@renderer/features/databaseMap/canvas/databaseMap.canvas';
import type { DatabaseMap, DatabaseMapRelationship } from '@shared/databaseMap/databaseMap';
import { describe, expect, it } from 'vitest';

/**
 * What the map tab draws and where it looks: a locate widens a narrowed map, a focus request
 * from elsewhere selects and locates, and a selection moved for a save goes back only while the
 * user has not moved it.
 */

const rel = (id: string, from: string, to: string): DatabaseMapRelationship => ({
  id,
  source: { collection: from, path: `${to}Id` },
  target: { collection: to, path: '_id' },
  tier: 'verified',
  score: 90,
  evidence: null,
  verdict: null,
  origin: 'scan',
  updatedAt: 'x'
});

const MAP = {
  connectionId: 'c',
  dbName: 'shop',
  collections: ['orders', 'customers', 'regions', 'audit'].map((name) => ({
    name,
    kind: 'collection',
    status: 'done',
    fields: []
  })),
  relationships: [rel('r1', 'orders', 'customers'), rel('r2', 'customers', 'regions')],
  findings: [],
  scan: null
} as unknown as DatabaseMap;

function setup() {
  const map = signal<DatabaseMap | undefined>(MAP);
  const def = defineController((ctx) => createMapCanvas(ctx, { map }));
  const c = createTestController(def, { deps: {} as never, props: undefined as never });
  return { c, canvas: c.api };
}

describe('createMapCanvas', () => {
  it('widens a narrowed map to locate a collection outside it, and numbers each locate', () => {
    const { c, canvas } = setup();
    canvas.setFocus('orders');
    canvas.viewport.set({ x: 1, y: 2, zoom: 1 });
    expect(canvas.only.value?.has('regions')).toBe(false);

    canvas.locateCollection('audit');
    expect(canvas.focus.value).toBeNull();
    expect(canvas.viewport.value).toBeNull();
    expect(canvas.selection.value).toEqual({ kind: 'collection', name: 'audit' });
    const first = canvas.locate.value?.seq ?? 0;
    canvas.locateCollection('audit');
    expect(canvas.locate.value).toEqual({ name: 'audit', seq: first + 1 });
    c.dispose();
  });

  it('keeps the narrowing when the collection is inside it', () => {
    const { c, canvas } = setup();
    canvas.setFocus('orders');
    canvas.locateCollection('customers');
    expect(canvas.focus.value).toBe('orders');
    c.dispose();
  });

  it('answers a focus request for a relationship by selecting it and locating its source', () => {
    const { c, canvas } = setup();
    canvas.view.set('findings');
    canvas.answerFocus({ tabId: 't', relationshipId: 'r2' } as never);
    expect(canvas.view.value).toBe('map');
    expect(canvas.selection.value).toEqual({ kind: 'relationship', id: 'r2' });
    expect(canvas.locate.value?.name).toBe('customers');
    c.dispose();
  });

  it('puts a moved selection back only while the user has not moved it', () => {
    const { c, canvas } = setup();
    canvas.selection.set({ kind: 'relationship', id: 'r1' });
    const restore = canvas.moveSelection({ kind: 'collection', name: 'orders' });
    restore();
    expect(canvas.selection.value).toEqual({ kind: 'relationship', id: 'r1' });

    const again = canvas.moveSelection({ kind: 'collection', name: 'orders' });
    canvas.selection.set({ kind: 'collection', name: 'audit' });
    again();
    expect(canvas.selection.value).toEqual({ kind: 'collection', name: 'audit' });
    c.dispose();
  });

  it('names the selected collection for a selected relationship by its source', () => {
    const { c, canvas } = setup();
    canvas.selection.set({ kind: 'relationship', id: 'r2' });
    expect(canvas.selectedCollectionName.value).toBe('customers');
    expect(canvas.selectedRelationship.value?.id).toBe('r2');
    c.dispose();
  });
});
