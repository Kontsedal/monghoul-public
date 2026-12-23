/**
 * The handlers of the catalog actions and the SQL tree's actions:
 * Refresh, the copies, Browse, Details, the table tools, Create, Drop, Copy DDL and
 * the status rows. Each dispatches a target to its engine's actions.
 */

import type { ActionHandlers } from '@renderer/workspace/providers/actionMenu';
import type { CopyVerb } from '@shared/providers/sql/tableDesign/copyStatements';
import type {
  CollectionMenuTarget,
  ConnectionMenuTarget,
  ContextMenuTarget,
  DatabaseMenuTarget,
  IndexesMenuTarget
} from '../sidebar.types';
import type { SidebarTargetKind } from './sidebar.actions';
import type { ClickhouseMenuActions } from './sidebar.clickhouseMenu';
import type { PostgresqlMenuActions } from './sidebar.postgresqlMenu';
import type { RedisMenuActions } from './sidebar.redisMenu';
import type { SqliteMenuActions } from './sidebar.sqliteMenu';
import type {
  MaintenanceVerb,
  TableDesignMenuActions,
  TableMenuTarget
} from './sidebar.tableDesignMenu';

type Narrow<K extends SidebarTargetKind> = Extract<ContextMenuTarget, { type: K }>;

/**
 * A handler for one target kind. The dispatch refuses a target of a kind the descriptor does not
 * name, and each ID `on` serves names one kind, so `on` only narrows; `kind` says which.
 */
export function on<K extends SidebarTargetKind>(
  _kind: K,
  run: (target: Narrow<K>, arg?: unknown) => unknown
): (target: ContextMenuTarget, arg?: unknown) => unknown {
  return (target, arg) => run(target as Narrow<K>, arg);
}

/** The actions these handlers call: `ContextMenuActions` has them all. */
export interface CatalogHandlerActions {
  refreshConnection(target: ConnectionMenuTarget): void;
  refreshAll(target: { connectionId: string }): void;
  refreshDatabase(target: DatabaseMenuTarget): void;
  refreshIndexes(target: IndexesMenuTarget): void;
  copyName(target: DatabaseMenuTarget | CollectionMenuTarget): void;
  postgresql: PostgresqlMenuActions;
  clickhouse: ClickhouseMenuActions;
  sqlite: SqliteMenuActions;
  redis: RedisMenuActions;
  /** The SQL table dialogs' rows, one set for the three engines. */
  tableDesign: TableDesignMenuActions;
  /** The tree's Hide and Show Again of a database, collection, schema, table or view. */
  changeVisibility(target: ContextMenuTarget, action: 'hide' | 'show'): void;
}

/** A table row of a SQL tree, which the table dialogs' rows take. */
const isTableRow = (t: ContextMenuTarget): t is TableMenuTarget =>
  t.type === 'postgresqlObject' || t.type === 'clickhouseObject' || t.type === 'sqliteObject';

export function catalogActionHandlers(a: CatalogHandlerActions) {
  return {
    'catalog.refreshAll': (t) => a.refreshAll(t as { connectionId: string }),
    'catalog.refresh': (t) => {
      if (t.type === 'connection') return a.refreshConnection(t);
      if (t.type === 'database') return a.refreshDatabase(t);
      if (t.type === 'indexes') return a.refreshIndexes(t);
      if (
        t.type === 'postgresqlRoot' ||
        t.type === 'postgresqlDatabase' ||
        t.type === 'postgresqlSchema' ||
        t.type === 'postgresqlGroup' ||
        t.type === 'postgresqlObject'
      ) {
        return a.postgresql.refresh(t);
      }
      if (
        t.type === 'clickhouseRoot' ||
        t.type === 'clickhouseDatabase' ||
        t.type === 'clickhouseObject'
      ) {
        return a.clickhouse.refresh(t);
      }
      if (t.type === 'sqliteRoot' || t.type === 'sqliteObject') return a.sqlite.refresh(t);
      if (t.type === 'redisRoot' || t.type === 'redisDatabase') return a.redis.refresh(t);
      return undefined;
    },
    'catalog.copyIdentifier': (t) => {
      if (t.type === 'database' || t.type === 'collection') return a.copyName(t);
      if (
        t.type === 'postgresqlDatabase' ||
        t.type === 'postgresqlSchema' ||
        t.type === 'postgresqlObject' ||
        t.type === 'postgresqlPin'
      ) {
        return a.postgresql.copyIdentifier(t);
      }
      if (
        t.type === 'clickhouseDatabase' ||
        t.type === 'clickhouseObject' ||
        t.type === 'clickhousePin'
      ) {
        return a.clickhouse.copyIdentifier(t);
      }
      if (t.type === 'sqliteObject' || t.type === 'sqlitePin') return a.sqlite.copyIdentifier(t);
      if (t.type === 'redisDatabase' || t.type === 'redisPin') return a.redis.copyIdentifier(t);
      return undefined;
    },
    'catalog.copyDdl': (t) => {
      if (t.type === 'postgresqlObject' || t.type === 'postgresqlPin')
        return a.postgresql.copyDdl(t);
      if (t.type === 'clickhouseObject' || t.type === 'clickhousePin')
        return a.clickhouse.copyDdl(t);
      if (t.type === 'sqliteObject' || t.type === 'sqlitePin') return a.sqlite.copyDdl(t);
      return undefined;
    },
    'catalog.browse': (t) => {
      if (t.type === 'postgresqlObject' || t.type === 'postgresqlPin')
        return a.postgresql.browse(t);
      if (t.type === 'clickhouseObject' || t.type === 'clickhousePin')
        return a.clickhouse.browse(t);
      if (t.type === 'sqliteObject' || t.type === 'sqlitePin') return a.sqlite.browse(t);
      return undefined;
    },
    'catalog.openDetails': (t) => {
      if (t.type === 'postgresqlObject' || t.type === 'postgresqlPin') {
        return a.postgresql.openDetails(t);
      }
      if (t.type === 'clickhouseObject' || t.type === 'clickhousePin') {
        return a.clickhouse.openDetails(t);
      }
      if (t.type === 'sqliteObject' || t.type === 'sqlitePin') return a.sqlite.openDetails(t);
      return undefined;
    },
    'sql.table.import': (t) => {
      if (t.type === 'postgresqlObject') return a.postgresql.importTable(t);
      if (t.type === 'sqliteObject') return a.sqlite.importTable(t);
      return t.type === 'clickhouseObject' ? a.clickhouse.importTable(t) : undefined;
    },
    'sql.table.generate': (t) => {
      if (t.type === 'postgresqlObject') return a.postgresql.generateData(t);
      if (t.type === 'sqliteObject') return a.sqlite.generateData(t);
      return t.type === 'clickhouseObject' ? a.clickhouse.generateData(t) : undefined;
    },
    'sql.table.export': (t) => {
      if (t.type === 'postgresqlObject' || t.type === 'postgresqlPin') {
        return a.postgresql.exportTable(t);
      }
      if (t.type === 'clickhouseObject' || t.type === 'clickhousePin') {
        return a.clickhouse.exportTable(t);
      }
      if (t.type === 'sqliteObject' || t.type === 'sqlitePin') return a.sqlite.exportTable(t);
      return undefined;
    },
    'sql.table.create': (t) => {
      if (
        t.type === 'sqliteRoot' ||
        t.type === 'postgresqlSchema' ||
        t.type === 'postgresqlDatabase' ||
        t.type === 'clickhouseDatabase'
      ) {
        return a.tableDesign.createTable(t);
      }
      return undefined;
    },
    'sql.table.addColumn': (t) => (isTableRow(t) ? a.tableDesign.addColumn(t) : undefined),
    'sql.table.createIndex': (t) => (isTableRow(t) ? a.tableDesign.createIndex(t) : undefined),
    'sql.table.createLike': (t) => (isTableRow(t) ? a.tableDesign.createTableLike(t) : undefined),
    'sql.table.copyAs': (t, verb) =>
      isTableRow(t) ? a.tableDesign.copyAs(t, verb as CopyVerb) : undefined,
    'sql.table.maintenance': (t, verb) =>
      isTableRow(t) ? a.tableDesign.maintenance(t, verb as MaintenanceVerb) : undefined,
    'sql.table.schema': (t) => {
      if (t.type === 'postgresqlObject' || t.type === 'postgresqlPin') {
        return a.postgresql.openSchema(t);
      }
      if (t.type === 'clickhouseObject' || t.type === 'clickhousePin') {
        return a.clickhouse.openSchema(t);
      }
      if (t.type === 'sqliteObject' || t.type === 'sqlitePin') return a.sqlite.openSchema(t);
      return undefined;
    },
    'catalog.truncate': (t) => {
      if (t.type === 'postgresqlObject') return a.postgresql.truncate(t);
      if (t.type === 'clickhouseObject') return a.clickhouse.truncate(t);
      if (t.type === 'sqliteObject') return a.sqlite.truncate(t);
      return undefined;
    },
    'catalog.rename': (t) => {
      if (t.type === 'postgresqlObject' || t.type === 'postgresqlSchema') {
        return a.postgresql.rename(t);
      }
      if (t.type === 'sqliteObject') return a.sqlite.rename(t);
      const ch = t.type === 'clickhouseObject' || t.type === 'clickhouseDatabase';
      return ch ? a.clickhouse.rename(t) : undefined;
    },
    'catalog.drop': (t) => {
      if (t.type === 'postgresqlObject' || t.type === 'postgresqlSchema') {
        return a.postgresql.dropObject(t);
      }
      if (t.type === 'clickhouseObject' || t.type === 'clickhouseDatabase') {
        return a.clickhouse.dropObject(t);
      }
      if (t.type === 'sqliteObject') return a.sqlite.dropObject(t);
      return undefined;
    },
    'sql.database.export': (t) => {
      if (t.type === 'postgresqlDatabase') return a.postgresql.exportDatabase(t);
      if (t.type === 'clickhouseDatabase') return a.clickhouse.exportDatabase(t);
      if (t.type === 'sqliteRoot') return a.sqlite.exportDatabase(t);
      return undefined;
    },
    'catalog.collapse': (t) => {
      if (t.type === 'postgresqlGroup') return a.postgresql.collapse(t);
      return undefined;
    },
    'catalog.hide': (t) => a.changeVisibility(t, 'hide'),
    'catalog.show': (t) => a.changeVisibility(t, 'show'),
    'catalog.retry': on('catalogStatus', (t) => a.postgresql.runStatus(t)),
    'catalog.loadMore': on('catalogStatus', (t) => a.postgresql.runStatus(t))
  } satisfies Partial<ActionHandlers<ContextMenuTarget>>;
}
