/**
 * The column editor of the SQL table dialogs: Create Table's rows and Add
 * Column's one row, on every engine. It holds the rows as one signal with stable IDs, and the rules
 * a row keeps by itself: a primary key column is not nullable, and turning the key off gives Null
 * its last value back. The engine's descriptor (`columnEditorEngine`) says which controls a row has,
 * so the view has no engine check. Everything that is a SQL rule is the builder's
 * (`designStatement`), which names each problem's field.
 */
import { computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import {
  type ColumnTypeOption,
  columnTypeOptions
} from '@shared/providers/sql/tableDesign/columnTypes';
import type {
  ColumnDesign,
  TableDesignEngine
} from '@shared/providers/sql/tableDesign/tableDesign.types';

/** One row: the column's design, a stable ID, and whether its well of settings is open. */
export interface ColumnRow {
  id: string;
  open: boolean;
  /** Null's value before the key turned it off, given back when the key turns off. */
  nullableBeforeKey: boolean;
  column: ColumnDesign;
}

/** Which controls the engine's rows have. */
export interface ColumnEditorEngine {
  engine: TableDesignEngine;
  /** Every suggestion of the engine; `ColumnEditor.typeOptions` narrows it for a STRICT table. */
  typeOptions: readonly ColumnTypeOption[];
  newType: string;
  /** A new row's Null box: SQL engines allow NULL by default, ClickHouse does not. */
  newNullable: boolean;
  primaryKey: boolean;
  unique: boolean;
  /** Add Column may add a UNIQUE column (PostgreSQL); SQLite cannot. */
  uniqueOnAdd: boolean;
  /** The Default field's example. */
  defaultPlaceholder: string;
  references: boolean;
  /** References take a schema (PostgreSQL). */
  referenceSchema: boolean;
  identity: boolean;
  autoincrement: boolean;
  defaultKind: boolean;
  codec: boolean;
  comment: boolean;
}

/** The descriptor of an engine's column rows. */
export function columnEditorEngine(engine: TableDesignEngine): ColumnEditorEngine {
  const base = {
    engine,
    typeOptions: columnTypeOptions(engine),
    identity: false,
    autoincrement: false,
    defaultKind: false,
    codec: false,
    comment: false
  };
  if (engine === 'postgresql') {
    return {
      ...base,
      newType: 'text',
      newNullable: true,
      primaryKey: true,
      unique: true,
      uniqueOnAdd: true,
      defaultPlaceholder: "now() or 'text'",
      references: true,
      referenceSchema: true,
      identity: true
    };
  }
  if (engine === 'sqlite') {
    return {
      ...base,
      newType: 'TEXT',
      newNullable: true,
      primaryKey: true,
      unique: true,
      uniqueOnAdd: false,
      defaultPlaceholder: "0 or 'text'",
      references: true,
      referenceSchema: false,
      autoincrement: true
    };
  }
  return {
    ...base,
    newType: 'String',
    newNullable: false,
    primaryKey: false,
    unique: false,
    uniqueOnAdd: false,
    defaultPlaceholder: 'now()',
    references: false,
    referenceSchema: false,
    defaultKind: true,
    codec: true,
    comment: true
  };
}

/** A new column of the engine, with an empty name. */
export function newColumn(
  engine: ColumnEditorEngine,
  over: Partial<ColumnDesign> = {}
): ColumnDesign {
  return {
    name: '',
    type: engine.newType,
    nullable: engine.newNullable,
    defaultExpression: '',
    primaryKey: false,
    unique: false,
    references: null,
    ...(engine.identity ? { identity: 'none' as const } : {}),
    ...(engine.autoincrement ? { autoincrement: false } : {}),
    ...(engine.defaultKind ? { defaultKind: 'DEFAULT' as const } : {}),
    ...(engine.codec ? { codec: '' } : {}),
    ...(engine.comment ? { comment: '' } : {}),
    ...over
  };
}

/**
 * The first row of a new table: an `id` key the user can change or remove. PostgreSQL's is a
 * bigint identity, SQLite's the INTEGER rowid key, ClickHouse's a UInt64 (its sorting key is the
 * table's Order by, not the column).
 */
export function firstColumn(engine: ColumnEditorEngine): ColumnDesign {
  if (engine.engine === 'postgresql') {
    return newColumn(engine, {
      name: 'id',
      type: 'bigint',
      nullable: false,
      primaryKey: true,
      identity: 'always'
    });
  }
  if (engine.engine === 'sqlite') {
    return newColumn(engine, { name: 'id', type: 'INTEGER', nullable: false, primaryKey: true });
  }
  return newColumn(engine, { name: 'id', type: 'UInt64' });
}

/** How many of a closed row's well values differ from a new row's, for the mark on the row. */
export function wellValuesSet(engine: ColumnEditorEngine, column: ColumnDesign): string[] {
  const set: string[] = [];
  if (column.defaultExpression.trim() !== '') set.push('Default');
  if ((column.identity ?? 'none') !== 'none') set.push('Identity');
  if (column.autoincrement) set.push('Autoincrement');
  if (engine.defaultKind && (column.defaultKind ?? 'DEFAULT') !== 'DEFAULT')
    set.push('Default kind');
  if ((column.codec ?? '').trim() !== '') set.push('Codec');
  if ((column.comment ?? '') !== '') set.push('Comment');
  if (column.unique) set.push('Unique');
  if (column.references !== null) set.push('References');
  return set;
}

export interface ColumnEditor {
  engine: ColumnEditorEngine;
  /**
   * The type field's suggestions now: the engine's list, and for a STRICT SQLite table only the
   * types it takes. A row that holds another type keeps its text, and the builder says why the
   * table refuses it.
   */
  typeOptions: ReadSignal<readonly ColumnTypeOption[]>;
  rows: ReadSignal<ColumnRow[]>;
  /** The row whose name field takes the focus next, or null. The view clears it after the focus. */
  focusRow: ReadSignal<string | null>;
  columns(): ColumnDesign[];
  /** Adds a new row after `afterId`, or at the end; the new row's name takes the focus. */
  add(afterId?: string): void;
  remove(id: string): void;
  move(id: string, delta: -1 | 1): void;
  update(id: string, patch: Partial<ColumnDesign>): void;
  setOpen(id: string, open: boolean): void;
  focusDone(): void;
  /**
   * Enter in a row's name or type: the next row's name, or a new row after the last one when the
   * row has a name. Never a submit.
   */
  enter(id: string): void;
  /** Whether the rows differ from the ones the editor started with. */
  changed(): boolean;
}

export function createColumnEditor(
  engineId: TableDesignEngine,
  initial: readonly ColumnDesign[],
  /** SQLite: the table is STRICT. Read live, so the suggestions follow the dialog's box. */
  strict?: ReadSignal<boolean>
): ColumnEditor {
  const engine = columnEditorEngine(engineId);
  let next = 0;
  const rowOf = (column: ColumnDesign, open = false): ColumnRow => ({
    id: `c${++next}`,
    open,
    nullableBeforeKey: column.primaryKey ? engine.newNullable : column.nullable,
    column
  });
  const rows = signal<ColumnRow[]>(initial.map((column) => rowOf(column)));
  const start = JSON.stringify(initial);
  const focusRow = signal<string | null>(null);

  const set = (id: string, change: (row: ColumnRow) => ColumnRow) =>
    rows.set(rows.value.map((row) => (row.id === id ? change(row) : row)));

  function add(afterId?: string): void {
    const row = rowOf(newColumn(engine));
    const list = rows.value;
    const at = afterId === undefined ? -1 : list.findIndex((r) => r.id === afterId);
    rows.set(at < 0 ? [...list, row] : [...list.slice(0, at + 1), row, ...list.slice(at + 1)]);
    focusRow.set(row.id);
  }

  return {
    engine,
    typeOptions: computed(() => columnTypeOptions(engineId, { strict: strict?.value === true })),
    rows,
    focusRow,
    columns: () => rows.value.map((row) => row.column),
    add,
    remove(id) {
      const list = rows.value;
      const at = list.findIndex((row) => row.id === id);
      if (at < 0) return;
      rows.set(list.filter((row) => row.id !== id));
      const neighbour = list[at + 1] ?? list[at - 1];
      if (neighbour && neighbour.id !== id) focusRow.set(neighbour.id);
    },
    move(id, delta) {
      const list = [...rows.value];
      const at = list.findIndex((row) => row.id === id);
      const to = at + delta;
      const a = list[at];
      const b = list[to];
      if (a === undefined || b === undefined) return;
      list[at] = b;
      list[to] = a;
      rows.set(list);
    },
    update(id, patch) {
      set(id, (row) => {
        const column = { ...row.column, ...patch };
        let nullableBeforeKey = row.nullableBeforeKey;
        if (patch.primaryKey === true && !row.column.primaryKey) {
          nullableBeforeKey = row.column.nullable;
          column.nullable = false;
        }
        if (patch.primaryKey === false && row.column.primaryKey) {
          column.nullable = row.nullableBeforeKey;
        }
        if (patch.nullable !== undefined && !column.primaryKey) nullableBeforeKey = patch.nullable;
        return { ...row, column, nullableBeforeKey };
      });
    },
    setOpen(id, open) {
      set(id, (row) => ({ ...row, open }));
    },
    focusDone() {
      focusRow.set(null);
    },
    enter(id) {
      const list = rows.value;
      const at = list.findIndex((row) => row.id === id);
      const following = list[at + 1];
      if (following) {
        focusRow.set(following.id);
        return;
      }
      if ((list[at]?.column.name ?? '').trim() !== '') add(id);
    },
    changed: () => JSON.stringify(rows.value.map((row) => row.column)) !== start
  };
}
