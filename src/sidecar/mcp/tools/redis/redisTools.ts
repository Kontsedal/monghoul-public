import type { McpServer as MCPServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { providerRegistry } from '../../../providers/providerRegistry';
import { mcpHasFeature } from '../../access/mcpProviders';
import {
  capabilityUnavailable,
  PROFILE_NOT_FOUND_ANSWER,
  providerUnavailable
} from '../../answers/toolAnswers';
import type { MCPToolContext } from '../../mcpToolContext';
import { readKeyShape, readRedisKeyTool } from './redisReadKey';
import { scanKeysShape, scanRedisKeys } from './redisScanKeys';

/**
 * The Redis tools: reads of keys, in the
 * `redis` category. Each is registered in every build; with no Redis in the build a call answers
 * `PROVIDER_UNAVAILABLE`. The provider gate refuses another engine's connection before the
 * handler, and the scope guard reads `connectionId` and `dbName` before that.
 */

/** Whether a Redis tool may answer for the connection, or the answer when it may not. */
async function redisTarget(
  deps: MCPToolContext,
  connectionId: string
): Promise<ReturnType<typeof capabilityUnavailable> | null> {
  const providerId = await deps.profileService.providerOf(connectionId);
  if (providerId === undefined) return PROFILE_NOT_FOUND_ANSWER;
  if (!providerRegistry.has(providerId)) return providerUnavailable(connectionId, providerId);
  if (!mcpHasFeature(providerId, 'catalog') || !deps.redisCatalog) {
    return capabilityUnavailable(providerId, 'catalog');
  }
  return null;
}

export function registerRedisTools(server: MCPServer, deps: MCPToolContext) {
  server.tool(
    'redis_scan_keys',
    'Scan the keys of a Redis database with SCAN, one batch a call: never KEYS. pattern is a MATCH glob such as "user:*" (sent as data, not a command), type keeps one key type, and cursor is the text a previous answer gave ("0" starts a new scan). An answer holds about limit new keys (1 to 1000, default 200): each SCAN call asks for no more than the keys left, but COUNT is a hint, so a batch can hold a few more. It also holds the next cursor; done is true when the cursor is "0". No total is known, and SCAN can give a key twice across calls. A key is {key} (UTF-8 text) or {keyBase64} (its bytes as base64); pass it to redis_read_key as it is. A key over 2 KiB is listed as {tooLong: true, size, keyPrefix} or keyPrefixBase64, its first 256 bytes; redis_read_key cannot read it.',
    scanKeysShape,
    async (args, extra) => {
      const refused = await redisTarget(deps, args.connectionId);
      if (refused) return refused;
      if (!deps.redisCatalog) return capabilityUnavailable('redis', 'catalog');
      return scanRedisKeys(deps.redisCatalog, args, extra.signal);
    }
  );

  server.tool(
    'redis_read_key',
    'Read one Redis key: its type, TTL (pttl in milliseconds as text, -1 for none), encoding, size and memory, and one page of its value. Give the key as key (UTF-8 text) or keyBase64, as redis_scan_keys gave it, at most 2 KiB. A string is {shape: "string", text} or {base64, bytes}; a hash, list, set, sorted set or stream is {shape: "table", columns, rows}, each cell the exact text, null, or {base64, bytes} for bytes that are not text, with cut: true for a cut value; numbers stay text. The columns of a stream are its field names as display text. For the next page pass page.next as cursor with expect set to the type. pageSize is 10 to 1000 (default 100); path reads a part of a JSON key. state is ok, gone, denied, changed (the type is no longer expect: read again from cursor "0"), error or too-large.',
    readKeyShape,
    async (args, extra) => {
      const refused = await redisTarget(deps, args.connectionId);
      if (refused) return refused;
      if (!deps.redisCatalog) return capabilityUnavailable('redis', 'catalog');
      return readRedisKeyTool(deps.redisCatalog, args, extra.signal);
    }
  );
}
