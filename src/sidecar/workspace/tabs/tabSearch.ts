import type { TabType } from '@shared/tabTypes';
import { and, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { DrizzleDB } from '../../platform/storage/database';
import * as schema from '../../platform/storage/schema';

/**
 * A tab's text and database: a query tab's `$.code` and `$.dbName`, a SQL draft's
 * `$.request.text` and `$.request.database`, or a Redis console's
 * `$.console.text` and `$.database`. The palette and `tab_search` find
 * and show a draft and a console by them as they do a query tab.
 */
const TAB_TEXT = sql`coalesce(json_extract(${schema.tabs.data}, '$.code'), json_extract(${schema.tabs.data}, '$.request.text'), json_extract(${schema.tabs.data}, '$.console.text'))`;
const TAB_DATABASE = sql`coalesce(json_extract(${schema.tabs.data}, '$.dbName'), json_extract(${schema.tabs.data}, '$.request.database'), json_extract(${schema.tabs.data}, '$.database'))`;

export async function searchTabs(
  db: DrizzleDB,
  filters: {
    query?: string;
    status?: 'active' | 'closed' | 'all';
    type?: string;
    connectionId?: string;
    dbName?: string;
    hasChart?: boolean;
    limit?: number;
    offset?: number;
  }
): Promise<
  {
    id: string;
    type: string;
    title: string;
    data: unknown;
    code: string | null;
    closedAt: Date | null;
    lastActiveAt: Date | null;
    createdAt: Date;
  }[]
> {
  const conditions = [];

  if (filters.status === 'closed') {
    conditions.push(isNotNull(schema.tabs.closedAt));
  } else if (filters.status === 'active') {
    conditions.push(isNull(schema.tabs.closedAt));
  }

  if (filters.type) {
    conditions.push(eq(schema.tabs.type, filters.type as TabType));
  }

  // Connection/db filter (stored in JSON data column)
  if (filters.connectionId) {
    conditions.push(
      sql`json_extract(${schema.tabs.data}, '$.connectionId') = ${filters.connectionId}`
    );
  }
  if (filters.dbName) {
    conditions.push(sql`${TAB_DATABASE} = ${filters.dbName}`);
  }

  // Chart filter. A chart lives on the tab's RESULT, in the separate `tab_results` table —
  // never in the `data` column.
  if (filters.hasChart) {
    conditions.push(
      sql`EXISTS (SELECT 1 FROM ${schema.tabResults} WHERE ${schema.tabResults.tabId} = ${schema.tabs.id} AND json_extract(${schema.tabResults.result}, '$.chartConfig') IS NOT NULL)`
    );
  }

  // Text search (title + code in JSON data)
  if (filters.query) {
    const pattern = `%${filters.query}%`;
    conditions.push(sql`(${schema.tabs.title} LIKE ${pattern} OR ${TAB_TEXT} LIKE ${pattern})`);
  }

  const where = conditions.length > 0 ? and(...conditions) : undefined;
  const limit = filters.limit ?? 50;
  // An offset as well as a limit, because a limit alone cannot page: a caller handed 50 of 200
  // matches had no way to ask for the next 50, and the MCP access scope needs to walk past the
  // rows it hides (see `mcp/access/scopedPage.ts`).
  const offset = filters.offset ?? 0;

  return (
    db
      .select({
        id: schema.tabs.id,
        type: schema.tabs.type,
        title: schema.tabs.title,
        data: schema.tabs.data,
        code: sql<string | null>`${TAB_TEXT}`,
        closedAt: schema.tabs.closedAt,
        lastActiveAt: schema.tabs.lastActiveAt,
        createdAt: schema.tabs.createdAt
      })
      .from(schema.tabs)
      .where(where)
      // `lastActiveAt` between the two, not instead of them. `closedAt` still leads so a closed
      // set comes back newest-closed-first; `createdAt` still trails so the rows that predate
      // the column (NULL `lastActiveAt`) keep a stable order instead of an arbitrary one. For an
      // ACTIVE set `closedAt` is NULL throughout, so this is the recency order the palette's
      // "Recent" list needs, rather than creation order.
      .orderBy(
        desc(schema.tabs.closedAt),
        desc(schema.tabs.lastActiveAt),
        desc(schema.tabs.createdAt)
      )
      .limit(limit)
      .offset(offset)
      .all()
  );
}

/**
 * Clear `result.executing = true` flags left over from a previous sidecar
 * process. Anything still marked as executing when this runs is an orphan
 * (process crash, hard kill, dev hot reload) — otherwise the result viewer
 * shows a forever-loading spinner for that tab.
 */
