/**
 * A relationship or a collection of the map as code: the `$lookup` copied, or opened in a query
 * tab. A PostgreSQL, ClickHouse or SQLite map opens its SQL join or its relation's Browse in a
 * draft instead (`databaseMap.sql.ts`).
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { addQueryTab } from '@renderer/data/writes/tabs';
import { stringLiteral } from '@shared/codeLiterals';
import type { DatabaseMap, DatabaseMapRelationship } from '@shared/databaseMap/databaseMap';
import { lookupStageText } from '@shared/databaseMap/databaseMapText';
import { isCatalogMap, joinSql, mapEngine, openNodeDraft, openSqlDraft } from '../databaseMap.sql';
import { OPENED_QUERY_LIMIT } from './findingActions';

/**
 * `from orders` with the one `$lookup`, as a query tab opens it. The `$limit` comes first, so the
 * lookup runs for those documents only and not for the whole collection.
 */
function lookupCode(relationship: DatabaseMapRelationship): string {
  const collection = stringLiteral(relationship.source.collection);
  const stage = lookupStageText(relationship).split('\n').join('\n  ');
  return `db.getCollection(${collection}).aggregate([\n  { $limit: ${OPENED_QUERY_LIMIT} },\n  ${stage}\n])`;
}

export function createMapLookups(
  ctx: Ctx,
  args: {
    map: ReadSignal<DatabaseMap | undefined>;
    connectionId: ReadSignal<string>;
    relationshipById: (id: string) => DatabaseMapRelationship | undefined;
    target: () => { connectionId: string; dbName: string };
  }
) {
  const { map, connectionId, relationshipById, target } = args;

  return {
    copyLookup(id: string) {
      const relationship = relationshipById(id);
      if (!relationship) return;
      // A PostgreSQL line copies its SQL join.
      const join = isCatalogMap(map.peek()) ? joinSql(map.peek(), relationship) : null;
      void ctx.deps.clipboard
        .writeText(join ?? lookupStageText(relationship))
        .then(() => ctx.deps.toast.success(join ? 'Copied the join' : 'Copied the $lookup stage'))
        .catch(() => ctx.deps.toast.error('Could not copy to the clipboard'));
    },
    openLookupInQueryTab(id: string) {
      const relationship = relationshipById(id);
      if (!relationship) return;
      const join = isCatalogMap(map.peek()) ? joinSql(map.peek(), relationship) : null;
      if (join) {
        const group = map
          .peek()
          ?.collections.find((c) => c.name === relationship.source.collection);
        void openSqlDraft(
          ctx.deps,
          { ...target(), providerId: mapEngine(map.peek()) },
          group?.group ?? null,
          `${relationship.source.collection} + ${relationship.target.collection}`,
          join
        );
        return;
      }
      void addQueryTab(ctx.deps.trpc, {
        ...target(),
        title: `${relationship.source.collection} + ${relationship.target.collection}`,
        code: lookupCode(relationship)
      }).catch(() => {});
    },
    queryCollection(collection: string) {
      // A PostgreSQL node opens its relation's Browse draft.
      if (openNodeDraft(ctx.deps, connectionId.peek(), map.peek(), collection)) return;
      void addQueryTab(ctx.deps.trpc, {
        ...target(),
        title: collection,
        code: `db.getCollection(${stringLiteral(collection)}).find({}).limit(${OPENED_QUERY_LIMIT})`
      }).catch(() => {});
    }
  };
}
