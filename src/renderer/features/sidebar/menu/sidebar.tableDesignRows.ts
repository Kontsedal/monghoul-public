/**
 * The rows of the SQL table dialogs in the three engines' menus. The menus hold no Create drafts,
 * because a menu full of templates distracts, so each row here is one the user looks for at that
 * place: Create Table where a table goes, and on a table its structure rows and one Maintenance
 * submenu.
 */
import type { ActionMenu, ActionMenuRow } from '@renderer/workspace/providers/actionMenu';
import type { ContextMenuTarget } from '../sidebar.targets';
import type { SidebarTargetKind } from './sidebar.actions';
import type { MaintenanceVerb } from './sidebar.tableDesignMenu';

type Menu = ActionMenu<SidebarTargetKind, ContextMenuTarget>;

/** Create Table, where a new table goes. */
export function createTableRow(menu: Menu, target: ContextMenuTarget): ActionMenuRow {
  return menu.row('sql.table.create', target, { rowId: 'create-table' });
}

/**
 * A table's structure rows, in one New submenu after Rename: Column, Index and Table Like This.
 * They are rare beside Browse and the copies, so they cost one row here, as Copy as and
 * Maintenance do, and stay out of the way of the daily rows. A materialized view takes an index
 * only, as a plain Create Index row; `index: false` leaves the index out (a ClickHouse table that
 * is not of the MergeTree family). `column: false` leaves Column out (a SQLite virtual table, which
 * SQLite does not alter; Table Like This makes a plain table with its columns). With no Column and
 * no Index, the one row left is a plain Create Table Like This row, because a submenu of one row
 * costs a step and shows nothing.
 */
export function tableStructureRows(
  menu: Menu,
  target: ContextMenuTarget,
  options: { table: boolean; index: boolean; column?: boolean }
): ActionMenuRow[] {
  if (!options.table) {
    return options.index
      ? [menu.row('sql.table.createIndex', target, { rowId: 'create-index' })]
      : [];
  }
  if (options.column === false && !options.index) {
    return [menu.row('sql.table.createLike', target, { rowId: 'create-table-like' })];
  }
  return [
    {
      id: 'new',
      label: 'New',
      children: [
        ...(options.column === false
          ? []
          : [menu.row('sql.table.addColumn', target, { rowId: 'add-column', label: 'Column' })]),
        ...(options.index
          ? [menu.row('sql.table.createIndex', target, { rowId: 'create-index', label: 'Index' })]
          : []),
        menu.row('sql.table.createLike', target, {
          rowId: 'create-table-like',
          label: 'Table Like This'
        })
      ]
    }
  ];
}

/**
 * A relation's Copy as rows: a submenu of SELECT, INSERT and UPDATE on a table, and one
 * Copy as SELECT row on a view, which takes no write.
 */
export function copyAsRow(menu: Menu, target: ContextMenuTarget, table: boolean): ActionMenuRow {
  if (!table) {
    return menu.row('sql.table.copyAs', target, {
      rowId: 'copy-as-select',
      label: 'Copy as SELECT',
      arg: 'select'
    });
  }
  return {
    id: 'copy-as',
    label: 'Copy as',
    children: (['select', 'insert', 'update'] as const).map((verb) =>
      menu.row('sql.table.copyAs', target, {
        rowId: `copy-as-${verb}`,
        label: verb.toUpperCase(),
        arg: verb
      })
    )
  };
}

/** The commands of each engine's Maintenance submenu, with their labels and notes. */
const MAINTENANCE_ROWS: Record<
  'postgresql' | 'clickhouse' | 'sqlite',
  ReadonlyArray<{ verb: MaintenanceVerb; label: string; hint?: string }>
> = {
  postgresql: [
    { verb: 'analyze', label: 'Analyze' },
    { verb: 'vacuum', label: 'Vacuum' },
    { verb: 'vacuum-analyze', label: 'Vacuum and Analyze' }
  ],
  clickhouse: [
    { verb: 'optimize', label: 'Optimize' },
    { verb: 'optimize-final', label: 'Optimize FINAL', hint: 'Merges every part' },
    { verb: 'optimize-deduplicate', label: 'Optimize FINAL and Deduplicate', hint: 'Asks first' }
  ],
  sqlite: [{ verb: 'analyze', label: 'Analyze' }]
};

/**
 * A table's Maintenance submenu. SQLite has one command, so it shows as a plain Analyze row with
 * no submenu.
 */
export function maintenanceRow(
  menu: Menu,
  target: ContextMenuTarget,
  engine: 'postgresql' | 'clickhouse' | 'sqlite'
): ActionMenuRow {
  const rows = MAINTENANCE_ROWS[engine].map(({ verb, label, hint }) =>
    menu.row('sql.table.maintenance', target, {
      rowId: `maintenance-${verb}`,
      label,
      arg: verb,
      ...(hint ? { hint } : {})
    })
  );
  const [only] = rows;
  if (rows.length === 1 && only) return only;
  return { id: 'maintenance', label: 'Maintenance', children: rows };
}
