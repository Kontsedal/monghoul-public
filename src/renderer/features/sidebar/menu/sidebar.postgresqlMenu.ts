/**
 * The PostgreSQL rows' menus. The rows come from the sidebar's one registry (`sidebar.actions.ts`)
 * and dispatch through its one `ActionMenu`, so a row rechecks its captured target at the click.
 *
 * Open, then Inspect, then Copy and pin, then the catalog controls, then the profile's
 * destructive row. A Refresh names its scope and carries F5, which calls the same handler.
 */
import type {
  ActionMenu,
  ActionMenuRow,
  ActionMenuSection
} from '@renderer/workspace/providers/actionMenu';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import { postgresqlLocatorKey } from '@shared/providers/postgresql/postgresqlNavigation';
import { dropLabel, isSystemSchema } from '@shared/providers/sql/sqlTreeAction';
import { sha256Hex } from '@shared/sha256';
import type { ContextMenuTarget, PostgresqlMenuTarget } from '../sidebar.targets';
import type { SidebarTargetKind } from './sidebar.actions';
import {
  copyAsRow,
  createTableRow,
  maintenanceRow,
  tableStructureRows
} from './sidebar.tableDesignRows';

type Of<K extends PostgresqlMenuTarget['type']> = Extract<PostgresqlMenuTarget, { type: K }>;

/** What a PostgreSQL menu row does; `sidebar.postgresqlMenuActions.ts` implements it. */
export interface PostgresqlMenuActions {
  editProfile(target: Of<'postgresqlRoot'>): void;
  deleteProfile(target: Of<'postgresqlRoot'>): void;
  /** The connection's Cluster Monitor tab. */
  openClusterMonitor(target: Of<'postgresqlRoot'>): void;
  /** The listing behind the row: the same handler as F5. */
  refresh(
    target: Of<
      | 'postgresqlRoot'
      | 'postgresqlDatabase'
      | 'postgresqlSchema'
      | 'postgresqlGroup'
      | 'postgresqlObject'
    >
  ): void;
  copyIdentifier(
    target: Of<'postgresqlDatabase' | 'postgresqlSchema' | 'postgresqlObject' | 'postgresqlPin'>
  ): void;
  openDetails(target: Of<'postgresqlObject' | 'postgresqlPin'>): void;
  /** A relation's CREATE text to the clipboard. */
  copyDdl(target: Of<'postgresqlObject' | 'postgresqlPin'>): void;
  /** The database's map from its catalog. */
  openDatabaseMap(target: Of<'postgresqlDatabase'>): void;
  /** A relation's SELECT draft, opened or reused. */
  browse(target: Of<'postgresqlObject' | 'postgresqlPin'>): void;
  pin(target: Of<'postgresqlObject'>): void;
  unpin(target: Of<'postgresqlObject' | 'postgresqlPin'>): void;
  /** A relation's export window, MongoDB's Export Collection. */
  exportTable(target: Of<'postgresqlObject' | 'postgresqlPin'>): void;
  /** A table's import window, MongoDB's Import Collection. */
  importTable(target: Of<'postgresqlObject'>): void;
  /** A table's Generate Data window, MongoDB's. */
  generateData(target: Of<'postgresqlObject'>): void;
  /** The database's export window, MongoDB's Export Database. */
  exportDatabase(target: Of<'postgresqlDatabase'>): void;
  /** A relation's Schema Analysis, MongoDB's Schema window. */
  openSchema(target: Of<'postgresqlObject' | 'postgresqlPin'>): void;
  /** A table's Clear All Rows: TRUNCATE after MongoDB's confirm. */
  truncate(target: Of<'postgresqlObject'>): void;
  /** Drop of a table, a view, a materialized view or a schema. */
  dropObject(target: Of<'postgresqlObject' | 'postgresqlSchema'>): void;
  /** Rename of the same four, in MongoDB's rename window. */
  rename(target: Of<'postgresqlObject' | 'postgresqlSchema'>): void;
  collapse(target: Of<'postgresqlGroup'>): void;
  runStatus(target: Of<'catalogStatus'>): void;
  reveal(target: Of<'postgresqlPin'>): void;
}

/** The facts a PostgreSQL menu's rows read when it opens. */
export interface PostgresqlMenuInputs {
  /** The pin IDs the pin list holds now. */
  pinIds: ReadonlySet<string>;
  /**
   * The pin's profile is in the tree, so Reveal can open its path. A dropped schema or a hidden
   * system schema leaves the path short of the row.
   */
  canReveal: boolean;
  /** A root's connection is open: its menu has Disconnect, else Connect. */
  isOnline?: boolean;
}

/** The note on a row that connects an offline connection first. */
export const CONNECTS_FIRST = 'Connects first';

/** A SQL root's Connect or Disconnect, first in its menu as on a MongoDB connection. */
export function connectionRow(
  menu: ActionMenu<SidebarTargetKind, ContextMenuTarget>,
  target: ContextMenuTarget,
  inputs: PostgresqlMenuInputs
): ActionMenuRow {
  return inputs.isOnline
    ? menu.row('profile.disconnect', target, { rowId: 'disconnect' })
    : menu.row('profile.connect', target, { rowId: 'connect' });
}

const POSTGRESQL_KINDS: ReadonlySet<string> = new Set([
  'postgresqlRoot',
  'postgresqlDatabase',
  'postgresqlSchema',
  'postgresqlGroup',
  'postgresqlObject',
  'postgresqlPin',
  'catalogStatus'
]);

export function isPostgresqlTarget(target: ContextMenuTarget): target is PostgresqlMenuTarget {
  return POSTGRESQL_KINDS.has(target.type);
}

/** A PostgreSQL pin's ID, as the sidecar makes it: `pp:` and the hash of the profile and the key. */
export function postgresqlPinIdOf(connectionId: string, locator: PostgresqlLocator): string {
  return `pp:${sha256Hex(JSON.stringify([connectionId, postgresqlLocatorKey(locator)]))}`;
}

/** A table, a view, a materialized view or a foreign table: what Browse opens. */
export const isRelation = (locator: PostgresqlLocator): boolean =>
  locator.kind === 'table' ||
  locator.kind === 'view' ||
  locator.kind === 'materialized-view' ||
  locator.kind === 'foreign-table';

const isRoutine = (locator: PostgresqlLocator) =>
  locator.kind === 'function' || locator.kind === 'procedure';

/**
 * The destructive section of an object or a schema, last as MongoDB's: a table has Clear
 * All Rows and Drop Table, a view and a materialized view their Drop, a schema Drop Schema. A
 * foreign table, a sequence, a type and a routine have none.
 */
function destructiveSection(
  menu: ActionMenu<SidebarTargetKind, ContextMenuTarget>,
  target: Of<'postgresqlObject' | 'postgresqlSchema'>
): ActionMenuSection[] {
  const { kind } = target.locator;
  if (kind !== 'table' && kind !== 'view' && kind !== 'materialized-view' && kind !== 'schema') {
    return [];
  }
  if (isSystemSchema(target.locator.schema)) return [];
  return [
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

/**
 * The structure section of a table or a schema, before the destructive one as MongoDB's settings:
 * the table dialogs' rows, then Rename. A schema has Create Table; a table Add
 * Column, Create Index and Create Table Like This; a materialized view Create Index; a view Rename
 * only. A foreign table, a sequence, a type and a routine have none.
 */
function structureSection(
  menu: ActionMenu<SidebarTargetKind, ContextMenuTarget>,
  target: Of<'postgresqlObject' | 'postgresqlSchema'>
): ActionMenuSection[] {
  const { kind } = target.locator;
  if (kind !== 'table' && kind !== 'view' && kind !== 'materialized-view' && kind !== 'schema') {
    return [];
  }
  // The sidecar refuses a system schema: the menu does not offer it.
  if (isSystemSchema(target.locator.schema)) return [];
  const design =
    kind === 'schema'
      ? [createTableRow(menu, target)]
      : kind === 'table' || kind === 'materialized-view'
        ? tableStructureRows(menu, target, { table: kind === 'table', index: true })
        : [];
  return [
    {
      id: 'settings',
      items:
        kind === 'schema'
          ? [...design, menu.row('catalog.rename', target, { rowId: 'rename' })]
          : [menu.row('catalog.rename', target, { rowId: 'rename' }), ...design]
    }
  ];
}

/**
 * The catalog section of an object: Refresh Metadata, and on a table or a materialized view the
 * Maintenance submenu, outside a system schema.
 */
function objectCatalogSection(
  menu: ActionMenu<SidebarTargetKind, ContextMenuTarget>,
  target: Of<'postgresqlObject'>,
  refresh: ActionMenuRow
): ActionMenuSection {
  const { kind } = target.locator;
  const maintained =
    (kind === 'table' || kind === 'materialized-view') && !isSystemSchema(target.locator.schema);
  return {
    id: 'catalog',
    items: [refresh, ...(maintained ? [maintenanceRow(menu, target, 'postgresql')] : [])]
  };
}

/** A SQL database's Export Database row, as MongoDB's. */
export function exportDatabaseRow(
  menu: ActionMenu<SidebarTargetKind, ContextMenuTarget>,
  target: ContextMenuTarget
) {
  return menu.row('sql.database.export', target, { rowId: 'export-database' });
}

/**
 * A relation's Import into Table (a table's tree row only, never in a system schema),
 * Export Table and Schema sections, in MongoDB's order; none for a sequence, a
 * type or a routine, which hold no rows.
 */
function exportTableSection(
  menu: ActionMenu<SidebarTargetKind, ContextMenuTarget>,
  target: Of<'postgresqlObject' | 'postgresqlPin'>
): ActionMenuSection[] {
  const importable =
    target.type === 'postgresqlObject' &&
    target.locator.kind === 'table' &&
    !isSystemSchema(target.locator.schema);
  return isRelation(target.locator)
    ? [
        {
          id: 'data-operations',
          items: [
            ...(importable && target.type === 'postgresqlObject'
              ? [
                  menu.row('sql.table.import', target, { rowId: 'import-table' }),
                  // The rule of Import into Table: a table of the tree, no system schema.
                  menu.row('sql.table.generate', target, { rowId: 'generate-data' })
                ]
              : []),
            menu.row('sql.table.export', target, { rowId: 'export-table' })
          ]
        },
        {
          id: 'analysis',
          items: [menu.row('sql.table.schema', target, { rowId: 'analyze-schema' })]
        }
      ]
    : [];
}

/** Copy DDL, on a relation only. */
function copyDdlRow(
  menu: Parameters<typeof postgresqlMenuSections>[0],
  target: Of<'postgresqlObject' | 'postgresqlPin'>
) {
  return isRelation(target.locator)
    ? [menu.row('catalog.copyDdl', target, { rowId: 'copy-ddl' })]
    : [];
}

export function postgresqlMenuSections(
  menu: ActionMenu<SidebarTargetKind, ContextMenuTarget>,
  target: PostgresqlMenuTarget,
  inputs: PostgresqlMenuInputs
): ActionMenuSection[] {
  const refresh = (label: string) =>
    menu.row('catalog.refresh', target, { rowId: 'refresh', label, shortcut: 'F5' });
  switch (target.type) {
    case 'postgresqlRoot':
      return [
        {
          id: 'catalog',
          // The Cluster Monitor beside Refresh, as on a MongoDB connection.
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
    case 'postgresqlDatabase':
      return [
        // MongoDB's database menu starts with its Refresh, then Create Table,
        // as its Create Collection.
        { id: 'catalog', items: [refresh('Refresh Schemas'), createTableRow(menu, target)] },
        // MongoDB's database menu has its export in this section.
        {
          id: 'data-operations',
          items: [exportDatabaseRow(menu, target)]
        },
        // MongoDB's database menu has the map in the same section.
        {
          id: 'analysis',
          items: [menu.row('databaseMap.open', target, { rowId: 'database-map' })]
        },
        {
          id: 'copy',
          items: [
            menu.row('catalog.copyIdentifier', target, { rowId: 'copy-name', label: 'Copy Name' })
          ]
        }
      ];
    case 'postgresqlSchema':
      return [
        {
          id: 'copy',
          items: [
            menu.row('catalog.copyIdentifier', target, {
              rowId: 'copy-name',
              label: 'Copy Qualified Name'
            })
          ]
        },
        { id: 'catalog', items: [refresh('Refresh Metadata')] },
        ...structureSection(menu, target),
        ...destructiveSection(menu, target)
      ];
    case 'postgresqlGroup':
      return [
        {
          id: 'catalog',
          items: [
            refresh(`Refresh ${target.label}`),
            menu.row('catalog.collapse', target, { rowId: 'collapse' })
          ]
        }
      ];
    case 'postgresqlObject': {
      const pinned = inputs.pinIds.has(postgresqlPinIdOf(target.connectionId, target.locator));
      const pinRow = pinned
        ? menu.row('pins.unpin', target, { rowId: 'unpin' })
        : menu.row('pins.pin', target, { rowId: 'pin' });
      return [
        {
          id: 'inspect',
          items: [
            ...(isRelation(target.locator)
              ? [menu.row('catalog.browse', target, { rowId: 'browse' })]
              : []),
            menu.row('catalog.openDetails', target, { rowId: 'details' })
          ]
        },
        ...exportTableSection(menu, target),
        {
          id: 'copy',
          items: [
            menu.row('catalog.copyIdentifier', target, {
              rowId: 'copy-name',
              label: isRoutine(target.locator) ? 'Copy Signature' : 'Copy Qualified Name'
            }),
            ...copyDdlRow(menu, target),
            ...(isRelation(target.locator)
              ? [copyAsRow(menu, target, target.locator.kind === 'table')]
              : []),
            pinRow
          ]
        },
        objectCatalogSection(menu, target, refresh('Refresh Metadata')),
        ...structureSection(menu, target),
        ...destructiveSection(menu, target)
      ];
    }
    case 'postgresqlPin':
      return [
        {
          id: 'inspect',
          items: [
            ...(isRelation(target.locator)
              ? [menu.row('catalog.browse', target, { rowId: 'browse' })]
              : []),
            menu.row('catalog.openDetails', target, { rowId: 'details' })
          ]
        },
        ...exportTableSection(menu, target),
        {
          id: 'copy',
          items: [
            menu.row('catalog.copyIdentifier', target, {
              rowId: 'copy-name',
              label: 'Copy Identifier'
            }),
            ...copyDdlRow(menu, target),
            menu.row('pins.unpin', target, { rowId: 'unpin' })
          ]
        },
        ...(inputs.canReveal
          ? [{ id: 'reveal', items: [menu.row('pins.revealInTree', target, { rowId: 'reveal' })] }]
          : [])
      ];
    case 'catalogStatus':
      return [
        {
          id: 'catalog',
          items: [
            target.action === 'retry'
              ? menu.row('catalog.retry', target, { rowId: 'retry' })
              : menu.row('catalog.loadMore', target, { rowId: 'load-more' })
          ]
        }
      ];
  }
}
