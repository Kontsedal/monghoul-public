import { createTestController } from '@kontsedal/olas-core/testing';
import { AddRelationshipModal } from '@renderer/features/modals/database/addRelationshipModal';
import { addRelationshipModalController } from '@renderer/features/modals/database/addRelationshipModal/addRelationshipModal.controller';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { fakeCatalogRoutes } from '@tests/helpers/client/fakeCatalog';
import { fakeProfileRoutes } from '@tests/helpers/client/fakeProfiles';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

/**
 * The Add Relationship dialog as a user sees it: MongoDB's collections and fields, and on a
 * PostgreSQL map the same dialog with tables and columns.
 */

const holder: { api: unknown } = { api: null };
vi.mock('@renderer/workspace/modals/useModalApi', () => ({ useModalApi: () => holder.api }));
vi.mock('@renderer/workspace/modals/modalSystem', () => ({
  Modal: ({ children, title }: { children: ReactNode; title: string }) => (
    <div role="dialog" aria-label={title}>
      {children}
    </div>
  )
}));

const CONNECTION = { id: 'conn-1', name: 'Production', databases: [] };

function mount(catalog: boolean) {
  const addRelationship = vi.fn(async () => ({
    id: 'r',
    source: { collection: 'a', path: 'b' },
    target: { collection: 'c', path: 'd' },
    tier: 'likely',
    score: 0,
    evidence: null,
    verdict: 'confirmed',
    origin: 'user',
    updatedAt: 'x'
  }));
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
    props: catalog
      ? {
          connectionId: 'conn-1',
          dbName: 'shop',
          collections: [
            { name: 'sales.orders', fields: ['id', 'customer_id'] },
            { name: 'sales.customers', fields: ['id', 'name'] }
          ],
          source: { collection: 'sales.orders', path: 'customer_id' },
          catalog: true,
          modalId: 'm1'
        }
      : {
          connectionId: 'conn-1',
          dbName: 'shop',
          collections: [
            { name: 'orders', fields: ['_id', 'customerId'] },
            { name: 'customers', fields: ['_id', 'name'] }
          ],
          source: { collection: 'orders', path: 'customerId' },
          modalId: 'm1'
        }
  });
  holder.api = c.api;
  render(<AddRelationshipModal connectionId="conn-1" dbName="shop" collections={[]} />);
  return { c, addRelationship };
}

const settle = async () => {
  await act(async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  });
};

describe('the Add Relationship dialog', () => {
  it("MongoDB's words, the guessed target, and a save", async () => {
    const { c, addRelationship } = mount(false);
    await settle();
    expect(screen.getByText('The field that holds the reference')).toBeInTheDocument();
    expect(screen.getAllByText('Collection')).toHaveLength(2);
    expect(
      screen.getByText('Usually _id. Another field needs an index to be checked.')
    ).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByTestId('add-relationship-submit'));
    });
    await settle();
    expect(addRelationship).toHaveBeenCalledWith(
      expect.objectContaining({
        source: { collection: 'orders', path: 'customerId' },
        target: { collection: 'customers', path: '_id' }
      })
    );
    c.dispose();
  });

  it("a PostgreSQL map's words: tables and columns, from the primary key", async () => {
    const { c, addRelationship } = mount(true);
    await settle();
    expect(screen.getByText('The column that holds the reference')).toBeInTheDocument();
    expect(screen.getAllByText('Table')).toHaveLength(2);
    expect(screen.getAllByText('Column')).toHaveLength(2);
    expect(screen.getByText("Usually the target table's primary key.")).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByTestId('add-relationship-submit'));
    });
    await settle();
    expect(addRelationship).toHaveBeenCalledWith(
      expect.objectContaining({
        source: { collection: 'sales.orders', path: 'customer_id' },
        target: { collection: 'sales.customers', path: 'id' }
      })
    );
    c.dispose();
  });
});
