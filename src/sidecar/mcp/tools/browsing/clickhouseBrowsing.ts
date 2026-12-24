import type { ClickhouseCatalogItem } from '@shared/providers/clickhouse/clickhouseCatalog';
import type { ClickhouseLocator } from '@shared/providers/clickhouse/clickhouseLocator';
import type { ClickhouseCatalog } from '../../../providers/clickhouse/catalog/clickhouseCatalog';
import { clickhouseLocatorSchema } from '../../../providers/clickhouse/catalog/clickhouseLocator';
import { jsonAnswer } from '../../answers/toolAnswers';
import type { MCPToolResult } from '../../approval/approvalBroker';
import { catalogFailure, MCP_CATALOG_PAGE_SIZE } from './postgresqlBrowsing';

/**
 * The ClickHouse side of the browsing tools, as PostgreSQL's
 * (`postgresqlBrowsing.ts`) with one level less: ClickHouse has no schema, so `resource_list` lists
 * the databases, or a database's tables, views, materialized views and dictionaries, one page of at
 * most 200 with a `nextToken`. It lists through the sidebar's own listing (`listChildren` with
 * `refresh`, which writes the catalog cache). A table's columns and keys come from
 * `resource_describe`. No object runs and no value of a row is read.
 */

/** The catalog an MCP tool may read: the listing and the description. */
export type McpClickhouseCatalog = Pick<ClickhouseCatalog, 'listChildren' | 'describe'>;

/** The refusal of the PostgreSQL-only level. */
export const CLICKHOUSE_NO_SCHEMA_TEXT =
  'schema is not a ClickHouse level: dbName lists the objects of a ClickHouse database.';

/** One listed object: its name, kind and locator, and the metadata the listing has. */
function itemOf(item: ClickhouseCatalogItem): Record<string, unknown> {
  const { kind: _kind, ...metadata } = item.metadata;
  return { name: item.name, kind: item.kind, locator: item.locator, ...metadata };
}

export async function listClickhouseResources(
  catalog: McpClickhouseCatalog,
  input: { connectionId: string; dbName?: string; pageToken?: string; showSystem?: boolean },
  filterDatabases: (names: string[]) => string[],
  signal?: AbortSignal
): Promise<MCPToolResult> {
  // An empty name would pass the scope guard, which reads an empty database as none.
  if (input.dbName === '') {
    return { content: [{ type: 'text', text: 'dbName must not be empty.' }], isError: true };
  }
  const parent: Extract<ClickhouseLocator, { kind: 'database' }> | null =
    input.dbName === undefined
      ? null
      : { version: 1, providerId: 'clickhouse', kind: 'database', database: input.dbName };
  try {
    const page = await catalog.listChildren(
      {
        connectionId: input.connectionId,
        providerId: 'clickhouse',
        parent,
        pageSize: MCP_CATALOG_PAGE_SIZE,
        ...(input.pageToken === undefined ? {} : { nextToken: input.pageToken }),
        refresh: true,
        showSystem: input.showSystem ?? false
      },
      signal
    );
    // The listing itself fills the user's cache; the answer keeps the databases in scope.
    const allowed =
      parent === null ? new Set(filterDatabases(page.items.map((item) => item.name))) : undefined;
    const items = page.items.filter((item) => allowed === undefined || allowed.has(item.name));
    return jsonAnswer({
      providerId: 'clickhouse',
      parent,
      items: items.map(itemOf),
      nextToken: page.nextToken,
      ...(page.listingError === undefined ? {} : { listingError: page.listingError })
    });
  } catch (error) {
    return catalogFailure('list the catalog', error);
  }
}

export async function describeClickhouseResource(
  catalog: McpClickhouseCatalog,
  input: { connectionId: string; locator: unknown },
  capabilities: readonly string[],
  signal?: AbortSignal
): Promise<MCPToolResult> {
  const parsed = clickhouseLocatorSchema.safeParse(input.locator);
  if (!parsed.success) {
    return {
      content: [{ type: 'text', text: 'locator is not a ClickHouse locator from resource_list.' }],
      isError: true
    };
  }
  const locator = parsed.data;
  const base = { providerId: 'clickhouse', connectionId: input.connectionId, capabilities };
  if (locator.kind === 'database') return jsonAnswer({ kind: locator.kind, locator, ...base });
  try {
    const description = await catalog.describe(input.connectionId, locator, signal);
    return jsonAnswer({ kind: locator.kind, ...base, description });
  } catch (error) {
    return catalogFailure('describe the object', error);
  }
}
