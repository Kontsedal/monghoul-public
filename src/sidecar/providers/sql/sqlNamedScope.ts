/**
 * An assistant's database allowlist for the databases a SQL statement names: another database
 * after FROM or JOIN, or a table function, which can reach any, is
 * out of scope. It is a targeting rule, not a hard boundary. MCP's `query_execute` asks it of the
 * submitted text, and an approval asks it again of the text the user edited: a ClickHouse `{db:Identifier}` value can name another database. A read that sees
 * the queries of every database (`pg_stat_activity`, `system.processes`) is refused first under an
 * allowlist of some databases, in Redis's words.
 */
import { hasDatabaseAllowlist, isDatabaseAllowed, type MCPScope } from '@shared/mcp/mcpScope';
import { serverWideScopeRefusal } from '../assistant/serverWideScope';
import type { SqlProviderAdapter, SqlRunPlan } from './run/sqlProviders';

/**
 * The refusal of a statement an assistant may not run, or null: the engine's own refusal first
 * (`assistantRefusal`, SQLite's file path), then the allowlist's.
 */
export function assistantStatementRefusal(
  adapter: Pick<SqlProviderAdapter, 'namedTargets' | 'serverWideRead' | 'assistantRefusal'>,
  scope: MCPScope | null | undefined,
  connectionId: string,
  database: string,
  text: string,
  plan: SqlRunPlan
): string | null {
  return (
    adapter.assistantRefusal?.(text) ??
    namedScopeRefusal(adapter, scope, connectionId, database, text, plan)
  );
}

/**
 * The refusal of a statement that reads outside the allowlist, or null when it does not: a read
 * of the whole server, then a database or a table function the statement names.
 */
export function namedScopeRefusal(
  adapter: Pick<SqlProviderAdapter, 'namedTargets' | 'serverWideRead'>,
  scope: MCPScope | null | undefined,
  connectionId: string,
  database: string,
  text: string,
  plan: SqlRunPlan
): string | null {
  const serverWide = serverWideScopeRefusal(
    scope,
    connectionId,
    () => adapter.serverWideRead?.(text, database, plan) ?? null
  );
  if (serverWide !== null) return serverWide;
  if (!adapter.namedTargets || !hasDatabaseAllowlist(scope, connectionId)) return null;
  const named = adapter.namedTargets(text, plan);
  const outside = named?.databases.find((db) => !isDatabaseAllowed(scope, connectionId, db));
  const reason = !named
    ? 'the statement does not read as one Monghoul can check'
    : outside !== undefined
      ? `it reads database "${outside}", which is not on the allowlist`
      : named.tableFunctions.length > 0
        ? `its table function ${named.tableFunctions[0]}() can read any database`
        : null;
  if (reason === null) return null;
  return `Out of MCP scope: ${reason}. This connection allows only some databases (configured in Settings, AI Access).`;
}
