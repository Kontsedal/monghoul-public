import type { SqliteCatalogItem } from '@shared/providers/sqlite/sqliteCatalog';
import type { SqliteCatalog } from '../../../providers/sqlite/catalog/sqliteCatalogService';
import { sqliteLocatorSchema } from '../../../providers/sqlite/catalog/sqliteLocator';
import { scrubSqlitePath } from '../../../providers/sqlite/run/sqlitePathGuard';
import { jsonAnswer } from '../../answers/toolAnswers';
import type { MCPToolResult } from '../../approval/approvalBroker';

/**
 * The SQLite side of the browsing tools, as ClickHouse's
 * (`clickhouseBrowsing.ts`) with one level less again: a SQLite profile has one database, `main`.
 * `resource_list` with no `dbName` lists `main` and reads no file; with `dbName: "main"` it lists
 * the file's tables, views, indexes and triggers in one page, through the sidebar's own listing
 * (`listChildren` with `refresh`, which writes the catalog cache). `resource_describe` with a
 * locator gives an object's columns, keys, indexes, triggers and its DDL. No object runs and no
 * value of a row is read. A text from the engine is scrubbed of the file's path first
 * (`scrubSqlitePath`).
 */

/** The catalog an MCP tool may read: the listing and the description. */
export type McpSqliteCatalog = Pick<SqliteCatalog, 'listChildren' | 'describe'>;

/** The refusal of the PostgreSQL-only level. */
export const SQLITE_NO_SCHEMA_TEXT =
  'schema is not a SQLite level: a SQLite connection has one database, main.';

/** The refusal of another database. */
export const SQLITE_ONLY_MAIN_TEXT = 'The only SQLite database is main.';

/** One listed object: its name, kind and locator, and the metadata the listing has. */
function itemOf(item: SqliteCatalogItem): Record<string, unknown> {
  const { kind: _kind, ...metadata } = item.metadata as { kind?: unknown } & Record<
    string,
    unknown
  >;
  return { name: item.name, kind: item.kind, locator: item.locator, ...metadata };
}

/** A tool's failure, as `catalogFailure`, with the file's path scrubbed from the message. */
function sqliteFailure(action: string, error: unknown, path: string | null): MCPToolResult {
  const code = (error as { code?: unknown }).code;
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          status: 'error',
          ...(typeof code === 'string' ? { code } : {}),
          message: scrubSqlitePath(`Failed to ${action}: ${(error as Error).message}`, path)
        })
      }
    ],
    isError: true
  };
}

export async function listSqliteResources(
  catalog: McpSqliteCatalog,
  input: { connectionId: string; dbName?: string },
  filterDatabases: (names: string[]) => string[],
  pathOf: () => Promise<string | null>,
  signal?: AbortSignal
): Promise<MCPToolResult> {
  if (input.dbName === '') {
    return { content: [{ type: 'text', text: 'dbName must not be empty.' }], isError: true };
  }
  // The one database, with no file read: a damaged file cannot fail the first call.
  if (input.dbName === undefined) {
    return jsonAnswer({
      providerId: 'sqlite',
      parent: null,
      items: filterDatabases(['main']).map((name) => ({ name, kind: 'database', locator: null })),
      nextToken: null
    });
  }
  if (input.dbName !== 'main') {
    return { content: [{ type: 'text', text: SQLITE_ONLY_MAIN_TEXT }], isError: true };
  }
  try {
    const page = await catalog.listChildren(
      { connectionId: input.connectionId, providerId: 'sqlite', refresh: true },
      signal
    );
    return jsonAnswer({
      providerId: 'sqlite',
      parent: 'main',
      items: page.items.map(itemOf),
      nextToken: null,
      complete: page.complete,
      ...(page.listingError === undefined
        ? {}
        : { listingError: scrubSqlitePath(page.listingError, await pathOf()) })
    });
  } catch (error) {
    return sqliteFailure('list the catalog', error, await pathOf());
  }
}

export async function describeSqliteResource(
  catalog: McpSqliteCatalog,
  input: { connectionId: string; locator: unknown },
  capabilities: readonly string[],
  pathOf: () => Promise<string | null>,
  signal?: AbortSignal
): Promise<MCPToolResult> {
  const parsed = sqliteLocatorSchema.safeParse(input.locator);
  if (!parsed.success) {
    return {
      content: [{ type: 'text', text: 'locator is not a SQLite locator from resource_list.' }],
      isError: true
    };
  }
  const locator = parsed.data;
  const base = { providerId: 'sqlite', connectionId: input.connectionId, capabilities };
  try {
    const description = await catalog.describe(input.connectionId, locator, signal);
    return jsonAnswer({ kind: locator.kind, ...base, description });
  } catch (error) {
    return sqliteFailure('describe the object', error, await pathOf());
  }
}
