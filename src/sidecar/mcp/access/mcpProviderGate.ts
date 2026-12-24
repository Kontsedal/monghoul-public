/**
 * The provider of each connection a tool call names, checked once for every tool.
 *
 * Most tools are MongoDB tools. A call that names a connection of a provider this build does not
 * register answers PROVIDER_UNAVAILABLE, and one of a registered provider the tool does not serve
 * answers CAPABILITY_UNAVAILABLE. The wrapper asks after the scope guard, so an out-of-scope
 * connection does not reveal its provider, and before the write-protection guard, the policy and
 * the handler, so no approval is raised and no client opens.
 */

import { CAPABILITY_UNAVAILABLE, PROVIDER_UNAVAILABLE } from '@shared/providers/providerErrors';
import { providerRegistry } from '../../providers/providerRegistry';
import { TARGET_ARGS } from './mcpTargetArgs';

/**
 * The tools that answer for any provider themselves: `resource_describe` describes a connection
 * of any registered provider with its features, and `resource_list` names the catalog feature it
 * lacks.
 */
const ANSWERS_ITS_OWN_PROVIDER = new Set(['resource_describe', 'resource_list']);

/**
 * The tools that serve a connection of each engine other than MongoDB: the common tools that
 * serve it, and the engine's own tools. Every other tool that names such a connection is a tool
 * of another engine and answers CAPABILITY_UNAVAILABLE.
 */
const SERVES: Readonly<Record<string, ReadonlySet<string>>> = {
  postgresql: new Set([
    'pin_list',
    'pin_set',
    'workspace_open',
    'query_execute',
    'query_explain',
    'favorite_save',
    // PostgreSQL's map tools serve PostgreSQL only.
    'postgresql_map_get',
    'postgresql_map_scan',
    'postgresql_map_open',
    'postgresql_map_join_path',
    'postgresql_map_findings',
    'postgresql_map_set_verdict'
  ]),
  // ClickHouse's reads and its map tools.
  clickhouse: new Set([
    'workspace_open',
    'query_execute',
    'query_explain',
    'clickhouse_map_get',
    'clickhouse_map_scan',
    'clickhouse_map_open',
    'clickhouse_map_join_path',
    'clickhouse_map_findings',
    'clickhouse_map_set_verdict'
  ]),
  // SQLite's reads, drafts and map tools; it has no pins or favorites of its own.
  sqlite: new Set([
    'workspace_open',
    'query_execute',
    'query_explain',
    'sqlite_map_get',
    'sqlite_map_scan',
    'sqlite_map_open',
    'sqlite_map_join_path',
    'sqlite_map_findings',
    'sqlite_map_set_verdict'
  ]),
  // Redis's key reads, and its commands through query_execute.
  redis: new Set(['redis_scan_keys', 'redis_read_key', 'query_execute'])
};

/**
 * The way that exists, for a common tool that does not serve an engine: the refusal names it.
 * A MongoDB connection reaches `query_explain`, which names MongoDB's way itself.
 */
const OTHER_WAY: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  query_explain: {
    redis:
      'query_explain reads the plans of PostgreSQL, ClickHouse and SQLite. Redis has no query plan: run the command with query_execute.'
  }
};

/** The engine names a tool's prefix gives, as its refusal says them. */
const ENGINE_NAMES: Readonly<Record<string, string>> = {
  postgresql: 'PostgreSQL',
  clickhouse: 'ClickHouse',
  sqlite: 'SQLite',
  redis: 'Redis'
};

/** The engine of a tool: its prefix's (`postgresql_`, `clickhouse_`), else MongoDB. */
function engineOfTool(name: string): string {
  const prefix = name.slice(0, name.indexOf('_'));
  return prefix in ENGINE_NAMES ? prefix : 'mongodb';
}

export interface ProviderRefusal {
  code: typeof PROVIDER_UNAVAILABLE | typeof CAPABILITY_UNAVAILABLE;
  connectionId: string;
  providerId: string;
  message: string;
}

/**
 * The refusal for the first connection the call names whose provider the tool cannot serve, or
 * `null`. A connection that does not exist is the tool's to answer ("Connection not found").
 */
export async function providerRefusal(
  providerOf: (connectionId: string) => Promise<string | undefined>,
  name: string,
  toolArgs: unknown
): Promise<ProviderRefusal | null> {
  if (ANSWERS_ITS_OWN_PROVIDER.has(name) || !toolArgs || typeof toolArgs !== 'object') {
    return null;
  }
  const args = toolArgs as Record<string, unknown>;
  for (const { connection } of TARGET_ARGS) {
    const connectionId = args[connection];
    if (typeof connectionId !== 'string' || connectionId === '') continue;
    const providerId = await providerOf(connectionId);
    if (providerId === undefined) continue;
    const engine = engineOfTool(name);
    const engineName = ENGINE_NAMES[engine] ?? 'MongoDB';
    // A SQL engine's tool refuses a MongoDB connection, as a MongoDB tool refuses a SQL one.
    if (providerId === 'mongodb') {
      if (engine === 'mongodb') continue;
      return {
        code: CAPABILITY_UNAVAILABLE,
        connectionId,
        providerId,
        message: `${name} is a ${engineName} tool, and connection ${connectionId} is a mongodb connection.`
      };
    }
    if (!providerRegistry.has(providerId)) {
      return {
        code: PROVIDER_UNAVAILABLE,
        connectionId,
        providerId,
        message: `Connection ${connectionId} is unavailable: this version of Monghoul cannot use its database type.`
      };
    }
    if (SERVES[providerId]?.has(name)) continue;
    // A common tool (no engine's prefix) that does not serve this engine.
    const common = engine === 'mongodb' && !name.startsWith('mongodb_');
    return {
      code: CAPABILITY_UNAVAILABLE,
      connectionId,
      providerId,
      message:
        OTHER_WAY[name]?.[providerId] ??
        (common
          ? `${name} does not serve a ${providerId} connection in this version.`
          : `${name} is a ${engineName} tool, and connection ${connectionId} is a ${providerId} connection.`)
    };
  }
  return null;
}
