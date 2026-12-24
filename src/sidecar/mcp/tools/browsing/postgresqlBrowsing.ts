import type { PostgresqlCatalogItem } from '@shared/providers/postgresql/postgresqlCatalog';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import type { PostgresqlPin } from '@shared/providers/postgresql/postgresqlPin';
import type { PostgresqlCatalog } from '../../../providers/postgresql/catalog/postgresqlCatalog';
import { postgresqlLocatorSchema } from '../../../providers/postgresql/contract/postgresqlLocator';
import { jsonAnswer } from '../../answers/toolAnswers';
import type { MCPToolResult } from '../../approval/approvalBroker';

/**
 * The PostgreSQL side of the browsing and pin tools.
 *
 * `resource_list` lists one level of the native catalog through the sidebar's own listing
 * (`PostgresqlCatalog.listChildren` with `refresh`, which writes the catalog cache): the
 * databases, a database's schemas, or a schema's objects, one page of at most 200 with a
 * `nextToken`. It stops at relations and routines, as MongoDB's stops at collections; a
 * relation's columns and keys come from `resource_describe`. No object runs and no value of a row
 * is read.
 */

export const MCP_CATALOG_PAGE_SIZE = 200;

/** The catalog an MCP tool may read: the listing and the description. */
export type McpPostgresqlCatalog = Pick<PostgresqlCatalog, 'listChildren' | 'describe'>;

/** One listed object: its name, kind and locator, and the estimates the listing has. */
function itemOf(item: PostgresqlCatalogItem): Record<string, unknown> {
  const { kind: _kind, ...metadata } = item.metadata;
  return { name: item.name, kind: item.kind, locator: item.locator, ...metadata };
}

/** A tool's failure: the error's code when it has one, and its message. */
export function catalogFailure(action: string, error: unknown): MCPToolResult {
  const code = (error as { code?: unknown }).code;
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          status: 'error',
          ...(typeof code === 'string' ? { code } : {}),
          message: `Failed to ${action}: ${(error as Error).message}`
        })
      }
    ],
    isError: true
  };
}

/** The parent locator of a listing: none, a database, or a schema of a database. */
function parentOf(
  dbName: string | undefined,
  schema: string | undefined
): Extract<PostgresqlLocator, { kind: 'database' | 'schema' }> | null {
  if (dbName === undefined) return null;
  if (schema === undefined) {
    return { version: 1, providerId: 'postgresql', kind: 'database', database: dbName };
  }
  return { version: 1, providerId: 'postgresql', kind: 'schema', database: dbName, schema };
}

export async function listPostgresqlResources(
  catalog: McpPostgresqlCatalog,
  input: {
    connectionId: string;
    dbName?: string;
    schema?: string;
    pageToken?: string;
    showSystem?: boolean;
  },
  filterDatabases: (names: string[]) => string[],
  signal?: AbortSignal
): Promise<MCPToolResult> {
  if (input.schema !== undefined && input.dbName === undefined) {
    return { content: [{ type: 'text', text: 'schema needs dbName.' }], isError: true };
  }
  // An empty name would reach the driver, which takes the server's default database for it, and
  // pass the scope guard, which reads an empty database as none.
  if (input.dbName === '' || input.schema === '') {
    return {
      content: [{ type: 'text', text: 'dbName and schema must not be empty.' }],
      isError: true
    };
  }
  const parent = parentOf(input.dbName, input.schema);
  try {
    const page = await catalog.listChildren(
      {
        connectionId: input.connectionId,
        providerId: 'postgresql',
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
      providerId: 'postgresql',
      parent,
      items: items.map(itemOf),
      nextToken: page.nextToken,
      ...(page.listingError === undefined ? {} : { listingError: page.listingError })
    });
  } catch (error) {
    return catalogFailure('list the catalog', error);
  }
}

export async function describePostgresqlResource(
  catalog: McpPostgresqlCatalog,
  input: { connectionId: string; locator: unknown },
  capabilities: readonly string[],
  signal?: AbortSignal
): Promise<MCPToolResult> {
  const parsed = postgresqlLocatorSchema.safeParse(input.locator);
  if (!parsed.success) {
    return {
      content: [{ type: 'text', text: 'locator is not a PostgreSQL locator from resource_list.' }],
      isError: true
    };
  }
  const locator = parsed.data;
  const base = { providerId: 'postgresql', connectionId: input.connectionId, capabilities };
  if (locator.kind === 'database' || locator.kind === 'schema') {
    return jsonAnswer({ kind: locator.kind, locator, ...base });
  }
  try {
    const description = await catalog.describe(input.connectionId, locator, signal);
    return jsonAnswer({ kind: locator.kind, ...base, description });
  } catch (error) {
    return catalogFailure('describe the object', error);
  }
}

/** A PostgreSQL pin as `pin_list` shows it, with its database for the scope filter. */
export function pinRow(pin: PostgresqlPin) {
  return {
    connectionId: pin.connectionId,
    providerId: pin.providerId,
    dbName: pin.locator.database,
    locator: pin.locator,
    displayName: pin.displayName,
    state: pin.state,
    pinnedAt: pin.pinnedAt
  };
}
