/**
 * The rows of the AI Access scope picker: one row per saved
 * profile of an engine this build registers, with its tri-state and its cached databases. A
 * MongoDB row reads MongoDB's catalog, a PostgreSQL, ClickHouse or Redis row the catalog cache,
 * Redis's as its numbered databases. Pure.
 */

import { cachedDatabaseNames } from '@renderer/data/queries/catalog/providerCatalog';
import type { SqlCachedDatabase } from '@renderer/data/queries/catalog/sqlCachedObjects';
import { redisDatabaseLabel } from '@renderer/features/sidebar/providerTrees/redis/sidebar.redisRows';
import type { MCPScope } from '@shared/mcp/mcpScope';
import { connectionScopeState, isDatabaseAllowed } from '@shared/mcp/mcpScope';
import type { MongoCachedResource } from '@shared/providers/mongodb/mongoCatalog';
import type { ProfileSummary } from '@shared/providers/mongodb/mongoProfileInput';
import type { MCPScopeRow } from './mcpModal.types';

/** A connection's cached databases: MongoDB's catalog, or the SQL catalog cache. */
function databasesOf(
  connection: Pick<ProfileSummary, 'id' | 'providerId'>,
  mongoResources: readonly MongoCachedResource[],
  sqlDatabases: readonly SqlCachedDatabase[]
): string[] {
  // A SQLite file has one database, main.
  if (connection.providerId === 'sqlite') return ['main'];
  const cached = sqlDatabases.filter((db) => db.connectionId === connection.id);
  // Redis's indexes in number order: the cache orders names as text, 10 before 2.
  if (connection.providerId === 'redis') {
    return cached.map((db) => db.name).sort((a, b) => Number(a) - Number(b));
  }
  if (connection.providerId === 'postgresql' || connection.providerId === 'clickhouse') {
    return cached.map((db) => db.name);
  }
  return cachedDatabaseNames(mongoResources, connection.id);
}

/** One row per profile an engine of this build serves, each with its tri-state and databases. */
export function scopeRowsOf(input: {
  profiles: readonly ProfileSummary[];
  mongoResources: readonly MongoCachedResource[];
  sqlDatabases: readonly SqlCachedDatabase[];
  scope: MCPScope;
  expanded: readonly string[];
}): MCPScopeRow[] {
  return input.profiles
    .filter((profile) => profile.availability !== 'unsupported')
    .map((profile) => ({
      connectionId: profile.id,
      providerId: profile.providerId,
      name: profile.name,
      color: profile.color ?? null,
      state: connectionScopeState(input.scope, profile.id),
      expanded: input.expanded.includes(profile.id),
      databases: databasesOf(profile, input.mongoResources, input.sqlDatabases).map((name) => ({
        name,
        // A Redis index reads as the tree names it, "db0", not a bare "0".
        ...(profile.providerId === 'redis' ? { label: redisDatabaseLabel(Number(name)) } : {}),
        allowed: isDatabaseAllowed(input.scope, profile.id, name)
      }))
    }));
}
