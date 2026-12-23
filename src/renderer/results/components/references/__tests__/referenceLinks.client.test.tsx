import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  followable,
  ReferenceCellLink,
  ReferenceHeaderMark,
  type ReferenceLinks,
  ReferenceLinksContext,
  type ReferenceMenu,
  referenceMenuSection
} from '@renderer/results/components/references/referenceLinks';
import { ReferenceLinksProvider } from '@renderer/results/components/references/referencePeek';
import { createReferenceLinks } from '@renderer/results/resultViewer.references';
import type { RelationshipHint } from '@shared/databaseMap/databaseMap';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const ID = { $oid: '66a1c40de4b0a9f3d1c40b12' };

function menu() {
  const onShowReference = vi.fn<(path: string, value: unknown) => void>();
  const m: ReferenceMenu = {
    hasReference: (path) => path === 'customerId' || path === 'doc[0].customerId',
    onShowReference
  };
  return { ...m, onShowReference };
}

describe('Show Referenced Document in a result menu', () => {
  it('is offered for a reference value, and hands the menu its path and value', () => {
    const m = menu();
    const section = referenceMenuSection('doc[0].customerId', ID, m);
    expect(section?.items.map((item) => item.label)).toEqual(['Show Referenced Document']);
    const item = section?.items[0];
    if (item && 'onClick' in item) item.onClick?.({} as never);
    expect(m.onShowReference).toHaveBeenCalledWith('doc[0].customerId', ID);
  });

  it('is not offered for another field, a document, an array, or without the map', () => {
    expect(referenceMenuSection('status', 'shipped', menu())).toBeNull();
    expect(referenceMenuSection('customerId', { first: 'Lena', last: 'H' }, menu())).toBeNull();
    expect(referenceMenuSection('customerId', [ID], menu())).toBeNull();
    expect(referenceMenuSection('customerId', ID, null)).toBeNull();
  });

  it('follows only a value one lookup can find', () => {
    expect(followable(ID)).toBe(true);
    expect(followable('SO-2026-118402')).toBe(true);
    expect(followable(null)).toBe(false);
    expect(followable({ a: 1, b: 2 })).toBe(false);
  });
});

/**
 * The two ways to fix a missing link from a result. The section holds ONE item, by what the map
 * knows of the field, so a menu that is already long grows by one row at most.
 */
describe('Confirm Reference and Add Relationship in a result menu', () => {
  function fixMenu(canAdd = true) {
    const onConfirmReference = vi.fn<(path: string) => void>();
    const onAddRelationship = vi.fn<(path: string) => void>();
    const m: ReferenceMenu = {
      hasReference: (path) => path === 'customerId',
      onShowReference: vi.fn(),
      likelyTarget: (path) => (path === 'couponCode' ? 'coupons' : undefined),
      onConfirmReference,
      ...(canAdd ? { onAddRelationship } : {})
    };
    return { m, onConfirmReference, onAddRelationship };
  }
  const labels = (path: string, value: unknown, m: ReferenceMenu) =>
    referenceMenuSection(path, value, m)?.items.map((item) => item.label) ?? null;

  it('offers one item, by what the map knows of the field', () => {
    const { m } = fixMenu();
    expect(labels('customerId', ID, m)).toEqual(['Show Referenced Document']);
    expect(labels('couponCode', 'FREEMAT', m)).toEqual(['Confirm Reference to coupons']);
    expect(labels('doc[0].supplierId', ID, m)).toEqual(['Add Relationship…']);
  });

  it('offers no fix on a value the scan would not read as a reference', () => {
    const { m } = fixMenu();
    expect(labels('status', 'shipped', m)).toBeNull();
    expect(labels('placedAt', { $date: '2026-08-28T14:22:09.412Z' }, m)).toBeNull();
    // A document's own id is what other fields point at.
    expect(labels('doc[0]._id', ID, m)).toBeNull();
  });

  it('hands the fix the path, and offers Add only where the result names its collection', () => {
    const { m, onConfirmReference, onAddRelationship } = fixMenu();
    const click = (path: string, value: unknown) => {
      const item = referenceMenuSection(path, value, m)?.items[0];
      if (item && 'onClick' in item) item.onClick?.({} as never);
    };
    click('couponCode', 'FREEMAT');
    expect(onConfirmReference).toHaveBeenCalledWith('couponCode');
    click('doc[0].supplierId', ID);
    expect(onAddRelationship).toHaveBeenCalledWith('doc[0].supplierId');

    expect(labels('doc[0].supplierId', ID, fixMenu(false).m)).toBeNull();
  });
});

/**
 * A sole Likely reference links before a person confirms it. The link is the one
 * `ReferenceCellLink`, drawn dashed with a tooltip that says it is not confirmed, and its menu
 * and its peek offer Confirm and Not a Reference.
 */
describe('an unconfirmed link', () => {
  function unconfirmedMenu() {
    const onConfirmReference = vi.fn<(path: string) => void>();
    const onDismissReference = vi.fn<(path: string) => void>();
    const m: ReferenceMenu = {
      hasReference: (path) => path === 'customerId' || path === 'shipperId',
      onShowReference: vi.fn(),
      likelyTarget: (path) => (path === 'shipperId' ? 'shippers' : undefined),
      onConfirmReference,
      isUnconfirmed: (path) => path === 'shipperId',
      onDismissReference
    };
    return { m, onConfirmReference, onDismissReference };
  }

  it('its menu offers Show, Confirm and Not a Reference, each with its action id', () => {
    const { m, onConfirmReference, onDismissReference } = unconfirmedMenu();
    const section = referenceMenuSection('shipperId', ID, m);
    expect(
      section?.items.map((item) => [item.label, 'actionId' in item ? item.actionId : null])
    ).toEqual([
      ['Show Referenced Document', 'mongodb.reference.show'],
      ['Confirm Reference to shippers', 'databaseMap.reference.confirm'],
      ['Not a Reference', 'databaseMap.reference.dismiss']
    ]);
    for (const item of section?.items.slice(1) ?? []) {
      if ('onClick' in item) item.onClick?.({} as never);
    }
    expect(onConfirmReference).toHaveBeenCalledWith('shipperId');
    expect(onDismissReference).toHaveBeenCalledWith('shipperId');
    // A confirmed link's menu stays one item.
    expect(referenceMenuSection('customerId', ID, m)?.items).toHaveLength(1);
  });

  it('draws the one link dashed, and says that it is not confirmed', () => {
    const links: ReferenceLinks = {
      targets: new Map([
        ['customerId', 'customers'],
        ['shipperId', 'shippers']
      ]),
      unconfirmed: new Set(['shipperId']),
      follow: vi.fn()
    };
    render(
      <ReferenceLinksContext.Provider value={links}>
        <span data-testid="confirmed">
          <ReferenceHeaderMark column="customerId" />
          <ReferenceCellLink column="customerId" value={ID} />
        </span>
        <span data-testid="unconfirmed">
          <ReferenceHeaderMark column="shipperId" />
          <ReferenceCellLink column="shipperId" value={ID} />
        </span>
      </ReferenceLinksContext.Provider>
    );
    const confirmed = within(screen.getByTestId('confirmed')).getByRole('button');
    const unconfirmed = within(screen.getByTestId('unconfirmed')).getByRole('button');
    expect(confirmed.className).toBe('tv-ref-link');
    expect(unconfirmed.className).toContain('tv-ref-link--unconfirmed');
    expect(unconfirmed.title).toMatch(/^Likely reference to shippers\. Not confirmed\. /);
    expect(unconfirmed).toHaveAccessibleName(
      'Show the referenced shipper. Likely reference to shippers. Not confirmed.'
    );
    expect(within(screen.getByTestId('unconfirmed')).getByText('→ shippers')).toHaveAttribute(
      'title',
      'Likely reference to shippers. Not confirmed.'
    );
    expect(
      within(screen.getByTestId('confirmed')).getByText('→ customers').className
    ).not.toContain('decoration-dashed');
  });

  function hint(from: string, to: string, shown: RelationshipHint['shown'], sole = false) {
    const [sc = '', sp = ''] = from.split('.');
    const [tc = '', tp = ''] = to.split('.');
    return {
      id: `rel-${from}`,
      source: { collection: sc, path: sp },
      target: { collection: tc, path: tp },
      shown,
      ...(sole ? { sole: true as const } : {}),
      summary: 'x',
      many: false,
      as: tc
    } satisfies RelationshipHint;
  }

  async function inResult() {
    const setVerdict = vi.fn(async () => ({}));
    const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
    const c = createTestController(
      defineController((ctx) =>
        createReferenceLinks(ctx, {
          connectionId: signal<string | undefined>('conn-1'),
          dbName: signal<string | undefined>('shop'),
          collectionName: signal<string | undefined>('orders'),
          tabId: () => 'tab-1'
        })
      ),
      {
        deps: {
          trpc: {
            databaseMap: {
              getHints: {
                query: async () => ({
                  relationships: [
                    hint('orders.customerId', 'customers._id', 'verified'),
                    hint('orders.shipperId', 'shippers._id', 'likely', true)
                  ]
                })
              },
              followReference: { query: async () => ({ document: { _id: ID }, ms: 1 }) },
              setVerdict: { mutate: setVerdict }
            }
          },
          toast
        } as never,
        props: undefined
      }
    );
    await act(async () => {
      for (let i = 0; i < 12; i++) await Promise.resolve();
    });
    render(
      <ReferenceLinksProvider links={c.api}>
        <ReferenceCellLink column="customerId" value={ID} />
        <ReferenceCellLink column="shipperId" value={ID} />
      </ReferenceLinksProvider>
    );
    const open = async (name: string) => {
      fireEvent.click(
        screen.getByRole('button', { name: new RegExp(`^Show the referenced ${name}`) })
      );
      await act(async () => {
        for (let i = 0; i < 12; i++) await Promise.resolve();
      });
    };
    return { c, setVerdict, open };
  }

  it("a confirmed link's peek has no unconfirmed line", async () => {
    const { c, open } = await inResult();
    await open('customer');
    expect(screen.getByTestId('reference-peek')).toBeInTheDocument();
    expect(screen.queryByTestId('peek-unconfirmed')).toBeNull();
    c.dispose();
  });

  it("an unconfirmed link's peek says so; Confirm removes the line and keeps the peek", async () => {
    const { c, setVerdict, open } = await inResult();
    await open('shipper');
    const line = screen.getByTestId('peek-unconfirmed');
    expect(line.textContent).toContain('Likely reference. Not confirmed.');
    // No button names a collection.
    for (const button of within(line).getAllByRole('button')) {
      expect(button.textContent).not.toContain('shippers');
    }
    await act(async () => {
      fireEvent.click(within(line).getByRole('button', { name: 'Confirm' }));
      for (let i = 0; i < 12; i++) await Promise.resolve();
    });
    expect(setVerdict).toHaveBeenCalledWith(expect.objectContaining({ verdict: 'confirmed' }));
    expect(screen.queryByTestId('peek-unconfirmed')).toBeNull();
    expect(screen.getByTestId('reference-peek')).toBeInTheDocument();
    c.dispose();
  });

  it("an unconfirmed link's Not a reference closes its peek", async () => {
    const { c, setVerdict, open } = await inResult();
    await open('shipper');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Not a reference' }));
      for (let i = 0; i < 12; i++) await Promise.resolve();
    });
    expect(setVerdict).toHaveBeenCalledWith(expect.objectContaining({ verdict: 'dismissed' }));
    expect(screen.queryByTestId('reference-peek')).toBeNull();
    c.dispose();
  });
});
