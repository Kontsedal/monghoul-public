import {
  columnEditorEngine,
  createColumnEditor,
  firstColumn,
  newColumn,
  wellValuesSet
} from '@renderer/features/modals/sql/columnEditor/columnEditor';
import { describe, expect, it } from 'vitest';

/**
 * The column editor's own rules: rows with stable IDs, the key and Null rule, Enter that moves or
 * adds a row and never submits, and the engine's descriptor.
 */

describe('the column editor', () => {
  it('starts each engine with its own id key', () => {
    const pg = firstColumn(columnEditorEngine('postgresql'));
    expect(pg).toMatchObject({ name: 'id', type: 'bigint', primaryKey: true, identity: 'always' });
    expect(firstColumn(columnEditorEngine('sqlite'))).toMatchObject({
      type: 'INTEGER',
      primaryKey: true
    });
    // ClickHouse sorts by Order by: its id is a plain column.
    expect(firstColumn(columnEditorEngine('clickhouse'))).toMatchObject({
      type: 'UInt64',
      primaryKey: false,
      nullable: false
    });
  });

  it('turns Null off with the key and gives it back when the key goes', () => {
    const editor = createColumnEditor('postgresql', [newColumn(columnEditorEngine('postgresql'))]);
    const id = editor.rows.peek()[0]!.id;
    expect(editor.rows.peek()[0]!.column.nullable).toBe(true);
    editor.update(id, { primaryKey: true });
    expect(editor.rows.peek()[0]!.column.nullable).toBe(false);
    editor.update(id, { primaryKey: false });
    expect(editor.rows.peek()[0]!.column.nullable).toBe(true);
  });

  it('adds after a row, moves and removes by ID, and focuses the new name', () => {
    const engine = columnEditorEngine('sqlite');
    const editor = createColumnEditor('sqlite', [firstColumn(engine)]);
    const first = editor.rows.peek()[0]!.id;
    editor.add();
    const second = editor.rows.peek()[1]!.id;
    expect(editor.focusRow.peek()).toBe(second);
    editor.focusDone();
    editor.add(first);
    const ids = editor.rows.peek().map((row) => row.id);
    expect(ids[0]).toBe(first);
    expect(ids[2]).toBe(second);
    editor.move(second, -1);
    expect(editor.rows.peek()[1]!.id).toBe(second);
    editor.remove(second);
    expect(editor.rows.peek().map((row) => row.id)).not.toContain(second);
    expect(new Set(editor.rows.peek().map((row) => row.id)).size).toBe(2);
  });

  it('Enter moves to the next row, and adds one after a named last row only', () => {
    const editor = createColumnEditor('postgresql', [newColumn(columnEditorEngine('postgresql'))]);
    const only = editor.rows.peek()[0]!.id;
    editor.enter(only);
    expect(editor.rows.peek()).toHaveLength(1);
    editor.update(only, { name: 'status' });
    editor.enter(only);
    expect(editor.rows.peek()).toHaveLength(2);
    editor.enter(only);
    expect(editor.focusRow.peek()).toBe(editor.rows.peek()[1]!.id);
  });

  it('knows when the rows changed from the start', () => {
    const engine = columnEditorEngine('clickhouse');
    const editor = createColumnEditor('clickhouse', [firstColumn(engine)]);
    expect(editor.changed()).toBe(false);
    editor.update(editor.rows.peek()[0]!.id, { name: 'event_id' });
    expect(editor.changed()).toBe(true);
  });

  it('counts the settings a closed row hides', () => {
    const engine = columnEditorEngine('postgresql');
    expect(wellValuesSet(engine, newColumn(engine))).toEqual([]);
    expect(
      wellValuesSet(
        engine,
        newColumn(engine, {
          defaultExpression: 'now()',
          unique: true,
          references: { schema: '', table: 't', column: 'id' }
        })
      )
    ).toEqual(['Default', 'Unique', 'References']);
  });

  it('gives each engine only the controls it has', () => {
    expect(columnEditorEngine('clickhouse')).toMatchObject({
      primaryKey: false,
      unique: false,
      references: false,
      codec: true
    });
    expect(columnEditorEngine('sqlite')).toMatchObject({
      autoincrement: true,
      uniqueOnAdd: false
    });
    expect(columnEditorEngine('postgresql')).toMatchObject({ identity: true, uniqueOnAdd: true });
  });
});
