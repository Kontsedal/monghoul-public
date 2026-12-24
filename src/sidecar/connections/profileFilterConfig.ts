/**
 * A MongoDB profile's tree filter write: the tree's Hide and Show Again (`uiState.setTreeVisibility`,
 * `workspace/uiState/treeVisibility.ts`). It writes the `filter_config` column alone, in one transaction
 * with its read, so two quick changes cannot drop one. The column is a view column
 * (`providers/profile/profileRevision.ts`): the write keeps the configuration revision, so no client closes,
 * no snapshot goes stale and no listing starts again. A save of the profile keeps the child rules it
 * does not carry (`packFilterConfig`), so this write and a save cannot undo each other's rules.
 */
import {
  changeTreeVisibility,
  normalizeChildFilters,
  type TreeFilter,
  type TreeVisibilityChange
} from '@shared/tree/treeChildFilters';
import { eq } from 'drizzle-orm';
import type { DrizzleDB } from '../platform/storage/database';
import * as schema from '../platform/storage/schema';
import { packFilterConfig } from './connectionSerialization';

/** A stored `filter_config` blob as a tree filter; an absent or broken one is no filter. */
function filterOf(blob: unknown): TreeFilter {
  const stored = (blob ?? {}) as Record<string, unknown>;
  const mode = (value: unknown) => (value === 'allow' || value === 'ignore' ? value : undefined);
  const names = (value: unknown) =>
    Array.isArray(value)
      ? value.filter((name): name is string => typeof name === 'string')
      : undefined;
  return {
    dbFilterMode: mode(stored['dbFilterMode']),
    filteredDatabases: names(stored['filteredDatabases']),
    collectionFilterMode: mode(stored['collectionFilterMode']),
    filteredCollections: names(stored['filteredCollections']),
    childFilters: normalizeChildFilters(stored['childFilters'])
  };
}

/**
 * Applies one change to a MongoDB profile's tree filter. False when no MongoDB profile has the
 * ID. A change over the bounds throws `TreeFilterLimitError` and writes nothing.
 */
export function changeMongoTreeFilter(
  db: DrizzleDB,
  connectionId: string,
  change: TreeVisibilityChange
): boolean {
  return db.transaction((tx) => {
    const row = tx
      .select({
        providerId: schema.connections.providerId,
        filterConfig: schema.connections.filterConfig
      })
      .from(schema.connections)
      .where(eq(schema.connections.id, connectionId))
      .get();
    if (row?.providerId !== 'mongodb') return false;
    const filter = filterOf(row.filterConfig);
    const next = changeTreeVisibility(filter, change);
    if (next === filter) return true;
    tx.update(schema.connections)
      .set({
        filterConfig: packFilterConfig({
          ...defined(next),
          childFilters: next.childFilters ?? []
        }),
        updatedAt: new Date()
      })
      .where(eq(schema.connections.id, connectionId))
      .run();
    return true;
  });
}

/** The filter's fields that hold a value: the row codec writes no `undefined`. */
function defined(filter: TreeFilter) {
  return {
    ...(filter.dbFilterMode ? { dbFilterMode: filter.dbFilterMode } : {}),
    ...(filter.filteredDatabases ? { filteredDatabases: filter.filteredDatabases } : {}),
    ...(filter.collectionFilterMode ? { collectionFilterMode: filter.collectionFilterMode } : {}),
    ...(filter.filteredCollections ? { filteredCollections: filter.filteredCollections } : {})
  };
}
