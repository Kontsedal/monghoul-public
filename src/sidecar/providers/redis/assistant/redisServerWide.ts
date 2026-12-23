/**
 * The Redis reads that see the whole server. `SLOWLOG GET` and `ACL LOG` hold the keys and the values of commands on every database,
 * `INFO` and `MEMORY STATS` name every database with keys and its key count, and `CLIENT LIST`
 * names the database of every client. The scope guard reads a request's own database, so under
 * an allowlist that names some of a connection's databases these commands would show what the
 * allowlist hides. An assistant runs them only with access to every database of the connection;
 * the user's console is unchanged.
 */
import type { MCPScope } from '@shared/mcp/mcpScope';
import { classifyRedisCommand } from '@shared/providers/redis/redisClassify';
import { tokenizeRedisText } from '@shared/providers/redis/redisTokens';
import { serverWideScopeRefusal } from '../../assistant/serverWideScope';

/** The table's names of the commands that read the whole server. */
export const REDIS_SERVER_WIDE = new Set([
  'ACL LOG',
  'CLIENT LIST',
  'INFO',
  'MEMORY STATS',
  'SLOWLOG GET'
]);

/** The first command of `text` that reads the whole server, a block's inner ones too, or null. */
export function serverWideCommandOf(text: string): string | null {
  for (const line of tokenizeRedisText(text)) {
    if (!line.ok) continue;
    const classified = classifyRedisCommand(line.args);
    if (classified.ok && REDIS_SERVER_WIDE.has(classified.name)) return classified.name;
  }
  return null;
}

/**
 * Why an assistant may not run `text` on `connectionId` under `scope`, or null: a command that
 * reads the whole server, while the allowlist names some of the connection's databases.
 */
export function redisScopeRefusal(
  scope: MCPScope | null | undefined,
  connectionId: string,
  text: string
): string | null {
  return serverWideScopeRefusal(scope, connectionId, () => serverWideCommandOf(text));
}
