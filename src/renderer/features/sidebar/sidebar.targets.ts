import type {
  ClickhouseLocator,
  ClickhouseObjectKind
} from '@shared/providers/clickhouse/clickhouseLocator';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import type { RedisDatabaseLocator, RedisLocator } from '@shared/providers/redis/redisLocator';
import type { SqliteLocator } from '@shared/providers/sqlite/sqliteLocator';

/**
 * Everything a sidebar context menu can be opened on. A type three files share
 * (`utils/treeIdHelpers`, `sidebar.menu.ts` and the controller), so it lives here rather than in
 * any of them.
 */
export type ContextMenuTarget =
  | {
      type: 'connection';
      connectionId: string;
      connectionName: string;
    }
  /** A container's hidden row ("3 hidden"), of any engine: its menu opens the form's tree select. */
  | { type: 'hiddenRow'; connectionId: string }
  | {
      type: 'database';
      connectionId: string;
      dbName: string;
      sizeStats?: {
        dataSize: number;
        storageSize: number;
        indexSize: number;
        calculatedAt: string;
      };
    }
  | {
      type: 'collection';
      connectionId: string;
      dbName: string;
      collectionName: string;
      /** Opened on a pinned row: the target is there while the pin is. */
      pinned?: true;
      /** A pinned row whose collection is no longer on the server. */
      unavailable?: true;
      schema?: {
        sampleSize: number;
        analyzedAt: string;
      };
      sizeStats?: {
        dataSize: number;
        storageSize: number;
        documentCount: number;
        avgDocumentSize: number;
        totalIndexSize: number;
        calculatedAt: string;
      };
    }
  | {
      type: 'indexes';
      connectionId: string;
      dbName: string;
      collectionName: string;
    }
  | {
      type: 'schema';
      connectionId: string;
      dbName: string;
      collectionName: string;
    }
  | {
      type: 'validation';
      connectionId: string;
      dbName: string;
      collectionName: string;
    }
  | {
      type: 'index';
      connectionId: string;
      dbName: string;
      collectionName: string;
      indexName: string;
    }
  | FavoriteMenuTarget
  | PostgresqlMenuTarget
  | ClickhouseMenuTarget
  | SqliteMenuTarget
  | RedisMenuTarget;

type PostgresqlLocatorOf<K extends PostgresqlLocator['kind']> = Extract<
  PostgresqlLocator,
  { kind: K }
>;

/** What every PostgreSQL target holds: the profile and the revision the menu saw. */
interface PostgresqlTargetBase {
  connectionId: string;
  configRevision: number;
}

/**
 * A PostgreSQL row of the connection tree or the Pinned section. A row's
 * target holds the row ID and its locator, captured when the menu opens; dispatch checks it again.
 */
export type PostgresqlMenuTarget =
  | (PostgresqlTargetBase & { type: 'postgresqlRoot'; connectionName: string; rowId: string })
  | (PostgresqlTargetBase & {
      type: 'postgresqlDatabase';
      rowId: string;
      locator: PostgresqlLocatorOf<'database'>;
    })
  | (PostgresqlTargetBase & {
      type: 'postgresqlSchema';
      rowId: string;
      locator: PostgresqlLocatorOf<'schema'>;
    })
  | (PostgresqlTargetBase & {
      type: 'postgresqlGroup';
      rowId: string;
      schema: PostgresqlLocatorOf<'schema'>;
      groupId: string;
      label: string;
    })
  | (PostgresqlTargetBase & {
      type: 'postgresqlObject';
      rowId: string;
      locator: Exclude<PostgresqlLocator, { kind: 'database' | 'schema' }>;
      /** The display name: a routine with its signature. */
      label: string;
      /** The server's display signature of a routine. */
      signature?: string;
    })
  | (PostgresqlTargetBase & {
      type: 'postgresqlPin';
      pinId: string;
      locator: PostgresqlLocator;
      displayName: string;
      /** The cache says the object is gone. */
      unavailable: boolean;
    })
  | (PostgresqlTargetBase & {
      type: 'catalogStatus';
      /** The status row, and the listing it is about. */
      rowId: string;
      listId: string;
      action: 'retry' | 'loadMore';
    });

type ClickhouseDatabaseLocator = Extract<ClickhouseLocator, { kind: 'database' }>;

/**
 * A ClickHouse row of the connection tree or the Pinned section, as a
 * PostgreSQL row's target: the row ID and the locator, captured when the menu opens, with the
 * revision the menu saw. A status row's target is `catalogStatus`, every SQL engine's.
 */
export type ClickhouseMenuTarget =
  | (PostgresqlTargetBase & { type: 'clickhouseRoot'; connectionName: string; rowId: string })
  | (PostgresqlTargetBase & {
      type: 'clickhouseDatabase';
      rowId: string;
      locator: ClickhouseDatabaseLocator;
    })
  | (PostgresqlTargetBase & {
      type: 'clickhouseObject';
      rowId: string;
      locator: Extract<ClickhouseLocator, { kind: ClickhouseObjectKind }>;
      label: string;
      /**
       * The table's engine from its listing, such as `MergeTree`: Create Index and Maintenance
       * are for the MergeTree family only. Absent when the listing did not say.
       */
      engine?: string;
    })
  | (PostgresqlTargetBase & {
      type: 'clickhousePin';
      pinId: string;
      locator: ClickhouseLocator;
      displayName: string;
      /** The cache says the object is gone. */
      unavailable: boolean;
    });

/**
 * A SQLite row of the connection tree, as a ClickHouse row's target: the
 * row ID and the locator, captured when the menu opens, with the revision the menu saw.
 */
export type SqliteMenuTarget =
  | (PostgresqlTargetBase & { type: 'sqliteRoot'; connectionName: string; rowId: string })
  | (PostgresqlTargetBase & {
      type: 'sqliteObject';
      rowId: string;
      locator: SqliteLocator;
      label: string;
      /** A virtual table (FTS5, R*Tree): SQLite adds no column and no index to it. */
      virtualTable?: true;
    })
  | (PostgresqlTargetBase & {
      type: 'sqlitePin';
      pinId: string;
      locator: SqliteLocator;
      displayName: string;
      /** The cache says the object is gone. */
      unavailable: boolean;
    });

/**
 * A Redis row of the connection tree or the Pinned section, as a SQLite
 * row's target: the row ID and the locator, captured when the menu opens, with the revision the
 * menu saw. An entry row has no target.
 */
export type RedisMenuTarget =
  | (PostgresqlTargetBase & { type: 'redisRoot'; connectionName: string; rowId: string })
  | (PostgresqlTargetBase & { type: 'redisDatabase'; rowId: string; locator: RedisDatabaseLocator })
  | (PostgresqlTargetBase & {
      type: 'redisPin';
      pinId: string;
      locator: RedisLocator;
      /** The key's text as the tree shows it (`redisBytesText`). */
      displayName: string;
    });

/**
 * A saved query or note in the Favorites section. It has no `connectionId`: a
 * query favorite of a deleted connection has none, and a note never has one.
 */
export interface FavoriteMenuTarget {
  type: 'favorite';
  favoriteId: string;
  favoriteType: 'query' | 'markdown';
  name: string;
}
