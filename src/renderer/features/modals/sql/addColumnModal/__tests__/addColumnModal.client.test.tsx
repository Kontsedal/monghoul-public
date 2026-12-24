import { addColumnModalController } from '@renderer/features/modals/sql/addColumnModal/addColumnModal.controller';
import type { TableTarget } from '@shared/providers/sql/tableDesign/tableDesign.types';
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

import { AddColumnModal } from '@renderer/features/modals/sql/addColumnModal';

/**
 * Add Column, mounted as the app mounts it: one column row with its well open, the position on
 * ClickHouse, the notes about a table that has rows, and the statement. Add sends exactly the
 * column typed; a refusal keeps the dialog open.
 */

const REVIEW = { token: 't1', text: '', reasons: [], writeProtected: false };

function open(target: TableTarget, options: { readOnly?: boolean } = {}) {
  const trpc = createFakeTrpc();
  trpc.answers.set('providerProfiles.get', {
    config: { accessMode: options.readOnly ? 'read-only' : 'read-write' }
  });
  trpc.answers.set('providerActions.prepareDesign', REVIEW);
  trpc.answers.set('providerActions.executeDesign', { status: 'success', operationId: 'op' });
  trpc.answers.set('providerTabs.create', { id: 'draft-1' });
  // The table's columns, which the position lists.
  trpc.answers.set('providerCatalog.describe', {
    engine: 'MergeTree',
    engineFull: 'MergeTree',
    comment: '',
    keys: { sorting: 'id', partition: '', primary: 'id' },
    columns: ['id', 'at'].map((name) => ({
      name,
      type: 'UInt64',
      defaultKind: '',
      defaultExpression: '',
      keys: [],
      codec: '',
      comment: ''
    }))
  });
  trpc.answers.set('providerCatalog.sqliteDescribe', {
    sql: 'CREATE TABLE notes (id INTEGER) STRICT',
    columns: [],
    tableFacts: { strict: true, withoutRowid: false }
  });
  const deps = {
    trpc: trpc.client,
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    modals: { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() },
    confirm: { ask: vi.fn(async (_options: unknown) => true) },
    clipboard: { writeText: vi.fn(async () => undefined) },
    editorBuffer: { requestFocus: vi.fn() },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 0
  };
  const props = { connectionId: 'c1', connectionName: 'Local', configRevision: 3, target };
  const { api } = renderAttachedModal(
    addColumnModalController,
    { ...props, modalId: 'm1' },
    deps,
    <AddColumnModal {...props} />
  );
  const preview = () => screen.getByTestId('design-preview-text').textContent ?? '';
  const sentDesigns = () =>
    trpc.calls
      .filter((call) => call.path === 'providerActions.prepareDesign')
      .map((call) => (call.input as { design: Record<string, unknown> }).design);
  return { trpc, deps, api, preview, sentDesigns };
}

const name = (value: string) =>
  fireEvent.change(screen.getByTestId('column-name-0'), { target: { value } });
const type = (value: string) =>
  fireEvent.change(screen.getByTestId('column-type-0'), { target: { value } });

describe('Add Column', () => {
  it('adds exactly the column typed, says so and closes', async () => {
    const target = { providerId: 'sqlite', table: 'notes' } as const;
    const { deps, preview, sentDesigns } = open(target);
    name('tag');
    type('TEXT');
    await waitFor(() =>
      expect(preview()).toMatch(/ALTER TABLE main\."notes"\s+ADD COLUMN "tag" TEXT/)
    );
    fireEvent.click(screen.getByTestId('add-column-submit'));
    await waitFor(() => expect(deps.modals.close).toHaveBeenCalledWith('m1'));
    // The table is STRICT, so the design says so and the builder checks the type against it.
    expect(sentDesigns()).toEqual([
      {
        action: 'add-column',
        target,
        column: expect.objectContaining({ name: 'tag', type: 'TEXT' }),
        strict: true
      }
    ]);
    expect(deps.toast.success).toHaveBeenCalledWith('Added column tag to notes');
  });

  it("a refusal keeps the dialog open with the server's words", async () => {
    const { trpc, deps, preview } = open({ providerId: 'sqlite', table: 'notes' });
    trpc.answers.set('providerActions.prepareDesign', async () => {
      throw new Error('duplicate column name: tag');
    });
    name('tag');
    type('TEXT');
    await waitFor(() => expect(preview()).toMatch(/"tag"/));
    fireEvent.click(screen.getByTestId('add-column-submit'));
    expect(await screen.findByTestId('design-run-note')).toHaveTextContent(
      'duplicate column name: tag'
    );
    expect(deps.modals.close).not.toHaveBeenCalled();
  });

  it('on PostgreSQL, a NOT NULL column with no default warns that a table with rows refuses it', async () => {
    const { preview } = open({
      providerId: 'postgresql',
      database: 'shop',
      schema: 'sales',
      table: 'orders'
    });
    name('code');
    type('text');
    expect(screen.queryByTestId('add-column-notes')).toBeNull();
    fireEvent.click(screen.getByLabelText('code allows NULL'));
    expect(await screen.findByTestId('add-column-notes')).toHaveTextContent(
      'The statement fails when the table has rows. Add a default, or allow NULL.'
    );
    fireEvent.change(screen.getByLabelText('Default of code'), { target: { value: "'x'" } });
    await waitFor(() => expect(screen.queryByTestId('add-column-notes')).toBeNull());
    expect(preview()).toMatch(/ADD COLUMN "code" text NOT NULL DEFAULT 'x'/);
  });

  it("on ClickHouse, the position lists the table's columns and goes into the statement", async () => {
    const { api, preview } = open({ providerId: 'clickhouse', database: 'logs', table: 'events' });
    await waitFor(() => expect(api.columnNames.peek()).toEqual(['id', 'at']));
    name('note');
    type('String');
    await waitFor(() => expect(preview()).toMatch(/ADD COLUMN `note`/));
    fireEvent.click(screen.getByRole('combobox', { name: 'Position' }));
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual([
      'Last',
      'First',
      'After id',
      'After at'
    ]);
    fireEvent.click(screen.getByRole('option', { name: 'After id' }));
    await waitFor(() => expect(preview()).toMatch(/AFTER `id`/));
    fireEvent.click(screen.getByRole('combobox', { name: 'Position' }));
    fireEvent.click(screen.getByRole('option', { name: 'First' }));
    await waitFor(() => expect(preview()).toMatch(/FIRST/));
  });

  it('a read-only connection offers Open as Draft alone', async () => {
    const { trpc, deps } = open({ providerId: 'sqlite', table: 'notes' }, { readOnly: true });
    await waitFor(() => expect(screen.queryByTestId('add-column-submit')).toBeNull());
    name('tag');
    type('TEXT');
    fireEvent.click(screen.getByRole('button', { name: 'Open as Draft' }));
    await waitFor(() => expect(deps.modals.close).toHaveBeenCalledWith('m1'));
    expect(trpc.calls.some((call) => call.path === 'providerActions.prepareDesign')).toBe(false);
  });

  it('Cancel with a typed column asks first', async () => {
    const { deps } = open({ providerId: 'sqlite', table: 'notes' });
    name('tag');
    deps.confirm.ask.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(deps.confirm.ask).toHaveBeenCalledOnce());
    expect(deps.confirm.ask.mock.calls[0]![0]).toMatchObject({ title: 'Discard this column?' });
    expect(deps.modals.close).not.toHaveBeenCalled();
  });
});
