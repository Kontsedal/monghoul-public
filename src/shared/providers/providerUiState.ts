import type { TreeChildFilter } from '../connectionTypes';
import { CH_SYSTEM_DATABASES } from './clickhouse/clickhouseLimits';
import type { SqlExplainRequest } from './sql/sqlExplain';

/**
 * A provider's per-connection UI state: what `uiState.getProviderState`
 * answers. The sidecar keeps it in `workspace/uiState/providerUiState.ts`.
 */

/** The saved expansion of a PostgreSQL connection's catalog rows (`pr:` and `nav:` IDs). */
export interface PostgresqlNavigationState {
  version: 1;
  expanded: string[];
}

/**
 * A PostgreSQL connection's tree options, set in its connection form. The
 * database filter is MongoDB's (`dbFilterMode`, `filteredDatabases`, `isVisibleUnderFilter`).
 */
export interface PostgresqlTreeOptions {
  dbFilterMode: 'ignore' | 'allow';
  filteredDatabases: string[];
  /** Sequences, functions, procedures and types show under one `Other objects` row. */
  showAllKinds: boolean;
  /** A database with one visible schema shows the schema row too. */
  alwaysShowSchemas: boolean;
  /** `information_schema` and the `pg_` schemas show. */
  showSystemSchemas: boolean;
  /**
   * The rules of each database's and each PostgreSQL schema's children
   * (`@shared/tree/treeChildFilters`). Absent in a write keeps the stored rules, so a save from the
   * connection form, which has no field for them, keeps them.
   */
  childFilters?: TreeChildFilter[];
}

/**
 * The database a connection hides until the user chooses, as MongoDB hides
 * `admin`, `config` and `local` whatever the connection's own database. The template databases
 * are never listed.
 */
export const POSTGRESQL_MAINTENANCE_DATABASE = 'postgres';

/** The options of a connection that has none saved. */
export const DEFAULT_POSTGRESQL_TREE: PostgresqlTreeOptions = {
  dbFilterMode: 'ignore',
  filteredDatabases: [POSTGRESQL_MAINTENANCE_DATABASE],
  showAllKinds: false,
  alwaysShowSchemas: false,
  showSystemSchemas: false
};

/**
 * A ClickHouse connection's tree options when none are saved: the system
 * databases are hidden, as MongoDB hides `admin`, `config` and `local`. The tree never hides the
 * profile's own database. The PostgreSQL-only flags keep their defaults.
 */
export const DEFAULT_CLICKHOUSE_TREE: PostgresqlTreeOptions = {
  dbFilterMode: 'ignore',
  filteredDatabases: [...CH_SYSTEM_DATABASES],
  showAllKinds: false,
  alwaysShowSchemas: false,
  showSystemSchemas: false
};

/**
 * Whether ClickHouse's tree shows its system databases under the database filter:
 * an `ignore` filter that lists none of them, or an `allow` filter that lists all of them or is
 * empty. The form's "Show system databases" reads it.
 */
export function showsClickhouseSystemDatabases(tree: PostgresqlTreeOptions): boolean {
  const listed = (name: string) => tree.filteredDatabases.includes(name);
  if (tree.dbFilterMode === 'ignore') return !CH_SYSTEM_DATABASES.some(listed);
  return tree.filteredDatabases.length === 0 || CH_SYSTEM_DATABASES.every(listed);
}

/**
 * The database filter with ClickHouse's system databases shown or hidden; other names stay. An
 * `allow` filter with no other name cannot hide them, because an empty `allow` list shows every
 * database: it becomes an `ignore` filter of the system databases.
 */
export function withClickhouseSystemDatabases(
  tree: PostgresqlTreeOptions,
  show: boolean
): Pick<PostgresqlTreeOptions, 'dbFilterMode' | 'filteredDatabases'> {
  const others = tree.filteredDatabases.filter(
    (name) => !(CH_SYSTEM_DATABASES as readonly string[]).includes(name)
  );
  if (tree.dbFilterMode === 'allow' && !show && others.length === 0) {
    return { dbFilterMode: 'ignore', filteredDatabases: [...CH_SYSTEM_DATABASES] };
  }
  // `ignore` hides what it lists; `allow` shows only what it lists.
  const list = (tree.dbFilterMode === 'ignore') !== show;
  return {
    dbFilterMode: tree.dbFilterMode,
    filteredDatabases: list ? [...others, ...CH_SYSTEM_DATABASES] : others
  };
}

export interface ProviderUiState {
  /** The tree options; the defaults when none are saved. */
  tree: PostgresqlTreeOptions;
  /** The saved expansion, or null when none is saved. */
  navigation: PostgresqlNavigationState | null;
  /**
   * The Explain request the user last chose in the Explain menu; absent or null when none
   * is saved, and the engine's default applies.
   */
  explain?: SqlExplainRequest | null;
}
