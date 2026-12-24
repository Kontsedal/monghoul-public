import type { McpServer as MCPServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { providerRegistry } from '../../../providers/providerRegistry';
import { mcpFeaturesOf, mcpHasFeature } from '../../access/mcpProviders';
import {
  capabilityUnavailable,
  jsonAnswer,
  PROFILE_NOT_FOUND_ANSWER,
  providerUnavailable
} from '../../answers/toolAnswers';
import type { MCPToolContext } from '../../mcpToolContext';
import {
  CLICKHOUSE_NO_SCHEMA_TEXT,
  describeClickhouseResource,
  listClickhouseResources
} from './clickhouseBrowsing';
import { describePostgresqlResource, listPostgresqlResources } from './postgresqlBrowsing';
import {
  describeRedisResource,
  listRedisResources,
  REDIS_DESCRIBE_ARGUMENTS_TEXT,
  REDIS_LIST_ARGUMENTS_TEXT
} from './redisBrowsing';
import {
  describeSqliteResource,
  listSqliteResources,
  SQLITE_NO_SCHEMA_TEXT,
  SQLITE_ONLY_MAIN_TEXT
} from './sqliteBrowsing';

/** The engines whose objects a locator names: their catalogs answer `resource_describe`. */
const LOCATOR_ENGINES = new Set(['postgresql', 'clickhouse', 'sqlite']);

/**
 * The provider of a profile that may answer a catalog tool: the not-found or the capability answer
 * when it may not, before any client or remote call.
 */
async function catalogProvider(
  deps: MCPToolContext,
  connectionId: string
): Promise<{ providerId: string } | { answer: ReturnType<typeof jsonAnswer> }> {
  const providerId = await deps.profileService.providerOf(connectionId);
  if (providerId === undefined) return { answer: PROFILE_NOT_FOUND_ANSWER };
  if (!providerRegistry.has(providerId)) {
    return { answer: providerUnavailable(connectionId, providerId) };
  }
  if (!mcpHasFeature(providerId, 'catalog')) {
    return { answer: capabilityUnavailable(providerId, 'catalog') };
  }
  return { providerId };
}

export function registerBrowsingTools(server: MCPServer, deps: MCPToolContext) {
  const { connectionService, catalogService, scope } = deps;
  /** A SQLite profile's file path, which only scrubs a text the engine wrote. */
  const sqlitePathOf = (connectionId: string) => () =>
    deps.profileService
      .sqliteTarget(connectionId)
      .then((target) => target.config.path)
      .catch(() => null);

  // It stops at collections: the index list stays a schema tool. A PostgreSQL connection lists
  // its native catalog one level at a time, and a ClickHouse connection too, with no schema level.
  server.tool(
    'resource_list',
    'Fetch the live list of databases from the server, or with dbName the collections of that database (MongoDB), its schemas (PostgreSQL), its tables, views, materialized views and dictionaries (ClickHouse), or the tables, views, indexes and triggers of the file (SQLite, whose one database is main). For PostgreSQL, dbName with schema lists the tables, views, routines, sequences and types of that schema. A PostgreSQL or ClickHouse listing has at most 200 items a page: pass nextToken as pageToken for the next page. Each PostgreSQL, ClickHouse or SQLite item has a locator for resource_describe. A Redis connection lists its numbered databases (the index as text, such as "0") with their key counts, in one page; keys are not resources.',
    {
      connectionId: z.string().describe('Connection ID'),
      dbName: z
        .string()
        .optional()
        .describe('Database name. Without it, the tool lists the databases.'),
      schema: z.string().optional().describe('PostgreSQL only: the schema to list. Needs dbName.'),
      pageToken: z
        .string()
        .optional()
        .describe('PostgreSQL and ClickHouse only: the nextToken of the page before'),
      showSystem: z
        .boolean()
        .optional()
        .describe(
          "PostgreSQL and ClickHouse only: list information_schema and the pg_ schemas too, or ClickHouse's system databases"
        )
    },
    async ({ connectionId, dbName, schema, pageToken, showSystem }, extra) => {
      const provider = await catalogProvider(deps, connectionId);
      if ('answer' in provider) return provider.answer;
      if (provider.providerId === 'postgresql') {
        if (!deps.postgresqlCatalog) return capabilityUnavailable(provider.providerId, 'catalog');
        return listPostgresqlResources(
          deps.postgresqlCatalog,
          {
            connectionId,
            ...(dbName === undefined ? {} : { dbName }),
            ...(schema === undefined ? {} : { schema }),
            ...(pageToken === undefined ? {} : { pageToken }),
            ...(showSystem === undefined ? {} : { showSystem })
          },
          (names) => scope.filterDatabases(connectionId, names),
          extra.signal
        );
      }
      if (provider.providerId === 'clickhouse') {
        if (schema !== undefined) {
          return { content: [{ type: 'text', text: CLICKHOUSE_NO_SCHEMA_TEXT }], isError: true };
        }
        if (!deps.clickhouseCatalog) return capabilityUnavailable(provider.providerId, 'catalog');
        return listClickhouseResources(
          deps.clickhouseCatalog,
          {
            connectionId,
            ...(dbName === undefined ? {} : { dbName }),
            ...(pageToken === undefined ? {} : { pageToken }),
            ...(showSystem === undefined ? {} : { showSystem })
          },
          (names) => scope.filterDatabases(connectionId, names),
          extra.signal
        );
      }
      // Redis's numbered databases, live, in one page; nothing under them.
      if (provider.providerId === 'redis') {
        if (schema !== undefined || pageToken !== undefined || showSystem !== undefined) {
          return { content: [{ type: 'text', text: REDIS_LIST_ARGUMENTS_TEXT }], isError: true };
        }
        if (!deps.redisCatalog) return capabilityUnavailable(provider.providerId, 'catalog');
        return listRedisResources(
          deps.redisCatalog,
          { connectionId, ...(dbName === undefined ? {} : { dbName }) },
          (names) => scope.filterDatabases(connectionId, names),
          extra.signal
        );
      }
      // SQLite's one database, main, listed in one page.
      if (provider.providerId === 'sqlite') {
        if (schema !== undefined) {
          return { content: [{ type: 'text', text: SQLITE_NO_SCHEMA_TEXT }], isError: true };
        }
        if (pageToken !== undefined || showSystem !== undefined) {
          return {
            content: [{ type: 'text', text: 'A SQLite listing has one page and no system level.' }],
            isError: true
          };
        }
        if (!deps.sqliteCatalog) return capabilityUnavailable(provider.providerId, 'catalog');
        return listSqliteResources(
          deps.sqliteCatalog,
          { connectionId, ...(dbName === undefined ? {} : { dbName }) },
          (names) => scope.filterDatabases(connectionId, names),
          sqlitePathOf(connectionId),
          extra.signal
        );
      }
      if (schema !== undefined || pageToken !== undefined || showSystem !== undefined) {
        return {
          content: [
            {
              type: 'text',
              text: 'schema is for PostgreSQL only, and pageToken and showSystem for PostgreSQL and ClickHouse.'
            }
          ],
          isError: true
        };
      }
      const connection = await connectionService.getById(connectionId);
      if (!connection) return PROFILE_NOT_FOUND_ANSWER;
      if (dbName === undefined) {
        try {
          await catalogService.refreshDatabases(connection);
          const synced = (await connectionService.getDatabases(connectionId)).map((db) => db.name);
          // The sync itself is what the user's own tree needs; the reply is trimmed
          // to the databases the scope allows.
          return jsonAnswer({ databases: scope.filterDatabases(connectionId, synced) });
        } catch (error) {
          return {
            content: [
              { type: 'text', text: `Failed to sync databases: ${(error as Error).message}` }
            ],
            isError: true
          };
        }
      }
      try {
        await catalogService.refreshCollections(connection, dbName);
        // The listing just committed, read on its own: the nested read hides a database whose
        // databases listing an endpoint edit left unverified.
        const collections = (await connectionService.getCollections(connectionId, dbName)).map(
          (c) => c.name
        );
        return jsonAnswer({ database: dbName, collections });
      } catch (error) {
        return {
          content: [
            { type: 'text', text: `Failed to sync collections: ${(error as Error).message}` }
          ],
          isError: true
        };
      }
    }
  );

  // It reads the cached tree only and never calls the server: identity,
  // kind and the provider's capabilities. A PostgreSQL or ClickHouse object is named by the
  // locator `resource_list` gave, and its columns, keys and indexes are read from the server's
  // catalog: nothing runs the object.
  server.tool(
    'resource_describe',
    "Describe a connection, a database or a collection from the app's cached tree: its kind, its type, and what the connection's database type supports. It does not call the server. For PostgreSQL, ClickHouse and SQLite, pass the locator of an item from resource_list: a table or view gives its columns, keys and indexes (ClickHouse: its engine, sorting, primary and partition keys and skip indexes; SQLite: also its triggers and its DDL), a routine its definition, read from the catalog without running anything. For Redis, dbName (an index as text) gives the cached key counts of that database.",
    {
      connectionId: z.string().describe('Connection ID'),
      dbName: z.string().optional().describe('Database name'),
      collectionName: z.string().optional().describe('Collection name. Needs dbName.'),
      locator: z
        .record(z.string(), z.unknown())
        .optional()
        .describe(
          'PostgreSQL, ClickHouse and SQLite only: the locator of an item from resource_list'
        )
    },
    async ({ connectionId, dbName, collectionName, locator }, extra) => {
      if (collectionName !== undefined && dbName === undefined) {
        return {
          content: [{ type: 'text', text: 'collectionName needs dbName.' }],
          isError: true
        };
      }
      const providerId = await deps.profileService.providerOf(connectionId);
      if (providerId === undefined) return PROFILE_NOT_FOUND_ANSWER;
      if (!providerRegistry.has(providerId)) return providerUnavailable(connectionId, providerId);
      const capabilities = mcpFeaturesOf(providerId);
      if (dbName === undefined && locator === undefined) {
        return jsonAnswer({ kind: 'connection', providerId, connectionId, capabilities });
      }
      // A Redis database from the cache, with no server read.
      if (providerId === 'redis') {
        if (dbName === undefined || collectionName !== undefined || locator !== undefined) {
          return {
            content: [{ type: 'text', text: REDIS_DESCRIBE_ARGUMENTS_TEXT }],
            isError: true
          };
        }
        if (!mcpHasFeature(providerId, 'catalog') || !deps.redisCatalog) {
          return capabilityUnavailable(providerId, 'catalog');
        }
        return describeRedisResource(
          deps.redisCatalog,
          { connectionId, dbName },
          capabilities,
          extra.signal
        );
      }
      if (LOCATOR_ENGINES.has(providerId) || locator !== undefined) {
        if (!LOCATOR_ENGINES.has(providerId) || collectionName !== undefined) {
          return {
            content: [
              {
                type: 'text',
                text: 'locator is for a PostgreSQL, ClickHouse or SQLite connection, and collectionName for a MongoDB one.'
              }
            ],
            isError: true
          };
        }
        // SQLite has one database, main, and its locator names none.
        if (providerId === 'sqlite') {
          if (dbName !== undefined && dbName !== 'main') {
            return { content: [{ type: 'text', text: SQLITE_ONLY_MAIN_TEXT }], isError: true };
          }
          if (locator === undefined) {
            return jsonAnswer({
              kind: 'database',
              providerId,
              connectionId,
              database: 'main',
              capabilities
            });
          }
          if (!deps.sqliteCatalog) return capabilityUnavailable(providerId, 'catalog');
          return describeSqliteResource(
            deps.sqliteCatalog,
            { connectionId, locator },
            capabilities,
            sqlitePathOf(connectionId),
            extra.signal
          );
        }
        // The scope guard read `dbName`, or the locator's database when no `dbName` was given.
        if (locator !== undefined && dbName !== undefined && locator['database'] !== dbName) {
          return {
            content: [{ type: 'text', text: "dbName must be the locator's database." }],
            isError: true
          };
        }
        const named = locator ?? { version: 1, providerId, kind: 'database', database: dbName };
        if (providerId === 'clickhouse') {
          if (!deps.clickhouseCatalog) return capabilityUnavailable(providerId, 'catalog');
          return describeClickhouseResource(
            deps.clickhouseCatalog,
            { connectionId, locator: named },
            capabilities,
            extra.signal
          );
        }
        if (!deps.postgresqlCatalog) return capabilityUnavailable(providerId, 'catalog');
        return describePostgresqlResource(
          deps.postgresqlCatalog,
          { connectionId, locator: named },
          capabilities,
          extra.signal
        );
      }
      if (dbName === undefined) return PROFILE_NOT_FOUND_ANSWER;
      if (!mcpHasFeature(providerId, 'catalog')) {
        return capabilityUnavailable(providerId, 'catalog');
      }
      if (collectionName === undefined) {
        const cached = (await connectionService.getDatabases(connectionId)).some(
          (db) => db.name === dbName
        );
        return jsonAnswer({
          kind: 'database',
          providerId,
          connectionId,
          database: dbName,
          cached,
          capabilities
        });
      }
      const row = (await connectionService.getCollections(connectionId, dbName)).find(
        (c) => c.name === collectionName
      );
      return jsonAnswer({
        kind: 'collection',
        providerId,
        connectionId,
        database: dbName,
        collection: collectionName,
        cached: row !== undefined,
        ...(row === undefined ? {} : { collectionType: row.type }),
        capabilities
      });
    }
  );

  server.tool(
    'mongodb_index_list',
    'Fetch the live index list for a collection. Returns indexes with keys, sizes, and access stats.',
    {
      connectionId: z.string().describe('Connection ID'),
      dbName: z.string().describe('Database name'),
      collectionName: z.string().describe('Collection name')
    },
    async ({ connectionId, dbName, collectionName }) => {
      const connection = await connectionService.getById(connectionId);
      if (!connection) return PROFILE_NOT_FOUND_ANSWER;
      try {
        await catalogService.refreshIndexes(connection, dbName, collectionName);
        const indexes = await connectionService.getIndexes(connectionId, dbName, collectionName);
        return jsonAnswer({ collection: collectionName, indexes });
      } catch (error) {
        return {
          content: [{ type: 'text', text: `Failed to sync indexes: ${(error as Error).message}` }],
          isError: true
        };
      }
    }
  );
}
