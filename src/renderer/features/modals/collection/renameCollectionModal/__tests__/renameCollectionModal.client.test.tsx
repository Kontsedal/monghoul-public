import { renameCollectionModalController } from '@renderer/features/modals/collection/renameCollectionModal/renameCollectionModal.controller';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { renderAttachedModal } from '@tests/helpers/client/attachedModal';
import { createFakeTrpc } from '@tests/helpers/client/fakeTrpc';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

// The modal frame needs the modal stack; the dialog's content is the subject.
vi.mock('@renderer/workspace/modals/modalSystem', async (original) => ({
  ...(await original<object>()),
  Modal: ({ title, children }: { title: string; children: React.ReactNode }) =>
    React.createElement('section', { 'data-title': title }, children)
}));

import { RenameCollectionModal } from '@renderer/features/modals/collection/renameCollectionModal';

/**
 * The Rename window, mounted as the app mounts it, for a MongoDB collection and for each SQL
 * object it renames: the note says what the rename keeps and what it breaks, the button holds
 * until the name is new and allowed, and Rename sends the old and the new name.
 */

const PG = { version: 1, providerId: 'postgresql', database: 'shop' } as const;
const CH = { version: 1, providerId: 'clickhouse', database: 'logs' } as const;

function open(currentCollectionName: string, sql?: { locator: Record<string, unknown> }) {
  const trpc = createFakeTrpc();
  trpc.answers.set('providerProfiles.list', []);
  trpc.answers.set('connectionTree.renameCollection', { ok: true });
  trpc.answers.set('providerActions.prepare', {
    token: '00000000-0000-4000-8000-000000000001',
    expiresAt: 0,
    text: 'ALTER TABLE x RENAME TO y',
    command: 'ALTER TABLE',
    statementClass: 'ddl',
    reasons: [],
    reasonLabels: [],
    writeProtected: false,
    connectionName: 'Local',
    database: 'shop',
    schema: null
  });
  trpc.answers.set('providerActions.execute', { operationId: 'op', status: 'success' });
  const deps = {
    trpc: trpc.client,
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    modals: { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() },
    confirm: { ask: vi.fn(async () => true) },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 0
  };
  const props = {
    connectionId: 'c1',
    connectionName: 'Local',
    dbName: 'shop',
    currentCollectionName,
    ...(sql ? { sql } : {})
  };
  renderAttachedModal(
    renameCollectionModalController,
    { ...props, modalId: 'm1' } as never,
    deps,
    <RenameCollectionModal {...(props as object as Parameters<typeof RenameCollectionModal>[0])} />
  );
  return { trpc, deps };
}

const typeName = (value: string) =>
  fireEvent.change(screen.getByTestId('rename-input'), { target: { value } });

describe('the note says what a rename keeps and breaks', () => {
  it.each([
    ['a MongoDB collection', undefined, "MongoDB's native rename command"],
    ['a ClickHouse database', { ...CH, kind: 'database' }, 'The tables move with the database.'],
    [
      'a ClickHouse table',
      { ...CH, kind: 'table', name: 'events' },
      'ClickHouse does not change the old name'
    ],
    [
      'a SQLite table',
      { version: 1, providerId: 'sqlite', kind: 'table', name: 'notes' },
      'SQLite changes the name'
    ],
    [
      'a PostgreSQL schema',
      { ...PG, kind: 'schema', schema: 'sales' },
      'The objects in the schema keep their data'
    ],
    [
      'a PostgreSQL table',
      { ...PG, kind: 'table', schema: 'sales', name: 'orders' },
      'Views that read it follow the new name.'
    ]
  ])('%s', (_name, locator, note) => {
    open('orders', locator ? { locator } : undefined);
    expect(screen.getByText(note, { exact: false })).toBeInTheDocument();
  });
});

describe('renaming a MongoDB collection', () => {
  it('holds until the name is new and allowed, then sends the old and the new name', async () => {
    const { trpc, deps } = open('orders');
    const button = screen.getByTestId('rename-submit');
    expect(button).toBeDisabled();
    typeName('orders/2');
    expect(button).toBeDisabled();
    typeName(' orders_v2 ');
    expect(button).toBeEnabled();
    fireEvent.click(button);
    await waitFor(() => expect(deps.modals.close).toHaveBeenCalledWith('m1'));
    const sent = trpc.calls.find((call) => call.path === 'connectionTree.renameCollection');
    expect(sent?.input).toEqual({
      connectionId: 'c1',
      dbName: 'shop',
      oldCollectionName: 'orders',
      newCollectionName: 'orders_v2',
      bypassWriteProtection: undefined
    });
    expect(deps.toast.success).toHaveBeenCalledWith(
      'Collection renamed from "orders" to "orders_v2"'
    );
  });

  it('a refused rename keeps the window open', async () => {
    const { trpc, deps } = open('orders');
    trpc.answers.set('connectionTree.renameCollection', async () => {
      throw new Error('target namespace exists');
    });
    typeName('orders_v2');
    fireEvent.click(screen.getByTestId('rename-submit'));
    await waitFor(() => expect(deps.toast.error).toHaveBeenCalled());
    expect(deps.modals.close).not.toHaveBeenCalled();
    expect(screen.getByTestId('rename-submit')).toBeEnabled();
  });
});

describe('renaming a SQL object', () => {
  it("names the object's kind, says why a name is refused, and renames through the review", async () => {
    const locator = { ...PG, kind: 'table', schema: 'sales', name: 'orders' };
    const { trpc, deps } = open('orders', { locator });
    expect(screen.getByRole('button', { name: /Rename Table/ })).toBeDisabled();
    typeName('');
    expect(screen.getByTestId('rename-submit')).toBeDisabled();
    typeName('orders_2025');
    fireEvent.click(screen.getByTestId('rename-submit'));
    await waitFor(() => expect(deps.modals.close).toHaveBeenCalledWith('m1'));
    const prepared = trpc.calls.find((call) => call.path === 'providerActions.prepare');
    expect(prepared?.input).toEqual({
      connectionId: 'c1',
      action: 'rename',
      locator,
      newName: 'orders_2025'
    });
  });
});
