/**
 * A SQL form's connection tree options: the database filter, and PostgreSQL's `Show all object
 * types`, `Always show schemas` and `Show system schemas`; ClickHouse hides system databases by
 * default (`DEFAULT_CLICKHOUSE_TREE`). They are UI state (`uiState.getProviderState`), not profile,
 * so they never change the client or the revision; the form reads them on edit and writes them
 * after the profile save. A new connection hides `postgres` (`POSTGRESQL_MAINTENANCE_DATABASE`), as
 * MongoDB hides `admin`, `config` and `local`, even when it is the connection's own database. The
 * tree select (`treeFilter/`) edits the filter and child rules, which replace the stored ones on
 * save.
 */
import { type Ctx, computed, signal } from '@kontsedal/olas-core';
import { providerStateQuery } from '@renderer/data/queries/catalog/postgresqlCatalog';
import { bindFor } from '@renderer/data/queries/rootQueries';
import {
  DEFAULT_CLICKHOUSE_TREE,
  DEFAULT_POSTGRESQL_TREE,
  type PostgresqlTreeOptions
} from '@shared/providers/providerUiState';
import type { SqlNetworkProfileInput } from '@shared/providers/sql/sqlProfile';
import type { TreeFilter } from '@shared/tree/treeChildFilters';
import { createTreeFilterEditor } from '../treeFilter/treeFilter.editor';
import { TREE_FILTER_ENGINES } from '../treeFilter/treeFilter.rows';
import { sqlTreeFilterSource } from '../treeFilter/treeFilter.sources';

/** A form's tree options, as the controller holds them. */
export type SqlFormTree = ReturnType<typeof createSqlFormTree>;

export function createSqlFormTree(
  ctx: Ctx,
  connectionId: string | undefined,
  providerId: SqlNetworkProfileInput['providerId'],
  ownDatabase: () => string | undefined = () => undefined
) {
  const options = signal<PostgresqlTreeOptions>(
    providerId === 'clickhouse' ? DEFAULT_CLICKHOUSE_TREE : DEFAULT_POSTGRESQL_TREE
  );
  /** The user changed an option: a late read of the stored ones does not replace it. */
  let touched = false;
  /** The options the form shows and saves; a new connection starts at the defaults. */
  const tree = computed<PostgresqlTreeOptions>(() => options.value);
  /** The stored options were read, so a save may write them; a new connection has none. */
  let loaded = connectionId === undefined;

  if (connectionId) {
    void ctx.deps.trpc.uiState.getProviderState
      .query({ connectionId })
      .then((state) => {
        loaded = true;
        if (!touched) options.set(state.tree);
      })
      .catch(() => {
        // The form keeps the defaults and does not write them over the stored options.
      });
  }

  function updateTree(patch: Partial<PostgresqlTreeOptions>): void {
    touched = true;
    loaded = true;
    options.set({ ...tree.peek(), ...patch });
  }

  const engine = providerId === 'clickhouse' ? 'clickhouse' : 'postgresql';
  /** The tree select edits the database filter and the child rules (`@shared/tree/treeChildFilters`). */
  const treeFilter = createTreeFilterEditor(ctx, {
    engine: TREE_FILTER_ENGINES[engine],
    connectionId,
    ownDatabase: computed(ownDatabase),
    filter: computed<TreeFilter>(() => ({
      dbFilterMode: tree.value.dbFilterMode,
      filteredDatabases: tree.value.filteredDatabases,
      childFilters: tree.value.childFilters ?? []
    })),
    setFilter: (next) =>
      updateTree({
        dbFilterMode: next.dbFilterMode ?? 'ignore',
        filteredDatabases: next.filteredDatabases ?? [],
        childFilters: next.childFilters ?? []
      }),
    source: connectionId
      ? sqlTreeFilterSource(ctx.deps.trpc, engine, connectionId, async () => ({
          // The profile's revision now, which a listing names.
          revision: (await ctx.deps.trpc.providerProfiles.list.query()).find(
            (row) => row.id === connectionId
          )?.configRevision,
          showSystem: tree.peek().showSystemSchemas
        }))
      : undefined
  });

  return {
    tree,
    treeFilter,
    updateTree,
    /**
     * Writes the options for the saved profile and reads the sidebar's copy again. The form's
     * rules win: an empty list removes the stored ones. A failed write leaves the profile saved
     * and says so; it answers false, so no success toast follows.
     */
    async save(savedId: string): Promise<boolean> {
      if (!loaded) return true;
      try {
        await ctx.deps.trpc.uiState.setProviderTree.mutate({
          connectionId: savedId,
          tree: { ...tree.peek(), childFilters: tree.peek().childFilters ?? [] }
        });
        await bindFor(ctx.deps.trpc, providerStateQuery).invalidate(savedId);
        return true;
      } catch (error) {
        ctx.deps.toast.error('The connection was saved, but not its tree options', {
          detail: error instanceof Error ? error.message : String(error)
        });
        return false;
      }
    }
  };
}
