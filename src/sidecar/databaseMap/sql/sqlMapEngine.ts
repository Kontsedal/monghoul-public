/** What a SQL engine gives the map provider (`sqlMapProvider.ts`), and what the provider runs on. */
import type {
  DatabaseMapCollection,
  DatabaseMapFinding,
  DatabaseMapRelationship,
  ScanGap
} from '@shared/databaseMap/databaseMap';
import type { DatabaseMapRepository } from '../databaseMapRepository';
import type {
  LineCheck,
  LineCheckCounts,
  MapRelation,
  RowCell,
  RowColumn
} from './postgresqlMapRow';
import type { CheckUnknown, PostgresqlScansDeps } from './postgresqlScan';

/** What a catalog read gives the map: its nodes, declared lines, findings and gaps. */
export interface SqlMapParts {
  collections: DatabaseMapCollection[];
  relationships: DatabaseMapRelationship[];
  /** With `hidden: false`; the caller applies the hidden set. */
  findings: DatabaseMapFinding[];
  gaps: ScanGap[];
}

/** One catalog read of a database, as the engine builds it. */
interface SqlMapRead {
  parts: SqlMapParts;
  /** The column of each node's one-column key, which a Scan's score reads (`primary`). */
  primaryKeys: Record<string, string>;
  /** The Likely lines of the read, inferred from the names. */
  likely: DatabaseMapRelationship[];
}

/** What one SQL engine gives the map provider. */
export interface SqlMapEngine {
  providerId: string;
  /** The engine's name in a log line. */
  displayName: string;
  /** The catalog read of a database and the map built from it. */
  readMap(
    connectionId: string,
    database: string,
    readAt: string,
    signal?: AbortSignal
  ): Promise<SqlMapRead>;
  /** Two column types compare as they are; else a check compares both as text. */
  comparesNatively(sourceType: string, targetType: string): boolean;
  /** Why a check gave no counts, by the engine's error. */
  unknownOf(error: unknown): CheckUnknown;
  /**
   * The engine has unique keys, so a checked line can be Verified. False for ClickHouse, whose
   * lines only a person's Confirm makes a link.
   */
  uniqueKeys: boolean;
  /** The relation of a node key the snapshot does not hold; null when the key names none. */
  relationOfKey?(key: string): MapRelation | null;
}

export interface SqlMapProviderDeps {
  /**
   * The first row of `relation` whose columns equal the values, each value bound as a parameter:
   * the row as the server's text, with ClickHouse's bytes cell for bytes that are not UTF-8, or
   * `null`. A refused read of the table throws
   * `RowReadDeniedError`.
   */
  readRow(
    connectionId: string,
    database: string,
    read: { relation: MapRelation; columns: string[]; values: string[] },
    signal?: AbortSignal
  ): Promise<{ columns: RowColumn[]; row: RowCell[] | null }>;
  /** One line's check: one bounded statement. */
  checkLine(
    connectionId: string,
    database: string,
    check: LineCheck,
    limits: { rows: number; values: number },
    signal?: AbortSignal
  ): Promise<LineCheckCounts>;
  repository: Pick<
    DatabaseMapRepository,
    | 'latestScan'
    | 'insertScan'
    | 'updateScan'
    | 'deleteScans'
    | 'listRelationships'
    | 'getRelationship'
    | 'upsertMeasured'
    | 'addRelationship'
    | 'deleteRelationship'
  >;
  /** The findings the user hid in this database. */
  hiddenFindingIds(connectionId: string, dbName: string): ReadonlySet<string>;
  operations: PostgresqlScansDeps['operations'];
  /** Tell the windows that the map changed (`databaseMap:updated`). */
  broadcast(connectionId: string, dbName: string): void;
  now?: () => number;
}
