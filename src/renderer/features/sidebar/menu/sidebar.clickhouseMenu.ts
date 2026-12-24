/**
 * The ClickHouse rows' menus: PostgreSQL's menus (`sidebar.postgresqlMenu.ts`) for a tree with no
 * schema level. The rows come from the sidebar's one registry and dispatch through its one
 * `ActionMenu`, so a row rechecks its captured target at the click. A status row's menu is every
 * SQL engine's (`catalogStatus`). Every object can be browsed, so Browse is first on each.
 */
import type { ActionMenu, ActionMenuSection } from '@renderer/workspace/providers/actionMenu';
import { clickhousePinId } from '@shared/providers/clickhouse/clickhouseNavigation';
import { isClickhouseSystemDatabase } from '@shared/providers/clickhouse/clickhouseTreeAction';
import { dropLabel } from '@shared/providers/sql/sqlTreeAction';
import { isKeylessEngine } from '@shared/providers/sql/tableDesign/clickhouseDesign';
import type { ClickhouseMenuTarget, ContextMenuTarget } from '../sidebar.targets';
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

type Of<K extends ClickhouseMenuTarget['type']> = Extract<ClickhouseMenuTarget, { type: K }>;

/** What a ClickHouse menu row does; `sidebar.clickhouseMenuActions.ts` implements it. */
export interface ClickhouseMenuActions {
  editProfile(target: Of<'clickhouseRoot'>): void;
  deleteProfile(target: Of<'clickhouseRoot'>): void;
  /** The connection's Cluster Monitor tab, as PostgreSQL's root row opens one. */
  openClusterMonitor(target: Of<'clickhouseRoot'>): void;
  /** The listing behind the row: the same handler as F5. */
  refresh(target: Of<'clickhouseRoot' | 'clickhouseDatabase' | 'clickhouseObject'>): void;
  copyIdentifier(target: Of<'clickhouseDatabase' | 'clickhouseObject' | 'clickhousePin'>): void;
  openDatabaseMap(target: Of<'clickhouseDatabase'>): void;
  openDetails(target: Of<'clickhouseObject' | 'clickhousePin'>): void;
  /** The object's CREATE text to the clipboard. */
  copyDdl(target: Of<'clickhouseObject' | 'clickhousePin'>): void;
  /** The object's SELECT draft, opened or reused. */
  browse(target: Of<'clickhouseObject' | 'clickhousePin'>): void;
  pin(target: Of<'clickhouseObject'>): void;
  importTable(target: Of<'clickhouseObject'>): void;
  /** A table's Generate Data window, MongoDB's. */
  generateData(target: Of<'clickhouseObject'>): void;
  /** A table's or view's export window, MongoDB's Export Collection. */
  exportTable(target: Of<'clickhouseObject' | 'clickhousePin'>): void;
  /** The database's export window, MongoDB's Export Database. */
  exportDatabase(target: Of<'clickhouseDatabase'>): void;
  /** A table's or view's Schema Analysis, MongoDB's Schema window. */
  openSchema(target: Of<'clickhouseObject' | 'clickhousePin'>): void;
  unpin(target: Of<'clickhouseObject' | 'clickhousePin'>): void;
  reveal(target: Of<'clickhousePin'>): void;
  /** A table's Clear All Rows: MongoDB's confirm with the statement. */
  truncate(target: Of<'clickhouseObject'>): void;
  /** An object's Drop, and an empty database's. */
  dropObject(target: Of<'clickhouseObject' | 'clickhouseDatabase'>): void;
  /** An object's or a database's Rename: MongoDB's rename window. */
  rename(target: Of<'clickhouseObject' | 'clickhouseDatabase'>): void;
}

const CLICKHOUSE_KINDS: ReadonlySet<string> = new Set([
  'clickhouseRoot',
  'clickhouseDatabase',
  'clickhouseObject',
  'clickhousePin'
]);

export function isClickhouseTarget(target: ContextMenuTarget): target is ClickhouseMenuTarget {
  return CLICKHOUSE_KINDS.has(target.type);
}

/**
 * Whether a ClickHouse table is of the MergeTree family, which takes a skip index and OPTIMIZE. A
 * target whose listing said no engine is taken as one: the server answers for it.
 */
function takesKeys(target: Of<'clickhouseObject'>): boolean {
  return target.engine === undefined || !isKeylessEngine(target.engine);
}

/** Browse, then Open Details: an object's inspect rows. */
const inspectRows = (
  menu: ActionMenu<SidebarTargetKind, ContextMenuTarget>,
  target: Of<'clickhouseObject' | 'clickhousePin'>
) => [
  menu.row('catalog.browse', target, { rowId: 'browse' }),
  menu.row('catalog.openDetails', target, { rowId: 'details' })
];

/**
 * The Export Table and Schema sections of an object or a pin; none for a
 * dictionary, whose rows come from its source, and none for a database pin.
 */
function exportTableSection(
  menu: ActionMenu<SidebarTargetKind, ContextMenuTarget>,
  target: Of<'clickhouseObject' | 'clickhousePin'>
): ActionMenuSection[] {
  const { kind } = target.locator;
  // Import into a table of a tree row, as PostgreSQL's; none in a system database.
  const imports =
    target.type === 'clickhouseObject' &&
    kind === 'table' &&
    !isClickhouseSystemDatabase(target.locator.database)
      ? [
          menu.row('sql.table.import', target, { rowId: 'import-table' }),
          // Tables only, never a view or a materialized view.
          menu.row('sql.table.generate', target, { rowId: 'generate-data' })
        ]
      : [];
  return kind === 'database' || kind === 'dictionary'
    ? []
    : [
        {
          id: 'data-operations',
          items: [...imports, menu.row('sql.table.export', target, { rowId: 'export-table' })]
        },
        {
          id: 'analysis',
          items: [menu.row('sql.table.schema', target, { rowId: 'analyze-schema' })]
        }
      ];
}

/**
 * The destructive section of an object or a database, last as MongoDB's: a table
 * has Clear All Rows and Drop Table; a view, a materialized view and a dictionary their Drop; a
 * database Drop Database, which the sidecar refuses unless the database is empty. None
 * in a system database. A read-only profile shows the rows, and the prepare refuses with a toast,
 * as PostgreSQL's.
 */
function destructiveSection(
  menu: ActionMenu<SidebarTargetKind, ContextMenuTarget>,
  target: Of<'clickhouseObject' | 'clickhouseDatabase'>
): ActionMenuSection[] {
  const { locator } = target;
  if (isClickhouseSystemDatabase(locator.database)) return [];
  return [
    {
      id: 'destructive',
      items: [
        ...(locator.kind === 'table'
          ? [menu.row('catalog.truncate', target, { rowId: 'clear-rows' })]
          : []),
        menu.row('catalog.drop', target, { rowId: 'drop', label: dropLabel(locator.kind) })
      ]
    }
  ];
}

/**
 * The structure section of a database or an object, before the destructive one as MongoDB's
 * settings: the table dialogs' rows, then Rename. A database has Create Table, a
 * table Add Column, Create Index and Create Table Like This. None in a system database.
 */
function structureSection(
  menu: ActionMenu<SidebarTargetKind, ContextMenuTarget>,
  target: Of<'clickhouseDatabase' | 'clickhouseObject'>
): ActionMenuSection[] {
  const { locator } = target;
  if (isClickhouseSystemDatabase(locator.database)) return [];
  const design =
    locator.kind === 'database'
      ? [createTableRow(menu, target)]
      : locator.kind === 'table'
        ? tableStructureRows(menu, target, {
            table: true,
            // A skip index is a MergeTree index: other engines refuse ADD INDEX.
            index: target.type === 'clickhouseObject' && takesKeys(target)
          })
        : [];
  return [
    {
      id: 'settings',
      items:
        locator.kind === 'database'
          ? [...design, menu.row('catalog.rename', target, { rowId: 'rename' })]
          : [menu.row('catalog.rename', target, { rowId: 'rename' }), ...design]
    }
  ];
}

/** The menu of a ClickHouse row, in the order inspect, copy and pin, catalog, settings. */
export function clickhouseMenuSections(
  menu: ActionMenu<SidebarTargetKind, ContextMenuTarget>,
  target: ClickhouseMenuTarget,
  inputs: PostgresqlMenuInputs
): ActionMenuSection[] {
  const refresh = (label: string) =>
    menu.row('catalog.refresh', target, { rowId: 'refresh', label, shortcut: 'F5' });
  switch (target.type) {
    case 'clickhouseRoot':
      return [
        {
          id: 'catalog',
          // The Cluster Monitor beside Refresh, as on PostgreSQL's root row.
          items: [
            connectionRow(menu, target, inputs),
            refresh('Refresh Databases'),
            menu.row('catalog.refreshAll', target, { rowId: 'refresh-all', shortcut: 'Shift+F5' }),
            menu.row('clusterMonitor.open', target, { rowId: 'cluster-monitor' })
          ]
        },
        {
          id: 'settings',
          items: [menu.row('profile.edit', target, { rowId: 'edit' })]
        },
        { id: 'destructive', items: [menu.row('profile.delete', target, { rowId: 'delete' })] }
      ];
    case 'clickhouseDatabase':
      return [
        { id: 'catalog', items: [refresh('Refresh Tables and Views')] },
        // MongoDB's database menu has its export in this section.
        {
          id: 'data-operations',
          items: [exportDatabaseRow(menu, target)]
        },
        // PostgreSQL's and MongoDB's database menus have the map in this section.
        {
          id: 'analysis',
          items: [menu.row('databaseMap.open', target, { rowId: 'database-map' })]
        },
        {
          id: 'copy',
          items: [
            menu.row('catalog.copyIdentifier', target, { rowId: 'copy-name', label: 'Copy Name' })
          ]
        },
        ...structureSection(menu, target),
        ...destructiveSection(menu, target)
      ];
    case 'clickhouseObject': {
      const pinned = inputs.pinIds.has(clickhousePinId(target.connectionId, target.locator));
      const pinRow = pinned
        ? menu.row('pins.unpin', target, { rowId: 'unpin' })
        : menu.row('pins.pin', target, { rowId: 'pin' });
      return [
        { id: 'inspect', items: inspectRows(menu, target) },
        ...exportTableSection(menu, target),
        {
          id: 'copy',
          items: [
            menu.row('catalog.copyIdentifier', target, {
              rowId: 'copy-name',
              label: 'Copy Qualified Name'
            }),
            menu.row('catalog.copyDdl', target, { rowId: 'copy-ddl' }),
            ...(target.locator.kind === 'dictionary'
              ? []
              : [copyAsRow(menu, target, target.locator.kind === 'table')]),
            pinRow
          ]
        },
        {
          id: 'catalog',
          items: [
            refresh('Refresh Metadata'),
            // OPTIMIZE on a MergeTree table outside a system database.
            ...(target.locator.kind === 'table' &&
            takesKeys(target) &&
            !isClickhouseSystemDatabase(target.locator.database)
              ? [maintenanceRow(menu, target, 'clickhouse')]
              : [])
          ]
        },
        ...structureSection(menu, target),
        ...destructiveSection(menu, target)
      ];
    }
    case 'clickhousePin':
      return [
        ...(target.locator.kind === 'database'
          ? []
          : [{ id: 'inspect', items: inspectRows(menu, target) }]),
        ...exportTableSection(menu, target),
        {
          id: 'copy',
          items: [
            menu.row('catalog.copyIdentifier', target, {
              rowId: 'copy-name',
              label: 'Copy Identifier'
            }),
            menu.row('catalog.copyDdl', target, { rowId: 'copy-ddl' }),
            menu.row('pins.unpin', target, { rowId: 'unpin' })
          ]
        },
        ...(inputs.canReveal
          ? [{ id: 'reveal', items: [menu.row('pins.revealInTree', target, { rowId: 'reveal' })] }]
          : [])
      ];
  }
}
