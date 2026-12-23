/**
 * The expanded JSON cells of a SQL result grid: MongoDB's table expansion
 * (`tableView.controller.ts` `expandedRows`) over SQL rows, one cell per row at a time, in
 * `NestedDataViewer` under the row. A new page, sort, page size or result closes every panel. No
 * SQL runs: the value is the cell's exact text through `readSqlJson`. A staged JSON text expands
 * and shows at once in an open tree; a staged NULL or DEFAULT has none; only the changed cell is
 * reread.
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import type { PgEditValue } from '@shared/providers/postgresql/postgresqlEdit';
import type { SqlCell, SqlColumn } from '@shared/providers/sql/sqlResult';
import { type SqlJsonCell, sqlJsonCell } from './providerJson';

/** A place in the grid's virtual list: a data row, or the open panel under it. */
export type GridEntry =
  | { type: 'row'; offset: number; rowIndex: number }
  | { type: 'expanded'; rowIndex: number; columnId: string; value: unknown };

/** The staged value of a cell, a tracked read of the grid draft; undefined for none. */
export type StagedValueOf = (rowIndex: number, columnId: string) => PgEditValue | undefined;

/** The key of a cell in `jsonCells`. */
export const cellKey = (rowIndex: number, columnId: string): string =>
  `${rowIndex}\u0000${columnId}`;

export function createJsonExpansion(
  ctx: Ctx,
  inputs: {
    columns: ReadSignal<readonly SqlColumn[]>;
    rows: ReadSignal<readonly (readonly SqlCell[])[]>;
    pageIndexes: ReadSignal<readonly number[]>;
  }
) {
  const { columns, rows, pageIndexes } = inputs;
  /** The draft's staged values, bound after the draft exists. */
  const stagedSource = signal<StagedValueOf | null>(null);
  /** The last read of each cell, by its text: a stage reads only the cell it changed. */
  let reads = new Map<string, { cell: SqlCell; read: SqlJsonCell | null }>();

  /** The JSON cells of the page, read once per page, each by its staged text if any. */
  const jsonCells = computed(() => {
    const out = new Map<string, SqlJsonCell>();
    const next = new Map<string, { cell: SqlCell; read: SqlJsonCell | null }>();
    const json = columns.value.filter((column) => column.category === 'json');
    if (json.length === 0) return out;
    const stagedOf = stagedSource.value;
    for (const rowIndex of pageIndexes.value) {
      const row = rows.value[rowIndex];
      if (!row) continue;
      for (const column of json) {
        const staged = stagedOf?.(rowIndex, column.id);
        // A staged NULL or DEFAULT has no JSON to read.
        if (staged && staged.kind !== 'value') continue;
        const cell = staged ? staged.text : (row[column.ordinal] ?? null);
        const key = cellKey(rowIndex, column.id);
        const known = reads.get(key);
        const read = known && known.cell === cell ? known.read : sqlJsonCell(cell, column.category);
        next.set(key, { cell, read });
        if (read) out.set(key, read);
      }
    }
    reads = next;
    return out;
  });

  /** The open cell of each row, by loaded row index. */
  const expanded = signal<ReadonlyMap<number, string>>(new Map());
  /** A panel's height after a drag of its handle, by loaded row index. */
  const heights = signal<ReadonlyMap<number, number>>(new Map());

  // Other rows at the same places close every panel: a page, a sort, a page size, a result.
  ctx.effect(() => {
    pageIndexes.value;
    expanded.set(new Map());
    heights.set(new Map());
  });

  const expandableValue = (rowIndex: number, columnId: string): unknown => {
    const json = jsonCells.peek().get(cellKey(rowIndex, columnId));
    return json?.kind === 'expandable' ? json.value : undefined;
  };

  return {
    jsonCells,
    expanded,
    heights,
    /** The page's rows with the open panels under their rows, for the virtual list. */
    entries: computed<readonly GridEntry[]>(() => {
      const open = expanded.value;
      const out: GridEntry[] = [];
      pageIndexes.value.forEach((rowIndex, offset) => {
        out.push({ type: 'row', offset, rowIndex });
        const columnId = open.get(rowIndex);
        const json = columnId ? jsonCells.value.get(cellKey(rowIndex, columnId)) : undefined;
        if (columnId && json?.kind === 'expandable') {
          out.push({ type: 'expanded', rowIndex, columnId, value: json.value });
        }
      });
      return out;
    }),
    /** The cell's value when it expands, else `undefined`. */
    expandableValue,
    /** Binds the draft's staged values, once the draft exists. */
    useStaged(stagedOf: StagedValueOf): void {
      stagedSource.set(stagedOf);
    },
    /**
     * MongoDB's `toggleRowExpansion`: a row with an open panel closes it, and a row with none
     * opens the cell's. A cell that cannot expand does nothing.
     */
    toggle(rowIndex: number, columnId: string): void {
      if (expandableValue(rowIndex, columnId) === undefined) return;
      const next = new Map(expanded.peek());
      if (next.has(rowIndex)) {
        next.delete(rowIndex);
        const nextHeights = new Map(heights.peek());
        nextHeights.delete(rowIndex);
        heights.set(nextHeights);
      } else {
        next.set(rowIndex, columnId);
      }
      expanded.set(next);
    },
    /** The panel heights, set by the drag of a panel's handle (`useTableColumnSizing`). */
    setHeights(update: Map<number, number> | ((prev: Map<number, number>) => Map<number, number>)) {
      heights.set(typeof update === 'function' ? update(new Map(heights.peek())) : update);
    }
  };
}

export type JsonExpansion = ReturnType<typeof createJsonExpansion>;
