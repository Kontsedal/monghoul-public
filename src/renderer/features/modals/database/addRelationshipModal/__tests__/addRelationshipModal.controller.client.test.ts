/**
 * Add Relationship from its second door, a result's context menu. There the source is filled in,
 * the database may never have been scanned, and the field may be one an aggregation made up, so
 * what this file holds is those three cases and the notice after the save.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  addedNotice,
  addRelationshipModalController,
  guessTarget
} from '@renderer/features/modals/database/addRelationshipModal/addRelationshipModal.controller';
import type {
  DatabaseMapRelationship,
  RelationshipEvidence
} from '@shared/databaseMap/databaseMap';
import { fakeCatalogRoutes } from '@tests/helpers/client/fakeCatalog';
import { fakeProfileRoutes } from '@tests/helpers/client/fakeProfiles';
import { describe, expect, it, vi } from 'vitest';

const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

const CONNECTION = {
  id: 'conn-1',
  name: 'Production',
  databases: [
    {
      name: 'shop',
      collections: [{ name: 'orders' }, { name: 'coupons' }, { name: 'system.views' }]
    }
  ]
};

function relationship(evidence: Partial<RelationshipEvidence> | null): DatabaseMapRelationship {
  return {
    id: 'rel-1',
    source: { collection: 'orders', path: 'supplierId' },
    target: { collection: 'suppliers', path: '_id' },
    tier: 'likely',
    score: 0,
    evidence: evidence as RelationshipEvidence | null,
    verdict: 'confirmed',
    origin: 'user',
    updatedAt: '2026-09-30T12:00:00.000Z'
  } as DatabaseMapRelationship;
}

function setup(
  collections: { name: string; fields: string[] }[],
  added = relationship({ values: { tested: 3, matched: 3, valueType: 'ObjectId' } } as never)
) {
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const modals = { close: vi.fn() };
  const addRelationship = vi.fn(async () => added);
  const deps = {
    trpc: {
      // The profile carries no tree; the database's cached list answers the collections.
      providerProfiles: fakeProfileRoutes(() => [CONNECTION]),
      providerCatalog: fakeCatalogRoutes(() => [CONNECTION]),
      databaseMap: { addRelationship: { mutate: addRelationship } }
    },
    toast,
    modals
  };
  const c = createTestController(addRelationshipModalController, {
    deps: deps as never,
    props: {
      connectionId: 'conn-1',
      dbName: 'shop',
      collections,
      source: { collection: 'orders', path: 'supplierId' },
      modalId: 'm1'
    }
  });
  return { c, toast, modals, addRelationship };
}

describe('Add Relationship opened from a result', () => {
  it("lists the database's cached collections when the map has none", async () => {
    const { c } = setup([]);
    await flush();
    // A database never scanned: the tree still knows its collections, and `system.` is left out.
    expect(c.api.collectionNames.value).toEqual(['coupons', 'orders']);
    c.dispose();
  });

  it("adds the database's cached collections to those of the map, once each", async () => {
    const { c } = setup([
      { name: 'suppliers', fields: ['_id', 'name'] },
      { name: 'orders', fields: ['_id', 'status'] }
    ]);
    await flush();
    expect(c.api.collectionNames.value).toEqual(['coupons', 'orders', 'suppliers']);
    c.dispose();
  });

  it('keeps the filled-in field in its list when the stored schema does not have it', async () => {
    const { c } = setup([{ name: 'orders', fields: ['_id', 'status'] }]);
    await flush();
    expect(c.api.sourcePath.value).toBe('supplierId');
    expect(c.api.sourceFields.value).toEqual(['supplierId', 'status']);
    // Another collection's list is its own.
    c.api.setSourceCollection('coupons');
    expect(c.api.sourceFields.value).toEqual([]);
    c.dispose();
  });

  it('says what the check found when it saves', async () => {
    const { c, toast, modals, addRelationship } = setup([{ name: 'suppliers', fields: ['_id'] }]);
    await flush();
    c.api.setTargetCollection('suppliers');
    await c.api.submit();
    expect(addRelationship).toHaveBeenCalledWith(
      expect.objectContaining({
        source: { collection: 'orders', path: 'supplierId' },
        target: { collection: 'suppliers', path: '_id' }
      })
    );
    expect(modals.close).toHaveBeenCalledWith('m1');
    expect(toast.success).toHaveBeenCalledWith('Relationship added', {
      detail: expect.stringMatching(/^Confirmed\. 3 of 3 sampled .* found in suppliers\.$/)
    });
    c.dispose();
  });
});

describe('the target the dialog fills in', () => {
  const NAMES = ['categories', 'coupons', 'customers', 'orders', 'suppliers'];

  it('is the one collection the field name points at', () => {
    expect(guessTarget('customerId', NAMES)).toBe('customers');
    expect(guessTarget('customer_id', NAMES)).toBe('customers');
    expect(guessTarget('items.supplierIds', NAMES)).toBe('suppliers');
    expect(guessTarget('couponRef', NAMES)).toBe('coupons');
  });

  it('is nothing when the name has no reference suffix, or no collection fits', () => {
    expect(guessTarget('referredBy', NAMES)).toBeUndefined();
    expect(guessTarget('parentId', NAMES)).toBeUndefined();
    expect(guessTarget('paid', ['pas'])).toBeUndefined();
  });

  it('is nothing when two collections fit, rather than a coin toss', () => {
    expect(guessTarget('userId', ['user', 'users'])).toBeUndefined();
  });

  it('fills the dialog in until a person picks another', async () => {
    const { c } = setup([
      { name: 'suppliers', fields: ['_id'] },
      { name: 'orders', fields: ['_id'] }
    ]);
    await flush();
    expect(c.api.targetCollection.value).toBe('suppliers');
    c.api.setTargetCollection('coupons');
    expect(c.api.targetCollection.value).toBe('coupons');
    c.dispose();
  });
});

describe('the notice after a save', () => {
  it('warns when no sampled value matched', () => {
    expect(
      addedNotice(
        relationship({ values: { tested: 12, matched: 0, valueType: 'ObjectId' } } as never)
      )
    ).toMatchObject({ kind: 'warning', message: 'Relationship added, but no value matched' });
  });

  /** The field an aggregation made up: `$project: { cust: '$customerId' }` names no stored field. */
  it('warns when no document has the field', () => {
    const notice = addedNotice(
      relationship({ valuesUnknown: 'not-checked', presence: { documents: 0, sampled: 0 } })
    );
    expect(notice).toMatchObject({
      kind: 'warning',
      message: 'Relationship added, but no document has this field'
    });
    expect(notice.detail).toContain('orders has supplierId');
  });

  it('warns when the values were not checked', () => {
    expect(addedNotice(relationship(null)).kind).toBe('warning');
    expect(
      addedNotice(
        relationship({ valuesUnknown: 'not-checked', presence: { documents: 40, sampled: 40 } })
      ).detail
    ).toContain('not a type a reference holds');
  });
});

describe('the dialog on a PostgreSQL map', () => {
  function catalogSetup() {
    const addRelationship = vi.fn(async () =>
      relationship({ values: { tested: 3, matched: 3, valueType: 'integer' } } as never)
    );
    const c = createTestController(addRelationshipModalController, {
      deps: {
        trpc: {
          providerProfiles: fakeProfileRoutes(() => [CONNECTION]),
          providerCatalog: fakeCatalogRoutes(() => [CONNECTION]),
          databaseMap: { addRelationship: { mutate: addRelationship } }
        },
        toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
        modals: { close: vi.fn() }
      } as never,
      props: {
        connectionId: 'conn-1',
        dbName: 'shop',
        collections: [
          { name: 'sales.orders', fields: ['id', 'customer_id'] },
          { name: 'sales.customers', fields: ['code', 'id', 'name'] },
          { name: '"Reporting".regions', fields: ['region_code', 'label'] }
        ],
        source: { collection: 'sales.orders', path: 'customer_id' },
        catalog: true,
        modalId: 'm1'
      }
    });
    return { c, addRelationship };
  }

  it('lists the map tables only, guesses by the table name, and starts at the id column', async () => {
    const { c, addRelationship } = catalogSetup();
    await flush();
    expect(c.api.collectionNames.value).toEqual([
      '"Reporting".regions',
      'sales.customers',
      'sales.orders'
    ]);
    expect(c.api.words).toMatchObject({ collection: 'Table', field: 'Column' });
    expect(c.api.targetCollection.value).toBe('sales.customers');
    expect(c.api.targetFields.value).toEqual(['code', 'id', 'name']);
    expect(c.api.targetPath.value).toBe('id');
    // A table with no `id` column starts at its first column.
    c.api.setTargetCollection('"Reporting".regions');
    await flush();
    expect(c.api.targetPath.value).toBe('region_code');
    c.api.setTargetCollection('sales.customers');
    await flush();
    c.api.targetPath.set('code');
    await c.api.submit();
    expect(addRelationship).toHaveBeenCalledWith(
      expect.objectContaining({
        source: { collection: 'sales.orders', path: 'customer_id' },
        target: { collection: 'sales.customers', path: 'code' }
      })
    );
    c.dispose();
  });
});
