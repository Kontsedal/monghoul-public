/**
 * The SQLite rows' menus: ClickHouse's (`sidebar.clickhouseMenu.ts`) without a database level, from
 * the one registry through the one `ActionMenu` (rechecking the target at the click); status rows
 * use `catalogStatus`. Tables and views lead with Browse (indexes and triggers have no rows).
 * Objects and pins have Pin or Unpin; tables Rename and Clear All Rows; every object Drop, last.
 * Read-only profiles still show these, and the prepare refuses with a toast. Tables and views have
 * Export Table, the root Export Database; a table's tree row leads with Import into Table and
 * Generate Data (not on pins). Tables, views and their pins have Schema; the root has the Database
 * Map.
 */
import type { ActionMenu, ActionMenuSection } from '@renderer/workspace/providers/actionMenu';
import { dropLabel } from '@shared/providers/sql/sqlTreeAction';
import { sqlitePinId } from '@shared/providers/sqlite/sqliteNavigation';
import type { ContextMenuTarget, SqliteMenuTarget } from '../sidebar.targets';
import type { SidebarTargetKind } from './sidebar.actions';
import {
  connectionRow,
  exportDatabaseRow,
  type PostgresqlMenuInputs
} from './sidebar.postgresqlMenu';
import {
  copyAsRow,
  createTableRow,
  maintenanceRow,
  tableStructureRows
} from './sidebar.tableDesignRows';

type Of<K extends SqliteMenuTarget['type']> = Extract<SqliteMenuTarget, { type: K }>;

/** What a SQLite menu row does; `sidebar.sqliteMenuActions.ts` implements it. */
export interface SqliteMenuActions {
  editProfile(target: Of<'sqliteRoot'>): void;
  deleteProfile(target: Of<'sqliteRoot'>): void;
  /** The file's listing: the same handler as F5. */
  refresh(target: Of<'sqliteRoot' | 'sqliteObject'>): void;
  copyIdentifier(target: Of<'sqliteObject' | 'sqlitePin'>): void;
  /** The object's CREATE text to the clipboard, as the file keeps it. */
  copyDdl(target: Of<'sqliteObject' | 'sqlitePin'>): void;
  /** A table's or view's SELECT draft (`SELECT * FROM "name" LIMIT 100`). */
  browse(target: Of<'sqliteObject' | 'sqlitePin'>): void;
  openDetails(target: Of<'sqliteObject' | 'sqlitePin'>): void;
  pin(target: Of<'sqliteObject'>): void;
  unpin(target: Of<'sqliteObject' | 'sqlitePin'>): void;
  /** A pin's row in the tree: the root opens and the row has the focus. */
  reveal(target: Of<'sqlitePin'>): void;
  /** A table's Clear All Rows: MongoDB's confirm with the statement. */
  truncate(target: Of<'sqliteObject'>): void;
  /** An object's Drop: MongoDB's confirm with the statement. */
  dropObject(target: Of<'sqliteObject'>): void;
  /** A table's Rename: MongoDB's rename window. */
  rename(target: Of<'sqliteObject'>): void;
  /** A table's or view's export window, MongoDB's Export Collection. */
  exportTable(target: Of<'sqliteObject' | 'sqlitePin'>): void;
  /** The file's export window, MongoDB's Export Database. */
  exportDatabase(target: Of<'sqliteRoot'>): void;
  /** The file's Database Map tab. */
  openDatabaseMap(target: Of<'sqliteRoot'>): void;
  /** A table's import window, MongoDB's Import into Collection. */
  importTable(target: Of<'sqliteObject'>): void;
  /** A table's Generate Data window, MongoDB's. */
  generateData(target: Of<'sqliteObject'>): void;
  /** A table's or view's Schema Analysis, MongoDB's Schema window. */
  openSchema(target: Of<'sqliteObject' | 'sqlitePin'>): void;
}

const SQLITE_KINDS: ReadonlySet<string> = new Set(['sqliteRoot', 'sqliteObject', 'sqlitePin']);

export function isSqliteTarget(target: ContextMenuTarget): target is SqliteMenuTarget {
  return SQLITE_KINDS.has(target.type);
}

/** Browse when the object has rows, then Open Details. */
const inspectRows = (
  menu: ActionMenu<SidebarTargetKind, ContextMenuTarget>,
  target: Of<'sqliteObject' | 'sqlitePin'>
) => {
  const { kind } = target.locator;
  return [
    ...(kind === 'table' || kind === 'view'
      ? [menu.row('catalog.browse', target, { rowId: 'browse' })]
      : []),
    menu.row('catalog.openDetails', target, { rowId: 'details' })
  ];
};

/**
 * Import into Table and Generate Data of a table's tree row and Export Table of a table or a
 * view, as the other engines'; none for an index or a trigger.
 */
const exportSection = (
  menu: ActionMenu<SidebarTargetKind, ContextMenuTarget>,
  target: Of<'sqliteObject' | 'sqlitePin'>
): ActionMenuSection[] => {
  const { kind } = target.locator;
  const imports =
    target.type === 'sqliteObject' && kind === 'table'
      ? [
          menu.row('sql.table.import', target, { rowId: 'import-table' }),
          menu.row('sql.table.generate', target, { rowId: 'generate-data' })
        ]
      : [];
  return kind === 'table' || kind === 'view'
    ? [
        {
          id: 'data-operations',
          items: [...imports, menu.row('sql.table.export', target, { rowId: 'export-table' })]
        },
        {
          id: 'analysis',
          items: [menu.row('sql.table.schema', target, { rowId: 'analyze-schema' })]
        }
      ]
    : [];
};

/**
 * The menu of a SQLite row, in the shared section order: inspect, copy and pin, catalog,
 * settings.
 */
export function sqliteMenuSections(
  menu: ActionMenu<SidebarTargetKind, ContextMenuTarget>,
  target: SqliteMenuTarget,
  inputs: PostgresqlMenuInputs
): ActionMenuSection[] {
  const refresh = (label: string) =>
    menu.row('catalog.refresh', target, { rowId: 'refresh', label, shortcut: 'F5' });
  const copyRows = (t: Of<'sqliteObject' | 'sqlitePin'>) => [
    menu.row('catalog.copyIdentifier', t, { rowId: 'copy-name', label: 'Copy Name' }),
    menu.row('catalog.copyDdl', t, { rowId: 'copy-ddl' })
  ];
  switch (target.type) {
    case 'sqliteRoot':
      return [
        // Connect or Disconnect first, with Refresh, as on a MongoDB connection.
        {
          id: 'catalog',
          items: [
            connectionRow(menu, target, inputs),
            createTableRow(menu, target),
            refresh('Refresh Objects'),
            menu.row('catalog.refreshAll', target, { rowId: 'refresh-all', shortcut: 'Shift+F5' })
          ]
        },
        {
          id: 'data-operations',
          items: [exportDatabaseRow(menu, target)]
        },
        // The same section as the other engines' map.
        {
          id: 'analysis',
          items: [menu.row('databaseMap.open', target, { rowId: 'database-map' })]
        },
        {
          id: 'settings',
          items: [menu.row('profile.edit', target, { rowId: 'edit' })]
        },
        { id: 'destructive', items: [menu.row('profile.delete', target, { rowId: 'delete' })] }
      ];
    case 'sqliteObject': {
      const pinned = inputs.pinIds.has(sqlitePinId(target.connectionId, target.locator));
      const pinRow = pinned
        ? menu.row('pins.unpin', target, { rowId: 'unpin' })
        : menu.row('pins.pin', target, { rowId: 'pin' });
      const { kind } = target.locator;
      return [
        { id: 'inspect', items: inspectRows(menu, target) },
        ...exportSection(menu, target),
        {
          id: 'copy',
          items: [
            ...copyRows(target),
            ...(kind === 'table' || kind === 'view'
              ? [copyAsRow(menu, target, kind === 'table')]
              : []),
            pinRow
          ]
        },
        {
          id: 'catalog',
          items: [
            refresh('Refresh Objects'),
            ...(kind === 'table' ? [maintenanceRow(menu, target, 'sqlite')] : [])
          ]
        },
        // A table's dialogs, then Rename: SQLite renames a table only.
        ...(kind === 'table'
          ? [
              {
                id: 'settings',
                items: [
                  menu.row('catalog.rename', target, { rowId: 'rename' }),
                  ...tableStructureRows(menu, target, {
                    table: true,
                    index: target.virtualTable !== true,
                    column: target.virtualTable !== true
                  })
                ]
              }
            ]
          : []),
        {
          id: 'destructive',
          items: [
            ...(kind === 'table'
              ? [menu.row('catalog.truncate', target, { rowId: 'clear-rows' })]
              : []),
            menu.row('catalog.drop', target, { rowId: 'drop', label: dropLabel(kind) })
          ]
        }
      ];
    }
    case 'sqlitePin':
      return [
        { id: 'inspect', items: inspectRows(menu, target) },
        ...exportSection(menu, target),
        {
          id: 'copy',
          items: [...copyRows(target), menu.row('pins.unpin', target, { rowId: 'unpin' })]
        },
        ...(inputs.canReveal
          ? [{ id: 'reveal', items: [menu.row('pins.revealInTree', target, { rowId: 'reveal' })] }]
          : [])
      ];
  }
}
