/** The relation rows of a PostgreSQL connection: each open one reads its columns and indexes. */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import type { PostgresqlObjectLocator } from '@renderer/data/queries/catalog/postgresqlCatalog';
import { type SqlRelationView, sqlRelationMember } from '../sidebar.sqlRelation';
import type { PostgresqlListingView } from './sidebar.postgresqlListing';

/** The kinds whose rows open to their columns and indexes. */
const RELATION_KINDS: ReadonlySet<string> = new Set([
  'table',
  'view',
  'materialized-view',
  'foreign-table'
]);

interface OpenRelationsInputs {
  connectionId: string;
  /** The profile's revision, `undefined` until it is read. */
  revision: ReadSignal<number | undefined>;
  expandedItems: ReadSignal<readonly string[]>;
  /** Each open listing's view, by its row ID. */
  listings: ReadSignal<ReadonlyMap<string, PostgresqlListingView>>;
}

export function createOpenRelations(ctx: Ctx, inputs: OpenRelationsInputs) {
  const { connectionId, revision, expandedItems, listings } = inputs;

  // An open table, view or foreign table row reads its columns and indexes.
  const openRelations = computed(() => {
    const rev = revision.value;
    const expanded = expandedItems.value;
    if (rev === undefined || expanded.length === 0) return [];
    const open = new Set(expanded);
    const next: { key: string; rowId: string; locator: PostgresqlObjectLocator }[] = [];
    for (const view of listings.value.values()) {
      for (const item of view.listing?.items ?? []) {
        if (!open.has(item.id) || !RELATION_KINDS.has(item.kind)) continue;
        next.push({
          key: `${item.id}|${rev}`,
          rowId: item.id,
          locator: item.locator as PostgresqlObjectLocator
        });
      }
    }
    return next;
  });
  const relations = ctx.collection({
    source: openRelations,
    keyOf: (open) => open.key,
    controller: sqlRelationMember,
    propsOf: (open) => ({
      providerId: 'postgresql' as const,
      rowId: open.rowId,
      connectionId,
      revision: revision.peek() ?? 0,
      locator: open.locator
    })
  });
  /** The relation rows the open listings hold, so a saved expansion keeps them. */
  // Learned, never forgotten while the member lives: a closed database hides its listing, and
  // the saved expansion keeps its open relation rows all the same.
  const listedRelations = signal<ReadonlySet<string>>(new Set());
  ctx.effect(() => {
    const seen = listedRelations.peek();
    let next: Set<string> | undefined;
    for (const view of listings.value.values()) {
      for (const item of view.listing?.items ?? []) {
        if (!RELATION_KINDS.has(item.kind) || seen.has(item.id)) continue;
        next ??= new Set(seen);
        next.add(item.id);
      }
    }
    if (next) listedRelations.set(next);
  });
  const relationViews = computed<ReadonlyMap<string, SqlRelationView>>(
    () => new Map(relations.items.value.map((item) => [item.api.rowId, item.api.view.value]))
  );

  return { relations, listedRelations, relationViews };
}
