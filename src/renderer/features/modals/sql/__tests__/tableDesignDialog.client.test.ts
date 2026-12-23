import { createTestController } from '@kontsedal/olas-core/testing';
import { sqliteIndexName } from '@renderer/features/modals/collection/createIndexModal/createIndexModal.sql';
import {
  addColumnModalController,
  addColumnNotes
} from '@renderer/features/modals/sql/addColumnModal/addColumnModal.controller';
import {
  noteOf,
  placeOf,
  previewHint,
  visibleProblems
} from '@renderer/features/modals/sql/tableDesignDialog';
import {
  engineParametersOf,
  plainEngineOf,
  readTableFacts,
  splitNullable
} from '@renderer/features/modals/sql/tableFacts';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/features/modals/sql/tableFacts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@renderer/features/modals/sql/tableFacts')>()),
  readTableFacts: vi.fn()
}));

/** Add Column's controller on a SQLite table whose facts say `strict`. */
async function sqliteAddColumn(strict: boolean) {
  vi.mocked(readTableFacts).mockResolvedValue({
    columnNames: ['id'],
    partitioned: false,
    engine: null,
    columns: [],
    options: { strict },
    generated: [],
    copyColumns: []
  });
  const deps = {
    trpc: {
      providerActions: {
        prepareDesign: { mutate: vi.fn() },
        executeDesign: { mutate: vi.fn() },
        stopDesign: { mutate: vi.fn() }
      },
      providerProfiles: {
        get: { query: async () => ({ config: { accessMode: 'read-write' } }) }
      }
    },
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    modals: { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() },
    confirm: { ask: vi.fn(async () => true) },
    events: { revealSqlObject: { emit: vi.fn() } },
    clipboard: { writeText: vi.fn(async () => undefined) },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 0
  };
  const ctrl = createTestController(addColumnModalController, {
    deps: deps as never,
    props: {
      connectionId: 'sq1',
      connectionName: 'Local',
      target: { providerId: 'sqlite' as const, table: 'orders' },
      configRevision: 1,
      modalId: 'm1'
    } as never
  });
  await vi.waitFor(() => expect(ctrl.api.columnNames.peek()).toEqual(['id']));
  const row = ctrl.api.editor.rows.peek()[0];
  if (row === undefined) throw new Error('no row');
  ctrl.api.editor.update(row.id, { name: 'note', type: 'VARCHAR(10)' });
  return ctrl.api;
}

/**
 * The pure parts of the SQL table dialogs: which problems a field shows before the first Create,
 * the note a run leaves, Add Column's notes, SQLite's index name and a ClickHouse engine's
 * parameters.
 */

describe('the table dialogs', () => {
  it('shows an empty required field’s problem only after a Create, and any other at once', () => {
    const problems = [
      { path: 'name', message: 'Enter a name.', required: true as const },
      { path: 'columns.0.type', message: 'Enter a type.', required: true as const },
      { path: 'columns.0.defaultExpression', message: 'Remove the comment.' },
      // SQLite's NOT NULL column with no default: an empty field, but not a required one.
      { path: 'column.defaultExpression', message: 'A NOT NULL column needs a default.' }
    ];
    expect(visibleProblems(problems, false).map((p) => p.path)).toEqual([
      'columns.0.defaultExpression',
      'column.defaultExpression'
    ]);
    expect(visibleProblems(problems, true)).toHaveLength(4);
  });

  it('names where a missing value is, when no field is marked', () => {
    const required = { required: true as const };
    expect(previewHint([{ path: 'name', message: 'Enter a name.', ...required }], [])).toBe(
      'Enter a name.'
    );
    expect(
      previewHint([{ path: 'columns.3.name', message: 'Enter a name.', ...required }], [])
    ).toBe('Column 4: Enter a name.');
    expect(placeOf('keys.1.value')).toBe('Key 2');
    const marked = [{ path: 'columns.0.type', message: 'Remove the comment.' }];
    expect(previewHint(marked, marked)).toBe('Fix the marked fields to update the SQL.');
    expect(previewHint([], [])).toBeNull();
  });

  it('words a run that did not succeed', () => {
    expect(noteOf({ status: 'refused', message: 'read-only' })).toEqual({
      tone: 'error',
      message: 'read-only',
      notices: []
    });
    expect(
      noteOf({ status: 'unknown', operationId: 'o', message: 'The link broke.', notices: ['n'] })
    ).toEqual({
      tone: 'warning',
      message: 'The link broke. Check the database before you run it again.',
      notices: ['n']
    });
    expect(noteOf({ status: 'cancelled', operationId: 'o', message: '', notices: [] }).tone).toBe(
      'warning'
    );
  });

  it('notes what PostgreSQL does to a table with rows, by the column’s shape', () => {
    const column = {
      name: 'c',
      type: 'text',
      nullable: false,
      defaultExpression: '',
      primaryKey: false,
      unique: false,
      references: null,
      identity: 'none' as const
    };
    expect(addColumnNotes('postgresql', column)).toEqual([
      'The statement fails when the table has rows. Add a default, or allow NULL.'
    ]);
    expect(
      addColumnNotes('postgresql', { ...column, defaultExpression: 'gen_random_uuid()' })
    ).toHaveLength(1);
    expect(addColumnNotes('sqlite', column)).toEqual([]);
  });

  it('holds a STRICT SQLite table’s Add Column to the types a strict table takes', async () => {
    const strictApi = await sqliteAddColumn(true);
    expect(strictApi.design.peek()).toMatchObject({ strict: true });
    expect(strictApi.dialog.problems.peek().map((p) => p.path)).toEqual(['column.type']);
    expect(strictApi.canCreate.peek()).toBe(false);
    const plainApi = await sqliteAddColumn(false);
    expect(plainApi.design.peek()).not.toHaveProperty('strict');
    expect(plainApi.dialog.problems.peek()).toEqual([]);
  });

  it('offers a STRICT table’s types only, and keeps the text of a row that holds another', async () => {
    const strictApi = await sqliteAddColumn(true);
    // The row holds VARCHAR(10): its text stays, and the builder says why it is refused.
    expect(strictApi.editor.rows.peek()[0]?.column.type).toBe('VARCHAR(10)');
    expect(strictApi.editor.typeOptions.peek().map((option) => option.type)).toEqual([
      'INTEGER',
      'REAL',
      'TEXT',
      'BLOB',
      'ANY'
    ]);
    expect(strictApi.dialog.problems.peek()[0]?.message).toBe(
      'A strict table takes INT, INTEGER, REAL, TEXT, BLOB or ANY.'
    );
    const plainApi = await sqliteAddColumn(false);
    expect(plainApi.editor.typeOptions.peek().map((option) => option.type)).toContain('NUMERIC');
  });

  it('names a SQLite index from its table and its column keys', () => {
    expect(sqliteIndexName('orders', ['status', 'placed_at'])).toBe('orders_status_placed_at_idx');
    expect(sqliteIndexName('orders', ['lower(email)'])).toBe('orders_idx');
    expect(sqliteIndexName('t'.repeat(80), ['a'])).toHaveLength(60);
  });

  it('copies a ClickHouse Nullable type as its inner type with Null, and a replica as plain', () => {
    expect(splitNullable('Nullable(String)')).toEqual({ type: 'String', nullable: true });
    expect(splitNullable('LowCardinality(Nullable(String))')).toEqual({
      type: 'LowCardinality(String)',
      nullable: true
    });
    expect(splitNullable('UInt64')).toEqual({ type: 'UInt64', nullable: false });
    expect(
      plainEngineOf(
        'ReplicatedReplacingMergeTree',
        "'/clickhouse/tables/{shard}/t', '{replica}', ver"
      )
    ).toEqual({ engine: 'ReplacingMergeTree', engineParameters: 'ver' });
    expect(plainEngineOf('MergeTree', '')).toEqual({ engine: 'MergeTree', engineParameters: '' });
  });

  it('reads a ClickHouse engine’s parameters from its full text', () => {
    expect(engineParametersOf('ReplacingMergeTree', 'ReplacingMergeTree(ver) ORDER BY id')).toBe(
      'ver'
    );
    expect(engineParametersOf('MergeTree', 'MergeTree ORDER BY id')).toBe('');
    expect(
      engineParametersOf('CollapsingMergeTree', 'CollapsingMergeTree(sign) PARTITION BY f(x)')
    ).toBe('sign');
  });
});
