/**
 * A provider's per-connection UI state: a SQL connection's tree options and the saved expansion
 * of its catalog rows. Each engine keeps its own keys and defaults.
 *
 * They live in the store's `kv` table under namespaced keys, because the `ui_state` row
 * has one column per setting and a key per connection would need a stage. A write needs a SQL
 * profile that exists, and the profile delete removes its keys in its transaction, so no value
 * outlives its profile.
 */

import { POSTGRESQL_PROVIDER_ID, REDIS_PROVIDER_ID } from '@shared/providers/providerTypes';
import {
  DEFAULT_CLICKHOUSE_TREE,
  DEFAULT_POSTGRESQL_TREE,
  type PostgresqlNavigationState,
  type PostgresqlTreeOptions,
  type ProviderUiState
} from '@shared/providers/providerUiState';
import type { SqlExplainRequest } from '@shared/providers/sql/sqlExplain';
import { isSqlProfileProvider } from '@shared/providers/sql/sqlProfile';
import { normalizeChildFilters, type TreeFilter } from '@shared/tree/treeChildFilters';
import { eq, inArray } from 'drizzle-orm';
import type { DrizzleDB, DrizzleTransaction } from '../../platform/storage/database';
import * as schema from '../../platform/storage/schema';

/** The most expanded rows a connection's navigation key keeps. */
export const NAVIGATION_EXPANDED_MAX = 2000;
/** The most names the tree options' database filter holds, and the longest name it takes. */
export const FILTERED_DATABASES_MAX = 1000;
export const FILTERED_DATABASE_NAME_MAX = 200;

const showSystemKey = (connectionId: string) => `providerCatalog.showSystemSchemas:${connectionId}`;
const navigationKey = (providerId: string, connectionId: string) =>
  `providerNavigation:${providerId}:${connectionId}`;
const treeKey = (providerId: string, connectionId: string) =>
  `providerTree:${providerId}:${connectionId}`;
/** The Explain menu's choice. */
const explainKey = (providerId: string, connectionId: string) =>
  `providerExplain:${providerId}:${connectionId}`;
/** Every key a profile may have, of every engine: a delete removes them all. */
const keysOf = (connectionId: string) => [
  showSystemKey(connectionId),
  ...['postgresql', 'clickhouse', 'sqlite', 'redis'].flatMap((providerId) => [
    navigationKey(providerId, connectionId),
    treeKey(providerId, connectionId),
    explainKey(providerId, connectionId)
  ])
];

/**
 * A stored Explain choice, or null when it is absent or not the version this build reads. The
 * run checks its words against the engine's list again, so an old word is refused there.
 */
function parseExplain(value: string | undefined): SqlExplainRequest | null {
  if (value === undefined) return null;
  try {
    const parsed = JSON.parse(value) as Partial<SqlExplainRequest> & { version?: number };
    if (parsed.version !== 1) return null;
    if (parsed.mode !== 'estimate' && parsed.mode !== 'analyze') return null;
    if (!Array.isArray(parsed.options)) return null;
    return {
      mode: parsed.mode,
      options: parsed.options.filter((word): word is string => typeof word === 'string')
    };
  } catch {
    return null;
  }
}

/** The tree options a connection of the engine has when none are saved. */
const defaultTreeOf = (providerId: string): PostgresqlTreeOptions =>
  providerId === 'clickhouse' ? DEFAULT_CLICKHOUSE_TREE : DEFAULT_POSTGRESQL_TREE;

/** The tree options but `showSystemSchemas`, which keeps its own key. */
type StoredTree = Omit<PostgresqlTreeOptions, 'showSystemSchemas'> & { version: 1 };

/** A stored tree value, or the defaults when it is absent or not the version this build reads. */
function parseTree(
  value: string | undefined,
  showSystemSchemas: boolean,
  defaults: PostgresqlTreeOptions
): PostgresqlTreeOptions {
  const fallback = { ...defaults, showSystemSchemas };
  if (value === undefined) return fallback;
  try {
    const parsed = JSON.parse(value) as Partial<StoredTree>;
    if (parsed.version !== 1) return fallback;
    return {
      dbFilterMode: parsed.dbFilterMode === 'allow' ? 'allow' : 'ignore',
      // Only the names `setProviderTree` takes: a hand-edited empty or long name would make the
      // form's next save of these options fail.
      filteredDatabases: Array.isArray(parsed.filteredDatabases)
        ? parsed.filteredDatabases
            .filter(
              (name): name is string =>
                typeof name === 'string' &&
                name.length >= 1 &&
                name.length <= FILTERED_DATABASE_NAME_MAX
            )
            .slice(0, FILTERED_DATABASES_MAX)
        : [],
      showAllKinds: parsed.showAllKinds === true,
      alwaysShowSchemas: parsed.alwaysShowSchemas === true,
      showSystemSchemas,
      // An old value with no rules reads as before.
      ...childFiltersOf(parsed)
    };
  } catch {
    return fallback;
  }
}

/** The stored child rules as a field, or nothing when the value holds none. */
function childFiltersOf(parsed: Partial<StoredTree>): Pick<PostgresqlTreeOptions, 'childFilters'> {
  const rules = normalizeChildFilters(parsed.childFilters);
  return rules.length > 0 ? { childFilters: rules } : {};
}

/** The options with the rules, or with none when the list is empty. */
const withRules = (
  options: Omit<PostgresqlTreeOptions, 'childFilters'>,
  rules: PostgresqlTreeOptions['childFilters']
): PostgresqlTreeOptions =>
  rules && rules.length > 0 ? { ...options, childFilters: rules } : options;

/** A stored navigation value, or null when it is absent or not the version this build reads. */
function parseNavigation(value: string | undefined): PostgresqlNavigationState | null {
  if (value === undefined) return null;
  try {
    const parsed = JSON.parse(value) as Partial<PostgresqlNavigationState>;
    if (parsed.version !== 1 || !Array.isArray(parsed.expanded)) return null;
    return {
      version: 1,
      expanded: parsed.expanded.filter((id): id is string => typeof id === 'string')
    };
  } catch {
    return null;
  }
}

export class ProviderUiStateRepository {
  readonly #db: DrizzleDB;

  constructor(db: DrizzleDB) {
    this.#db = db;
  }

  get(connectionId: string): ProviderUiState {
    // The profile's engine names its keys and its defaults; no profile reads PostgreSQL's.
    const providerId = this.#sqlProviderOf(this.#db, connectionId) ?? POSTGRESQL_PROVIDER_ID;
    const rows = this.#db
      .select()
      .from(schema.kv)
      .where(inArray(schema.kv.key, keysOf(connectionId)))
      .all();
    const byKey = new Map(rows.map((row) => [row.key, row.value]));
    return {
      tree: parseTree(
        byKey.get(treeKey(providerId, connectionId)),
        byKey.get(showSystemKey(connectionId)) === 'true',
        defaultTreeOf(providerId)
      ),
      navigation: parseNavigation(byKey.get(navigationKey(providerId, connectionId))),
      explain: parseExplain(byKey.get(explainKey(providerId, connectionId)))
    };
  }

  /** Writes the Explain menu's choice; false when no SQL profile has the ID. */
  setExplain(connectionId: string, explain: SqlExplainRequest): boolean {
    const value = JSON.stringify({ version: 1, mode: explain.mode, options: explain.options });
    return this.#db.transaction((tx) => {
      const providerId = this.#sqlProviderOf(tx, connectionId);
      if (providerId === undefined) return false;
      this.#setIn(tx, explainKey(providerId, connectionId), value);
      return true;
    });
  }

  /**
   * Writes the tree options in one transaction; false when no SQL profile has the ID. Options
   * with no `childFilters` keep the stored rules: the connection form has no field for them.
   */
  setTree(connectionId: string, tree: PostgresqlTreeOptions): boolean {
    return this.#db.transaction((tx) => {
      const providerId = this.#sqlProviderOf(tx, connectionId);
      if (providerId === undefined) return false;
      const { childFilters: given, ...options } = tree;
      const rules = given ?? this.#treeIn(tx, providerId, connectionId).childFilters;
      this.#writeTreeIn(tx, providerId, connectionId, withRules(options, rules));
      return true;
    });
  }

  /**
   * Changes the database filter and the child rules in one transaction (the tree's Hide and Show
   * Again); false when no SQL profile has the ID. `apply` may throw, and then nothing is written.
   */
  changeTreeFilter(connectionId: string, apply: (filter: TreeFilter) => TreeFilter): boolean {
    return this.#db.transaction((tx) => {
      const providerId = this.#sqlProviderOf(tx, connectionId);
      if (providerId === undefined) return false;
      const { childFilters, ...tree } = this.#treeIn(tx, providerId, connectionId);
      const next = apply({
        dbFilterMode: tree.dbFilterMode,
        filteredDatabases: tree.filteredDatabases,
        childFilters
      });
      const options = {
        ...tree,
        dbFilterMode: next.dbFilterMode ?? 'ignore',
        filteredDatabases: next.filteredDatabases ?? []
      };
      this.#writeTreeIn(tx, providerId, connectionId, withRules(options, next.childFilters));
      return true;
    });
  }

  /** The stored tree options of a profile, read inside a write's transaction. */
  #treeIn(tx: DrizzleTransaction, providerId: string, connectionId: string): PostgresqlTreeOptions {
    const read = (key: string) =>
      tx.select().from(schema.kv).where(eq(schema.kv.key, key)).get()?.value;
    return parseTree(
      read(treeKey(providerId, connectionId)),
      read(showSystemKey(connectionId)) === 'true',
      defaultTreeOf(providerId)
    );
  }

  #writeTreeIn(
    tx: DrizzleTransaction,
    providerId: string,
    connectionId: string,
    tree: PostgresqlTreeOptions
  ): void {
    const { showSystemSchemas, childFilters, ...rest } = tree;
    const stored: StoredTree = {
      version: 1,
      ...rest,
      filteredDatabases: [...new Set(rest.filteredDatabases)],
      ...(childFilters && childFilters.length > 0 ? { childFilters } : {})
    };
    if (showSystemSchemas) this.#setIn(tx, showSystemKey(connectionId), 'true');
    else
      tx.delete(schema.kv)
        .where(eq(schema.kv.key, showSystemKey(connectionId)))
        .run();
    this.#setIn(tx, treeKey(providerId, connectionId), JSON.stringify(stored));
  }

  /** Writes the expanded rows, the last `NAVIGATION_EXPANDED_MAX`; false with no such profile. */
  setNavigation(connectionId: string, expanded: readonly string[]): boolean {
    const value: PostgresqlNavigationState = {
      version: 1,
      expanded: [...new Set(expanded)].slice(-NAVIGATION_EXPANDED_MAX)
    };
    return this.#db.transaction((tx) => {
      const providerId = this.#sqlProviderOf(tx, connectionId);
      if (providerId === undefined) return false;
      this.#setIn(tx, navigationKey(providerId, connectionId), JSON.stringify(value));
      return true;
    });
  }

  /** Removes every key of a profile, inside its delete's transaction. */
  removeIn(tx: DrizzleTransaction, connectionId: string): void {
    tx.delete(schema.kv)
      .where(inArray(schema.kv.key, keysOf(connectionId)))
      .run();
  }

  /**
   * The engine of the profile with this ID when it saves its tree here: a SQL engine, or Redis;
   * undefined for no profile or another engine's.
   */
  #sqlProviderOf(tx: DrizzleTransaction | DrizzleDB, connectionId: string): string | undefined {
    const row = tx
      .select({ providerId: schema.connections.providerId })
      .from(schema.connections)
      .where(eq(schema.connections.id, connectionId))
      .get();
    return row && (isSqlProfileProvider(row.providerId) || row.providerId === REDIS_PROVIDER_ID)
      ? row.providerId
      : undefined;
  }

  #setIn(tx: DrizzleTransaction, key: string, value: string): void {
    tx.insert(schema.kv)
      .values({ key, value })
      .onConflictDoUpdate({ target: schema.kv.key, set: { value } })
      .run();
  }
}
