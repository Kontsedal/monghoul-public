import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  createReferenceLinks,
  findReferencesTitle,
  mayHoldReference,
  referencePath
} from '@renderer/results/resultViewer.references';
import type { RelationshipHint } from '@shared/databaseMap/databaseMap';
import { describe, expect, it, vi } from 'vitest';

const hint = (
  from: string,
  to: string,
  shown: RelationshipHint['shown'],
  sole = false
): RelationshipHint => {
  const [sc = '', ...sp] = from.split('.');
  const [tc = '', ...tp] = to.split('.');
  return {
    id: `rel-${from}`,
    source: { collection: sc, path: sp.join('.') },
    target: { collection: tc, path: tp.join('.') },
    shown,
    ...(sole ? { sole: true as const } : {}),
    summary: 'x',
    many: false,
    as: tc
  };
};

const HINTS = [
  hint('orders.customerId', 'customers._id', 'verified'),
  // Likely with a second candidate: no link, only Confirm in the menu.
  hint('orders.couponCode', 'coupons.code', 'likely'),
  // Likely and the field's one candidate: an unconfirmed link (2026-12-07).
  hint('orders.shipperId', 'shippers._id', 'likely', true),
  hint('payments.orderId', 'orders._id', 'verified'),
  hint('customers.referredBy', 'customers._id', 'verified'),
  hint('customers.regionId', 'regions._id', 'likely', true)
];

const ID = { $oid: '66a1c40de4b0a9f3d1c40b12' };
const ID2 = { $oid: '66a1c40de4b0a9f3d1c40b44' };
const ID3 = { $oid: '66a1c40de4b0a9f3d1c40b77' };
const ANCHOR = { left: 10, top: 20, bottom: 40 };
const BESIDE = { left: 30, top: 60, bottom: 76, beside: { left: 10, right: 390, top: 44 } };

function setup(document: Record<string, unknown> | null = { _id: ID, name: 'Lena' }) {
  const addQueryTab = vi.fn();
  const follow = vi.fn(async () => ({ document, ms: 2 }));
  const testController = defineController((ctx) =>
    createReferenceLinks(ctx, {
      connectionId: signal<string | undefined>('conn-1'),
      dbName: signal<string | undefined>('shop'),
      collectionName: signal<string | undefined>('orders'),
      tabId: () => 'tab-1',
      addQueryTab
    })
  );
  const c = createTestController(testController, {
    deps: {
      trpc: {
        databaseMap: {
          getHints: { query: async () => ({ relationships: HINTS }) },
          followReference: { query: follow }
        }
      }
    } as never,
    props: undefined
  });
  return { c, addQueryTab, follow };
}

const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

describe('reference links in a result', () => {
  it('links the verified references of the result collection and a sole likely one, and not another likely one', async () => {
    const { c } = setup();
    await flush();
    expect([...c.api.references.value.keys()]).toEqual(['customerId', 'shipperId']);
    expect(c.api.references.value.get('shipperId')).toMatchObject({ shown: 'likely', sole: true });
    c.dispose();
  });

  it('peeks at the referenced document', async () => {
    const { c, follow } = setup();
    await flush();
    c.api.followReference('customerId', ID, ANCHOR, false);
    expect(c.api.peek.value?.status).toBe('loading');
    await flush();
    expect(follow).toHaveBeenCalledWith({
      connectionId: 'conn-1',
      dbName: 'shop',
      collection: 'customers',
      path: '_id',
      value: ID
    });
    expect(c.api.peek.value).toMatchObject({ status: 'found', document: { name: 'Lena' }, ms: 2 });
    c.dispose();
  });

  it('says so when nothing matches', async () => {
    const { c } = setup(null);
    await flush();
    c.api.followReference('customerId', ID, ANCHOR, false);
    await flush();
    expect(c.api.peek.value?.status).toBe('missing');
    c.dispose();
  });

  it('opens the target with a modifier, and the source filtered by the value from the peek', async () => {
    const { c, addQueryTab } = setup();
    await flush();
    c.api.followReference('customerId', ID, ANCHOR, true);
    expect(addQueryTab).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: 'customers', insertAfterTabId: 'tab-1' })
    );
    expect(addQueryTab.mock.lastCall?.[0].code).toContain("db.collection('customers')");
    expect(addQueryTab.mock.lastCall?.[0].code).toContain('"_id"');

    c.api.followReference('customerId', ID, ANCHOR, false);
    await flush();
    c.api.filterPeekedSource();
    expect(addQueryTab.mock.lastCall?.[0].code).toContain("db.collection('orders')");
    expect(addQueryTab.mock.lastCall?.[0].code).toContain('"customerId"');
    expect(c.api.peek.value).toBeNull();
    c.dispose();
  });

  it('puts the collections in the tooltip, never on the button', () => {
    expect(findReferencesTitle(HINTS[0]!)).toBe(
      'Open the orders whose customerId is this value, in a new tab'
    );
  });

  it("turns a tree row's path into the map's", () => {
    expect(referencePath('doc[3].customerId')).toBe('customerId');
    expect(referencePath('doc[0].items[2].productId')).toBe('items.productId');
    expect(referencePath('doc[0].tags[1]')).toBe('tags');
    // A findOne's own fields hang off the empty root.
    expect(referencePath('.customerId')).toBe('customerId');
    // The table's expanded object writes an index as a path step of its own.
    expect(referencePath('items.[2].productId')).toBe('items.productId');
  });

  it('does not bring a peek back after the user opened a tab from it', async () => {
    const { c, follow } = setup();
    await flush();
    let answer: (value: { document: Record<string, unknown>; ms: number }) => void = () => {};
    follow.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        })
    );
    // The read is in flight when the user opens the target from the peek.
    c.api.followReference('customerId', ID, ANCHOR, false);
    expect(c.api.peek.value?.status).toBe('loading');
    c.api.openPeeked();
    answer({ document: { _id: ID }, ms: 1 });
    await flush();
    expect(c.api.peek.value).toBeNull();
    c.dispose();
  });

  it('reads the document again on Retry', async () => {
    const { c, follow } = setup();
    await flush();
    c.api.followReference('customerId', ID, ANCHOR, false);
    await flush();
    c.api.retryPeek();
    await flush();
    expect(follow).toHaveBeenCalledTimes(2);
    c.dispose();
  });
});

describe('a peek inside a peek', () => {
  async function twoDeep() {
    const t = setup();
    await flush();
    t.c.api.followReference('customerId', ID, ANCHOR, false);
    await flush();
    t.c.api.followInPeek(0, 'referredBy', ID2, BESIDE, false);
    await flush();
    return t;
  }

  it("opens the next peek from a peeked document's own reference, and keeps the first", async () => {
    const { c, follow } = await twoDeep();
    expect(c.api.peeks.value.map((p) => p.status)).toEqual(['found', 'found']);
    expect(c.api.peeks.value[1]).toMatchObject({
      hint: { source: { collection: 'customers', path: 'referredBy' } },
      value: ID2,
      anchor: BESIDE
    });
    expect(follow).toHaveBeenLastCalledWith(
      expect.objectContaining({ collection: 'customers', path: '_id', value: ID2 })
    );
    expect(c.api.peek.value).toBe(c.api.peeks.value[1]);
    c.dispose();
  });

  it('replaces every peek above the one whose link was used', async () => {
    const { c } = await twoDeep();
    c.api.followInPeek(1, 'referredBy', ID3, BESIDE, false);
    await flush();
    expect(c.api.peeks.value).toHaveLength(3);
    c.api.followInPeek(0, 'referredBy', ID3, BESIDE, false);
    await flush();
    expect(c.api.peeks.value.map((p) => p.value)).toEqual([ID, ID3]);
    c.dispose();
  });

  it('closes the top peek on Escape, and a level and everything above it on Close', async () => {
    const { c } = await twoDeep();
    c.api.followInPeek(1, 'referredBy', ID3, BESIDE, false);
    await flush();
    c.api.closeTopPeek();
    expect(c.api.peeks.value.map((p) => p.value)).toEqual([ID, ID2]);
    c.api.followInPeek(1, 'referredBy', ID3, BESIDE, false);
    await flush();
    c.api.closePeek(1);
    expect(c.api.peeks.value.map((p) => p.value)).toEqual([ID]);
    c.api.closePeek();
    expect(c.api.peeks.value).toEqual([]);
    c.dispose();
  });

  it('opens nothing for a field the peeked collection does not reference', async () => {
    const { c, follow } = await twoDeep();
    c.api.followInPeek(1, 'name', 'Lena', BESIDE, false);
    await flush();
    expect(c.api.peeks.value).toHaveLength(2);
    expect(follow).toHaveBeenCalledTimes(2);
    c.dispose();
  });

  it('opens a tab with a modifier and leaves the peeks as they are', async () => {
    const { c, addQueryTab } = await twoDeep();
    c.api.followInPeek(1, 'referredBy', ID3, BESIDE, true);
    expect(addQueryTab.mock.lastCall?.[0].code).toContain("db.collection('customers')");
    expect(c.api.peeks.value).toHaveLength(2);
    c.dispose();
  });

  it('acts on the peek whose button was used, and closes them all when it opens a tab', async () => {
    const { c, addQueryTab } = await twoDeep();
    c.api.filterPeekedSource(0);
    expect(addQueryTab.mock.lastCall?.[0].code).toContain("db.collection('orders')");
    expect(c.api.peeks.value).toEqual([]);
    c.dispose();
  });

  it('does not land a late answer in a peek that was replaced or closed', async () => {
    const { c, follow } = await twoDeep();
    let late: (value: { document: Record<string, unknown>; ms: number }) => void = () => {};
    follow.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          late = resolve;
        })
    );
    c.api.followInPeek(1, 'referredBy', ID3, BESIDE, false);
    expect(c.api.peeks.value[2]?.status).toBe('loading');
    c.api.closeTopPeek();
    late({ document: { _id: ID3 }, ms: 1 });
    await flush();
    expect(c.api.peeks.value.map((p) => p.value)).toEqual([ID, ID2]);
    c.dispose();
  });
});

describe('a value that may hold a reference', () => {
  it('is an ObjectId or a UUID under any name, and never `_id`', () => {
    expect(mayHoldReference('owner', ID)).toBe(true);
    expect(
      mayHoldReference('items.uploadedBy', { $binary: { base64: 'AA==', subType: '04' } })
    ).toBe(true);
    expect(mayHoldReference('_id', ID)).toBe(false);
    expect(mayHoldReference('items._id', ID)).toBe(false);
  });

  it('is a string or a whole number only under a name the scan reads as a reference', () => {
    expect(mayHoldReference('customer_id', 'c-1042')).toBe(true);
    expect(mayHoldReference('externalId', 1042)).toBe(true);
    expect(mayHoldReference('items.productIds', 'p-7')).toBe(true);
    expect(mayHoldReference('parentRef', { $numberLong: '9007199254740993' })).toBe(true);
    // A status, a currency, and two names that only end in the letters.
    expect(mayHoldReference('status', 'shipped')).toBe(false);
    expect(mayHoldReference('currency', 'EUR')).toBe(false);
    expect(mayHoldReference('paid', 1)).toBe(false);
    expect(mayHoldReference('valid', 'yes')).toBe(false);
    // Not an id at all, whatever the name.
    expect(mayHoldReference('orderId', 12.5)).toBe(false);
    expect(mayHoldReference('orderId', '')).toBe(false);
    expect(mayHoldReference('orderId', { $date: '2026-08-28T14:22:09.412Z' })).toBe(false);
  });
});

describe('fixing a missing link from a result', () => {
  function fixSetup(
    map:
      | { collections: { name: string; fields: { path: string }[] }[] }
      | Error
      | Promise<{ collections: { name: string; fields: { path: string }[] }[] }>
  ) {
    const setVerdict = vi.fn(async () => ({}));
    const openRegistry = vi.fn();
    const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
    const testController = defineController((ctx) =>
      createReferenceLinks(ctx, {
        connectionId: signal<string | undefined>('conn-1'),
        dbName: signal<string | undefined>('shop'),
        collectionName: signal<string | undefined>('orders'),
        tabId: () => 'tab-1',
        addQueryTab: vi.fn()
      })
    );
    const c = createTestController(testController, {
      deps: {
        trpc: {
          databaseMap: {
            getHints: { query: async () => ({ relationships: HINTS }) },
            followReference: { query: vi.fn() },
            setVerdict: { mutate: setVerdict },
            get: {
              query: async () => {
                if (map instanceof Error) throw map;
                return await map;
              }
            }
          }
        },
        modals: { openRegistry },
        toast
      } as never,
      props: undefined
    });
    return { c, setVerdict, openRegistry, toast };
  }

  it('offers the likely reference of the result collection for confirming, and no linked one', async () => {
    const { c } = fixSetup({ collections: [] });
    await flush();
    // The sole one links and is still offered for confirming.
    expect([...c.api.likely.value.keys()]).toEqual(['couponCode', 'shipperId']);
    expect(c.api.canAddRelationship.value).toBe(true);
    c.dispose();
  });

  it('confirms it by its id, as the map inspector does', async () => {
    const { c, setVerdict, toast } = fixSetup({ collections: [] });
    await flush();
    await c.api.confirmReference('couponCode');
    expect(setVerdict).toHaveBeenCalledWith({
      connectionId: 'conn-1',
      dbName: 'shop',
      relationshipId: 'rel-orders.couponCode',
      verdict: 'confirmed'
    });
    expect(toast.success).toHaveBeenCalledWith('couponCode now links to coupons');
    c.dispose();
  });

  it('opens Add Relationship with the field filled in and the map collections listed', async () => {
    const { c, openRegistry } = fixSetup({
      collections: [{ name: 'suppliers', fields: [{ path: '_id' }, { path: 'name' }] }]
    });
    await flush();
    await c.api.addRelationship('supplierId');
    expect(openRegistry).toHaveBeenCalledWith('add-relationship', {
      connectionId: 'conn-1',
      dbName: 'shop',
      collections: [{ name: 'suppliers', fields: ['_id', 'name'] }],
      source: { collection: 'orders', path: 'supplierId' }
    });
    c.dispose();
  });

  it('a tab closed while the map is read opens no dialog', async () => {
    let land: (map: { collections: [] }) => void = () => {};
    const { c, openRegistry } = fixSetup(new Promise((resolve) => (land = resolve)));
    await flush();
    const adding = c.api.addRelationship('supplierId');
    c.dispose();
    land({ collections: [] });
    await adding;
    expect(openRegistry).not.toHaveBeenCalled();
  });

  it('still opens the dialog when the map cannot be read', async () => {
    const { c, openRegistry } = fixSetup(new Error('offline'));
    await flush();
    await c.api.addRelationship('supplierId');
    expect(openRegistry).toHaveBeenCalledWith(
      'add-relationship',
      expect.objectContaining({ collections: [] })
    );
    c.dispose();
  });
});

describe('a sole likely reference, an unconfirmed link', () => {
  function soleSetup(hints: RelationshipHint[] = HINTS) {
    const setVerdict = vi.fn(async () => ({}));
    const follow = vi.fn(async () => ({ document: { _id: ID }, ms: 2 }));
    const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
    const testController = defineController((ctx) =>
      createReferenceLinks(ctx, {
        connectionId: signal<string | undefined>('conn-1'),
        dbName: signal<string | undefined>('shop'),
        collectionName: signal<string | undefined>('orders'),
        tabId: () => 'tab-1',
        addQueryTab: vi.fn()
      })
    );
    const c = createTestController(testController, {
      deps: {
        trpc: {
          databaseMap: {
            getHints: { query: async () => ({ relationships: hints }) },
            followReference: { query: follow },
            setVerdict: { mutate: setVerdict }
          }
        },
        toast
      } as never,
      props: undefined
    });
    return { c, setVerdict, follow, toast };
  }

  it('a Verified or Confirmed reference of the same path wins over a sole likely one', async () => {
    const { c } = soleSetup([
      hint('orders.customerId', 'clients._id', 'likely', true),
      hint('orders.customerId', 'customers._id', 'confirmed')
    ]);
    await flush();
    expect(c.api.references.value.get('customerId')?.target.collection).toBe('customers');
    expect(c.api.likely.value.size).toBe(0);
    c.dispose();
  });

  it('peeks at the document a sole likely link names, as at any link', async () => {
    const { c, follow } = soleSetup();
    await flush();
    c.api.followReference('shipperId', ID, ANCHOR, false);
    await flush();
    expect(follow).toHaveBeenCalledWith(
      expect.objectContaining({ collection: 'shippers', path: '_id', value: ID })
    );
    expect(c.api.peek.value?.status).toBe('found');
    c.dispose();
  });

  it('confirms it from the menu by its id', async () => {
    const { c, setVerdict } = soleSetup();
    await flush();
    await c.api.confirmReference('shipperId');
    expect(setVerdict).toHaveBeenCalledWith({
      connectionId: 'conn-1',
      dbName: 'shop',
      relationshipId: 'rel-orders.shipperId',
      verdict: 'confirmed'
    });
    c.dispose();
  });

  it('confirms it from its peek: the peek stays open and is a confirmed one', async () => {
    const { c, setVerdict } = soleSetup();
    await flush();
    c.api.followReference('shipperId', ID, ANCHOR, false);
    await flush();
    await c.api.confirmPeeked(0);
    expect(setVerdict).toHaveBeenCalledWith(expect.objectContaining({ verdict: 'confirmed' }));
    expect(c.api.peeks.value).toHaveLength(1);
    expect(c.api.peek.value?.hint.shown).toBe('confirmed');
    expect(c.api.peek.value?.hint.sole).toBeUndefined();
    c.dispose();
  });

  it('Not a Reference dismisses it, closes its peek, and its Undo clears the verdict', async () => {
    const { c, setVerdict, toast } = soleSetup();
    await flush();
    c.api.followReference('shipperId', ID, ANCHOR, false);
    await flush();
    await c.api.dismissReference('shipperId');
    expect(setVerdict).toHaveBeenLastCalledWith({
      connectionId: 'conn-1',
      dbName: 'shop',
      relationshipId: 'rel-orders.shipperId',
      verdict: 'dismissed'
    });
    expect(c.api.peeks.value).toEqual([]);
    const [message, options] = toast.success.mock.lastCall as unknown as [
      string,
      { action: { label: string; onClick: () => Promise<void> } }
    ];
    expect(message).toBe(
      'shipperId no longer links to shippers. The Database Map lists it under Dismissed.'
    );
    expect(options.action.label).toBe('Undo');
    await options.action.onClick();
    expect(setVerdict).toHaveBeenLastCalledWith(
      expect.objectContaining({ relationshipId: 'rel-orders.shipperId', verdict: null })
    );
    c.dispose();
  });

  it('a dismiss that fails keeps the peek and says so', async () => {
    const { c, setVerdict, toast } = soleSetup();
    await flush();
    c.api.followReference('shipperId', ID, ANCHOR, false);
    await flush();
    setVerdict.mockRejectedValueOnce(new Error('offline'));
    await c.api.dismissReference('shipperId');
    expect(c.api.peeks.value).toHaveLength(1);
    expect(toast.error).toHaveBeenCalledWith('The reference was not dismissed', {
      detail: 'offline'
    });
    c.dispose();
  });

  it('a deeper peek links a sole likely reference, and its Not a reference closes only that peek', async () => {
    const { c, setVerdict } = soleSetup();
    await flush();
    c.api.followReference('customerId', ID, ANCHOR, false);
    await flush();
    c.api.followInPeek(0, 'regionId', ID2, BESIDE, false);
    await flush();
    expect(c.api.peeks.value.map((p) => p.hint.target.collection)).toEqual([
      'customers',
      'regions'
    ]);
    await c.api.dismissPeeked(1);
    expect(setVerdict).toHaveBeenCalledWith(
      expect.objectContaining({ relationshipId: 'rel-customers.regionId', verdict: 'dismissed' })
    );
    expect(c.api.peeks.value.map((p) => p.hint.target.collection)).toEqual(['customers']);
    c.dispose();
  });
});
