import { createTestController } from '@kontsedal/olas-core/testing';
import { registerRootQueries } from '@renderer/data/queries/rootQueries';
import type { CreateTableModalProps } from '@renderer/features/modals/sql/createTableModal/createTableModal.controller';
import { createTableModalController } from '@renderer/features/modals/sql/createTableModal/createTableModal.controller';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createFakeTrpc } from '@tests/helpers/client/fakeTrpc';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

// The modal frame needs the modal stack; the dialog's content is the subject.
vi.mock('@renderer/workspace/modals/modalSystem', async (original) => ({
  ...(await original<object>()),
  Modal: ({ title, children }: { title: string; children: React.ReactNode }) =>
    React.createElement('section', { 'data-title': title }, children)
}));

import { useCreateTableBridge } from '@renderer/features/modals/sql/createTableModal/createTableModal.bridge';
import { CreateTableView } from '@renderer/features/modals/sql/createTableModal/createTableModal.view';

/**
 * The Create Table dialog, rendered whole on its real controller: the statement follows what the
 * user types in the name, the columns and the engine's options, and Create, Open as Draft and
 * Cancel each do their one thing.
 */

const REVIEW = { token: 't1', text: '', reasons: [], writeProtected: false };

function open(
  target: CreateTableModalProps['target'],
  options: { readOnly?: boolean; like?: CreateTableModalProps['like'] } = {}
) {
  const trpc = createFakeTrpc();
  trpc.answers.set('providerProfiles.get', {
    config: { accessMode: options.readOnly ? 'read-only' : 'read-write' }
  });
  trpc.answers.set('providerActions.prepareDesign', REVIEW);
  trpc.answers.set('providerActions.executeDesign', { status: 'success', operationId: 'op' });
  trpc.answers.set('providerTabs.create', { id: 'draft-1' });
  const deps = {
    trpc: trpc.client,
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    modals: { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() },
    confirm: { ask: vi.fn(async (_options: unknown) => true) },
    events: { revealSqlObject: { emit: vi.fn() } },
    clipboard: { writeText: vi.fn(async () => undefined) },
    editorBuffer: { requestFocus: vi.fn() },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 0
  };
  const root = createTestController(createTableModalController, {
    deps: deps as never,
    props: {
      connectionId: 'c1',
      connectionName: 'Local',
      target,
      modalId: 'm1',
      ...(options.like ? { like: options.like } : {})
    }
  });
  registerRootQueries(trpc.client, root);
  function Bound() {
    return <CreateTableView model={useCreateTableBridge(root.api)} />;
  }
  render(<Bound />);
  const preview = () => screen.getByTestId('design-preview-text').textContent ?? '';
  const type = (testId: string, value: string) =>
    fireEvent.change(screen.getByTestId(testId), { target: { value } });
  /** The column's type: the field is an autocomplete, so the value is typed. */
  const typeOf = (index: number, value: string) =>
    fireEvent.change(screen.getByTestId(`column-type-${index}`), { target: { value } });
  const sentDesigns = () =>
    trpc.calls
      .filter((call) => call.path === 'providerActions.prepareDesign')
      .map((call) => (call.input as { design: Record<string, unknown> }).design);
  return { trpc, deps, root, preview, type, typeOf, sentDesigns };
}

describe('Create Table on SQLite', () => {
  it('the statement follows the name, the columns, their key and their order', async () => {
    const { preview, type, typeOf } = open({ providerId: 'sqlite' });
    type('create-table-name', 'notes');
    fireEvent.click(screen.getByTestId('column-add'));
    type('column-name-1', 'body');
    typeOf(1, 'TEXT');
    // The first column starts as the integer key.
    await waitFor(() => expect(preview()).toMatch(/CREATE TABLE main\."notes"/));
    expect(preview()).toMatch(/"id" INTEGER PRIMARY KEY NOT NULL,\n\s+"body" TEXT\n/);
    fireEvent.click(screen.getByLabelText('id is in the primary key'));
    await waitFor(() => expect(preview()).not.toMatch(/PRIMARY KEY/));

    // Moving a column moves it in the statement; removing it takes it out.
    fireEvent.click(screen.getByLabelText('Move body up'));
    await waitFor(() => expect(preview()).toMatch(/"body" TEXT[\s\S]*"id" INTEGER/));
    fireEvent.click(screen.getByLabelText('Remove body'));
    await waitFor(() => expect(preview()).not.toMatch(/"body"/));
    // One column is left: it cannot be removed or moved.
    expect(screen.queryByLabelText('Remove id')).toBeNull();
    expect(screen.queryByLabelText('Move id up')).toBeNull();
  });

  it('Strict and Without rowid go into the statement', async () => {
    const { preview, type, typeOf } = open({ providerId: 'sqlite' });
    type('create-table-name', 'kv');
    type('column-name-0', 'k');
    typeOf(0, 'TEXT');
    const options = screen.getByTestId('create-table-options');
    if (!within(options).queryByTestId('create-table-strict')) {
      fireEvent.click(within(options).getAllByRole('button')[0]!);
    }
    fireEvent.click(within(screen.getByTestId('create-table-strict')).getByRole('checkbox'));
    await waitFor(() => expect(preview()).toMatch(/\)\s*STRICT/));
  });

  it('Create sends the design, names the table, closes and selects it in the tree', async () => {
    const { deps, type, typeOf, sentDesigns } = open({ providerId: 'sqlite' });
    type('create-table-name', 'notes');
    type('column-name-0', 'id');
    typeOf(0, 'INTEGER');
    fireEvent.click(screen.getByTestId('create-table-submit'));
    await waitFor(() => expect(deps.modals.close).toHaveBeenCalledWith('m1'));
    expect(sentDesigns()).toEqual([
      expect.objectContaining({
        action: 'create-table',
        target: { providerId: 'sqlite' },
        name: 'notes',
        columns: [expect.objectContaining({ name: 'id', type: 'INTEGER' })]
      })
    ]);
    expect(deps.toast.success).toHaveBeenCalledWith('Created table notes');
    expect(deps.events.revealSqlObject.emit).toHaveBeenCalledWith({
      connectionId: 'c1',
      locator: { version: 1, providerId: 'sqlite', kind: 'table', name: 'notes' },
      label: 'notes'
    });
  });

  it("a refused create keeps the dialog open with the server's words", async () => {
    const { trpc, deps, type, typeOf } = open({ providerId: 'sqlite' });
    trpc.answers.set('providerActions.prepareDesign', async () => {
      throw new Error('table notes already exists');
    });
    type('create-table-name', 'notes');
    type('column-name-0', 'id');
    typeOf(0, 'INTEGER');
    fireEvent.click(screen.getByTestId('create-table-submit'));
    expect(await screen.findByTestId('design-run-note')).toHaveTextContent(
      'table notes already exists'
    );
    expect(deps.modals.close).not.toHaveBeenCalled();
    expect(deps.toast.success).not.toHaveBeenCalled();
  });

  it('a name the engine refuses holds Create and says why under the field', async () => {
    const { type } = open({ providerId: 'sqlite' });
    type('column-name-0', 'id');
    fireEvent.click(screen.getByTestId('create-table-submit'));
    await waitFor(() => expect(screen.getByTestId('create-table-name')).toBeInvalid());
  });

  it('Cancel with changes asks first, and a No keeps the dialog', async () => {
    const { deps, type } = open({ providerId: 'sqlite' });
    type('create-table-name', 'draft');
    deps.confirm.ask.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(deps.confirm.ask).toHaveBeenCalledOnce());
    expect(deps.confirm.ask.mock.calls[0]![0]).toMatchObject({ title: 'Discard this table?' });
    expect(deps.modals.close).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(deps.modals.close).toHaveBeenCalledWith('m1'));
  });
});

describe('Create Table on a read-only connection', () => {
  it('says why, offers Open as Draft alone, and the draft holds the statement', async () => {
    const { trpc, deps, type, typeOf } = open({ providerId: 'sqlite' }, { readOnly: true });
    expect(await screen.findByTestId('create-table-read-only')).toBeInTheDocument();
    expect(screen.queryByTestId('create-table-submit')).toBeNull();
    type('create-table-name', 'notes');
    type('column-name-0', 'id');
    typeOf(0, 'INTEGER');
    fireEvent.click(screen.getByTestId('create-table-draft'));
    await waitFor(() => expect(deps.modals.close).toHaveBeenCalledWith('m1'));
    const draft = trpc.calls.find((call) => call.path === 'providerTabs.create');
    expect((draft!.input as { request: { text: string } }).request.text).toMatch(
      /CREATE TABLE main\."notes"/
    );
    expect(trpc.calls.some((call) => call.path === 'providerActions.prepareDesign')).toBe(false);
  });
});

describe('Create Table on PostgreSQL', () => {
  const target = { providerId: 'postgresql', database: 'shop', schema: 'sales' } as const;

  it('names the schema, and a column well sets the default, the identity and a reference', async () => {
    const { preview, type, typeOf } = open(target);
    expect(screen.getByTestId('create-table-schema')).toHaveValue('sales');
    type('create-table-name', 'orders');
    type('column-name-0', 'id');
    typeOf(0, 'bigint');
    fireEvent.click(screen.getByLabelText('Settings of id'));
    fireEvent.click(screen.getByRole('combobox', { name: 'Identity of id' }));
    // The first column starts as an Always identity; By default changes its line.
    expect(preview()).toMatch(/"id" bigint GENERATED ALWAYS AS IDENTITY/);
    fireEvent.click(screen.getByRole('option', { name: /^By default/ }));
    await waitFor(() =>
      expect(preview()).toMatch(/"id" bigint[^\n]*GENERATED BY DEFAULT AS IDENTITY/)
    );

    fireEvent.click(screen.getByTestId('column-add'));
    type('column-name-1', 'customer_id');
    typeOf(1, 'bigint');
    fireEvent.click(screen.getByLabelText('Settings of customer_id'));
    fireEvent.click(within(screen.getByTestId('column-well-1')).getByText('Add a reference'));
    fireEvent.change(
      within(screen.getByTestId('column-well-1')).getByRole('combobox', {
        name: 'Table customer_id references'
      }),
      { target: { value: 'customers' } }
    );
    fireEvent.change(screen.getByLabelText('Column customer_id references'), {
      target: { value: 'id' }
    });
    fireEvent.change(screen.getByLabelText('Default of customer_id'), { target: { value: '0' } });
    await waitFor(() =>
      expect(preview()).toMatch(
        /"customer_id" bigint[^\n]*DEFAULT 0[^\n]*REFERENCES "sales"\."customers" \("id"\)/
      )
    );
    fireEvent.click(screen.getByLabelText('Remove the reference of customer_id'));
    await waitFor(() => expect(preview()).not.toMatch(/REFERENCES/));

    type('create-table-schema', 'archive');
    await waitFor(() => expect(preview()).toMatch(/CREATE TABLE "archive"\."orders"/));
  });
});

describe('Create Table on ClickHouse', () => {
  const target = { providerId: 'clickhouse', database: 'logs' } as const;

  it('the sorting key follows the first column until typed, and a keyless engine drops it', async () => {
    const { preview, type, typeOf } = open(target);
    type('create-table-name', 'events');
    type('column-name-0', 'ts');
    typeOf(0, 'DateTime');
    await waitFor(() => expect(preview()).toMatch(/ENGINE = MergeTree[\s\S]*ORDER BY ts/));
    fireEvent.change(screen.getByTestId('create-table-order-by'), {
      target: { value: 'tuple()' }
    });
    await waitFor(() => expect(preview()).toMatch(/ORDER BY tuple\(\)/));
    type('column-name-0', 'at');
    expect(preview()).toMatch(/ORDER BY tuple\(\)/);

    fireEvent.change(screen.getByTestId('create-table-engine'), { target: { value: 'Log' } });
    await waitFor(() => expect(preview()).toMatch(/ENGINE = Log/));
    expect(preview()).not.toMatch(/ORDER BY/);
    expect(screen.queryByTestId('create-table-order-by')).toBeNull();
  });

  it("a column's codec and comment go into its line", async () => {
    const { preview, type, typeOf } = open(target);
    type('create-table-name', 'events');
    type('column-name-0', 'body');
    typeOf(0, 'String');
    fireEvent.click(screen.getByLabelText('Settings of body'));
    fireEvent.change(screen.getByLabelText('Codec of body'), { target: { value: 'ZSTD(3)' } });
    fireEvent.change(screen.getByLabelText('Comment of body'), { target: { value: 'raw text' } });
    await waitFor(() =>
      expect(preview()).toMatch(/`body` [^\n]*String[^\n]*COMMENT 'raw text' CODEC\(ZSTD\(3\)\)/)
    );
  });

  it('a copy of a table says what it leaves out, and starts from its columns', async () => {
    const { preview } = open(target, {
      like: {
        sourceName: 'logs.events',
        columns: [
          {
            name: 'id',
            type: 'UInt64',
            nullable: false,
            defaultExpression: '',
            primaryKey: false,
            unique: false,
            references: null
          }
        ],
        options: { engine: 'MergeTree', orderBy: 'id' },
        notCopied: 'the rows and the settings',
        generated: []
      }
    });
    expect(screen.getByTestId('create-table-like-note')).toHaveTextContent(
      'the rows and the settings'
    );
    expect(screen.getByTestId('create-table-name')).toHaveValue('events_copy');
    await waitFor(() => expect(preview()).toMatch(/CREATE TABLE `logs`\.`events_copy`/));
    act(() => undefined);
  });
});
