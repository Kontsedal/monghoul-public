/**
 * The reads and writes of the startup sweeps: MongoDB's executing flags in
 * `tab_results`, and the provider tabs that hold an executing mark in `tabs.data`. Each
 * runs once at startup, before any window opens, so none takes a tab's chain.
 */
import { MONGO_RESULT_VERSION } from '@shared/providers/mongodb/mongoResult';
import { and, eq, sql } from 'drizzle-orm';
import type { DrizzleDB } from '../platform/storage/database';
import * as schema from '../platform/storage/schema';

/**
 * The provider tabs of one row type, open or closed, that hold an executing mark, with their result:
 * SQL drafts, or Redis tabs.
 */
export async function providerRunMarks(
  db: DrizzleDB,
  rowType: 'provider-query' | 'redis' = 'provider-query'
): Promise<Array<{ tabId: string; result: unknown }>> {
  return db
    .select({ tabId: schema.tabs.id, result: schema.tabResults.result })
    .from(schema.tabs)
    .leftJoin(schema.tabResults, eq(schema.tabResults.tabId, schema.tabs.id))
    .where(
      and(
        eq(schema.tabs.type, rowType),
        sql`json_extract(${schema.tabs.data}, '$.execution') IS NOT NULL`
      )
    )
    .all();
}

/** The startup sweep of MongoDB's executing flags; answers how many it cleared. */
export async function clearStaleExecutingFlags(db: DrizzleDB): Promise<number> {
  // A result of a version this build does not read stays as it is:
  // the sweep changes only a v1 payload (no version) or one of this build's version.
  // A query tab's row only: a provider tab's result version is 1 too.
  const filter = sql`json_extract(${schema.tabResults.result}, '$.executing') = 1
      AND (json_type(${schema.tabResults.result}, '$.version') IS NULL
        OR json_extract(${schema.tabResults.result}, '$.version') = ${MONGO_RESULT_VERSION})
      AND ${schema.tabResults.tabId} IN (SELECT id FROM tabs WHERE type = 'query')`;
  const stale = await db
    .select({ tabId: schema.tabResults.tabId })
    .from(schema.tabResults)
    .where(filter)
    .all();
  if (stale.length === 0) return 0;
  await db
    .update(schema.tabResults)
    .set({
      // The interrupted run is not the tab's latest operation any more.
      result: sql`json_remove(json_set(${schema.tabResults.result}, '$.executing', json('false')), '$.executingOperationId')`
    })
    .where(filter)
    .run();
  return stale.length;
}
