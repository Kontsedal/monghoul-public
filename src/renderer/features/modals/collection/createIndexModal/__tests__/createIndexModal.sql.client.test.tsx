import { createIndexController } from '@renderer/features/modals/collection/createIndexModal/createIndexModal.controller';
import type { CreateIndexSqlProps } from '@renderer/features/modals/collection/createIndexModal/createIndexModal.types';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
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

import { CreateIndexModal } from '@renderer/features/modals/collection/createIndexModal';

/**
 * Create Index on a SQL table, mounted as the app mounts it: MongoDB's key rows with each
 * engine's options. Create sends the index design the user built and names the index it made;
 * a refusal keeps the dialog open; ClickHouse can build the new skip index for the rows the
 * table already has.
 */

const REVIEW = { token: 't1', text: '', reasons: [], writeProtected: false };

function open(sql: CreateIndexSqlProps, describe: unknown) {
  const trpc = createFakeTrpc();
  trpc.answers.set('providerProfiles.get', { config: { accessMode: 'read-write' } });
  trpc.answers.set('providerActions.prepareDesign', REVIEW);
  trpc.answers.set('providerActions.executeDesign', { status: 'success', operationId: 'op' });
  trpc.answers.set('providerCatalog.describe', describe);
  trpc.answers.set('providerCatalog.sqliteDescribe', describe);
  const deps = {
    trpc: trpc.client,
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    modals: { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() },
    confirm: { ask: vi.fn(async () => true) },
    clipboard: { writeText: vi.fn(async () => undefined) },
    editorBuffer: { requestFocus: vi.fn() },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 0
  };
  const target = sql.target;
  const props = {
    connectionId: 'c1',
    connectionName: 'Local',
    dbName: target.providerId === 'sqlite' ? 'main' : target.database,
    collectionName: target.table,
    sql
  };
  const { api } = renderAttachedModal(
    createIndexController,
    { ...props, modalId: 'm1' } as never,
    deps,
    <CreateIndexModal {...props} />
  );
  const designs = () =>
    trpc.calls
      .filter((call) => call.path === 'providerActions.prepareDesign')
      .map((call) => (call.input as { design: Record<string, unknown> }).design);
  return { trpc, deps, api: api as unknown as { columnNames: { peek(): string[] } }, designs };
}

const key = (index: number, value: string) =>
  fireEvent.change(screen.getByTestId(`create-index-field-${index}`), { target: { value } });
const tick = (id: string) =>
  fireEvent.click(within(screen.getByTestId(`create-index-${id}`)).getByRole('checkbox'));

const SQLITE_NOTES = {
  sql: 'CREATE TABLE notes (id INTEGER, tag TEXT)',
  columns: ['id', 'tag'].map((name, index) => ({
    name,
    type: index === 0 ? 'INTEGER' : 'TEXT',
    notNull: false,
    defaultExpression: null,
    primaryKeyPosition: 0,
    storage: 'normal'
  })),
  tableFacts: { strict: false, withoutRowid: false }
};

describe('Create Index on SQLite', () => {
  const sql: CreateIndexSqlProps = {
    target: { providerId: 'sqlite', table: 'notes' },
    configRevision: 1,
    relation: 'table'
  };

  it('names the index from its keys until a name is typed, and sends the keys it was given', async () => {
    const { deps, api, designs } = open(sql, SQLITE_NOTES);
    await waitFor(() => expect(api.columnNames.peek()).toEqual(['id', 'tag']));
    key(0, 'tag');
    fireEvent.click(screen.getByTestId('create-index-add-field'));
    key(1, 'lower(tag)');
    fireEvent.click(screen.getByTestId('create-index-order-1'));
    tick('unique');
    fireEvent.change(screen.getByTestId('create-index-where'), { target: { value: 'tag <> ""' } });
    await waitFor(() =>
      expect(screen.getByTestId('create-index-name')).toHaveValue('notes_tag_idx')
    );

    fireEvent.click(screen.getByTestId('create-index-submit'));
    await waitFor(() => expect(deps.modals.close).toHaveBeenCalledWith('m1'));
    expect(designs()).toEqual([
      {
        action: 'create-index',
        target: sql.target,
        name: 'notes_tag_idx',
        keys: [
          { kind: 'column', value: 'tag', direction: 'asc', nulls: null },
          // A text that is no listed column is an expression.
          { kind: 'expression', value: 'lower(tag)', direction: 'desc', nulls: null }
        ],
        unique: true,
        where: 'tag <> ""'
      }
    ]);
    expect(deps.toast.success).toHaveBeenCalledWith('Created index notes_tag_idx on notes');
  });

  it('a typed name stays, and a refusal keeps the dialog open with its words', async () => {
    const { trpc, deps, designs } = open(sql, SQLITE_NOTES);
    trpc.answers.set('providerActions.prepareDesign', async () => {
      throw new Error('index by_tag already exists');
    });
    key(0, 'tag');
    fireEvent.change(screen.getByTestId('create-index-name'), { target: { value: 'by_tag' } });
    key(0, 'id');
    expect(screen.getByTestId('create-index-name')).toHaveValue('by_tag');
    fireEvent.click(screen.getByTestId('create-index-submit'));
    expect(await screen.findByTestId('design-run-note')).toHaveTextContent(
      'index by_tag already exists'
    );
    expect(designs()[0]).toMatchObject({ name: 'by_tag' });
    expect(deps.modals.close).not.toHaveBeenCalled();
  });
});

describe('Create Index on PostgreSQL', () => {
  const sql: CreateIndexSqlProps = {
    target: { providerId: 'postgresql', database: 'shop', schema: 'sales', table: 'orders' },
    configRevision: 1,
    relation: 'table'
  };
  const description = (partitioned: boolean) => ({
    columns: ['id', 'total'].map((name) => ({
      name,
      type: 'bigint',
      nullable: false,
      default: null,
      identity: null,
      generated: null
    })),
    primaryKey: { columns: ['id'] },
    partitioned
  });

  it('builds concurrently by default, with the method and the included columns', async () => {
    const { deps, designs } = open(sql, description(false));
    await waitFor(() =>
      expect(
        within(screen.getByTestId('create-index-concurrently')).getByRole('checkbox')
      ).toBeChecked()
    );
    key(0, 'total');
    fireEvent.change(screen.getByTestId('create-index-include'), { target: { value: 'id, ' } });
    fireEvent.click(screen.getByTestId('create-index-submit'));
    await waitFor(() => expect(deps.modals.close).toHaveBeenCalled());
    expect(designs()[0]).toMatchObject({
      name: '',
      method: 'btree',
      include: ['id'],
      concurrently: true
    });
    // An index with no name gets the server's.
    expect(deps.toast.success).toHaveBeenCalledWith('Created an index on sales.orders');
  });

  it('a partitioned table does not build concurrently, which it refuses', async () => {
    const { api } = open(sql, description(true));
    await waitFor(() => expect(api.columnNames.peek()).toEqual(['id', 'total']));
    expect(
      within(screen.getByTestId('create-index-concurrently')).getByRole('checkbox')
    ).not.toBeChecked();
  });

  it('a method other than B-tree drops Unique, the descending order and, for GIN, the included columns', async () => {
    const { deps, designs } = open(sql, description(false));
    key(0, 'total');
    fireEvent.click(screen.getByTestId('create-index-order-0'));
    tick('unique');
    fireEvent.change(screen.getByTestId('create-index-include'), { target: { value: 'id' } });
    fireEvent.click(screen.getByRole('combobox', { name: 'Method' }));
    fireEvent.click(screen.getByRole('option', { name: /^GIN/ }));
    fireEvent.click(screen.getByTestId('create-index-submit'));
    await waitFor(() => expect(deps.modals.close).toHaveBeenCalled());
    expect(designs()[0]).toMatchObject({
      method: 'gin',
      unique: false,
      include: [],
      keys: [expect.objectContaining({ value: 'total', direction: 'asc' })]
    });
  });
});

describe('Create Index on ClickHouse', () => {
  const sql: CreateIndexSqlProps = {
    target: { providerId: 'clickhouse', database: 'logs', table: 'events' },
    configRevision: 1,
    relation: 'table'
  };
  const description = {
    engine: 'MergeTree',
    engineFull: 'MergeTree',
    comment: '',
    keys: { sorting: 'id', partition: '', primary: 'id' },
    columns: [
      {
        name: 'url',
        type: 'String',
        defaultKind: '',
        defaultExpression: '',
        keys: [],
        codec: '',
        comment: ''
      }
    ]
  };

  it('a skip index sends its type with the type’s parameters and its granularity', async () => {
    const { deps, designs } = open(sql, description);
    key(0, 'url');
    fireEvent.change(screen.getByTestId('create-index-name'), { target: { value: 'url_bf' } });
    fireEvent.click(screen.getByRole('combobox', { name: 'Type' }));
    fireEvent.click(screen.getByRole('option', { name: /^bloom_filter/ }));
    fireEvent.change(screen.getByTestId('create-index-granularity'), { target: { value: '4' } });
    fireEvent.click(screen.getByTestId('create-index-submit'));
    await waitFor(() => expect(deps.modals.close).toHaveBeenCalled());
    expect(designs()[0]).toMatchObject({
      name: 'url_bf',
      skipType: 'bloom_filter',
      granularity: 4
    });
    expect(deps.toast.success).toHaveBeenCalledWith('Created index url_bf on logs.events');
  });

  it('Build for existing data runs MATERIALIZE INDEX after the index, and a failed build says the index is there', async () => {
    const { trpc, deps, designs } = open(sql, description);
    key(0, 'url');
    fireEvent.change(screen.getByTestId('create-index-name'), { target: { value: 'url_mm' } });
    tick('build');
    let executes = 0;
    trpc.answers.set('providerActions.executeDesign', () => {
      executes += 1;
      return executes === 1
        ? { status: 'success', operationId: 'op' }
        : { status: 'error', operationId: 'op2', message: 'Memory limit exceeded' };
    });
    fireEvent.click(screen.getByTestId('create-index-submit'));
    await waitFor(() => expect(deps.toast.warning).toHaveBeenCalled());
    expect(designs().map((design) => design['action'])).toEqual([
      'create-index',
      'materialize-index'
    ]);
    expect(designs()[1]).toEqual({
      action: 'materialize-index',
      target: sql.target,
      name: 'url_mm'
    });
    expect(deps.toast.warning).toHaveBeenCalledWith(
      'Added index url_mm to logs.events. It was not built for the data the table already has.',
      { detail: 'Memory limit exceeded' }
    );
    expect(deps.modals.close).toHaveBeenCalledWith('m1');
  });

  it('a build that succeeds says the index is added and built', async () => {
    const { deps } = open(sql, description);
    key(0, 'url');
    fireEvent.change(screen.getByTestId('create-index-name'), { target: { value: 'url_mm' } });
    tick('build');
    fireEvent.click(screen.getByTestId('create-index-submit'));
    await waitFor(() =>
      expect(deps.toast.success).toHaveBeenCalledWith('Added and built index url_mm on logs.events')
    );
  });
});
