/**
 * The refusal of a read that sees every database of the server, for an assistant whose database
 * allowlist names some of a connection's databases. The scope guard reads a request's own database, so such a read would show what the
 * allowlist hides: Redis's `INFO` and `SLOWLOG GET`, PostgreSQL's `pg_stat_activity` and
 * ClickHouse's `system.processes`, which hold the queries of other databases. An assistant runs
 * one only with access to every database of the connection; the user's own run is unchanged.
 */
import { connectionScopeState, type MCPScope } from '@shared/mcp/mcpScope';

/**
 * Why an assistant may not run a read that sees the whole server, or null. `find` names the read
 * in the text, or gives null; it runs only under an allowlist of some databases.
 */
export function serverWideScopeRefusal(
  scope: MCPScope | null | undefined,
  connectionId: string,
  find: () => string | null
): string | null {
  if (connectionScopeState(scope, connectionId) !== 'partial') return null;
  const name = find();
  return name === null
    ? null
    : `${name} reads the whole server, every database included. An assistant runs it only with access to every database of this connection.`;
}
