/**
 * The tree's Hide and Show Again (`uiState.setTreeVisibility`): one change of a connection's tree
 * filter, read, changed and written in one transaction, so two quick changes cannot drop one.
 *
 * MongoDB keeps its filter in the profile's `filter_config` column, which the connections domain
 * writes (`connections/profileFilterConfig.ts`). PostgreSQL and ClickHouse keep theirs in their
 * tree options (`providerUiState.ts`). The other engines have no tree filter.
 */
import type { TreeFilter, TreeVisibilityChange } from '@shared/tree/treeChildFilters';
import { changeTreeVisibility } from '@shared/tree/treeChildFilters';
import { eq } from 'drizzle-orm';
import { changeMongoTreeFilter } from '../../connections/profileFilterConfig';
import type { DrizzleDB } from '../../platform/storage/database';
import * as schema from '../../platform/storage/schema';
import type { ProviderUiStateRepository } from './providerUiState';

/** The SQL engines whose tree takes Hide and Show Again: the two with a database filter. */
const SQL_FILTERED_ENGINES = new Set(['postgresql', 'clickhouse']);

export class TreeVisibilityRepository {
  readonly #db: DrizzleDB;
  readonly #providerState: ProviderUiStateRepository;

  constructor(db: DrizzleDB, providerState: ProviderUiStateRepository) {
    this.#db = db;
    this.#providerState = providerState;
  }

  /**
   * Applies the change; answers the profile's engine, or undefined when no profile of an engine
   * with a tree filter has the ID. A change over the bounds throws `TreeFilterLimitError` and
   * writes nothing.
   */
  change(connectionId: string, change: TreeVisibilityChange): string | undefined {
    const row = this.#db
      .select({ providerId: schema.connections.providerId })
      .from(schema.connections)
      .where(eq(schema.connections.id, connectionId))
      .get();
    if (row?.providerId === 'mongodb') {
      return changeMongoTreeFilter(this.#db, connectionId, change) ? row.providerId : undefined;
    }
    if (!row || !SQL_FILTERED_ENGINES.has(row.providerId)) return undefined;
    const apply = (filter: TreeFilter) => changeTreeVisibility(filter, change);
    return this.#providerState.changeTreeFilter(connectionId, apply) ? row.providerId : undefined;
  }
}
