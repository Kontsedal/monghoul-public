import type { RedisDatabasePage } from '@shared/providers/redis/redisCatalog';
import { RD_DATABASE } from '@shared/providers/redis/redisLimits';
import {
  PASSWORD_REQUIRED,
  PasswordRequiredError
} from '../../../providers/profile/sessionPasswords';
import type { RedisCatalog } from '../../../providers/redis/catalog/redisCatalogService';
import { jsonAnswer } from '../../answers/toolAnswers';
import type { MCPToolResult } from '../../approval/approvalBroker';

/**
 * The Redis side of the browsing tools. A Redis connection lists its numbered databases and
 * nothing under them: keys are not resources, and `redis_scan_keys` reads them. `resource_list` reads the databases live
 * (`refresh: true`), which also fills the cache the sidebar and the AI Access picker read;
 * `resource_describe` of one database reads the cache only. An answer never names the profile's
 * own database, the server's count or how far the counts reached: those can name an index the
 * scope hides.
 */

/** The catalog the browsing arms read: the database list. */
export type McpRedisListing = Pick<RedisCatalog, 'listDatabases'>;

/** The catalog the Redis MCP tools may read: the databases, the scan and a key. */
export type McpRedisCatalog = Pick<RedisCatalog, 'listDatabases' | 'scan' | 'inspect'>;

/** The refusal of a level under a database. */
export const REDIS_NO_LISTING_TEXT =
  'A Redis database has no listing: keys are not resources. Scan them with redis_scan_keys.';

/** The refusal of another engine's listing arguments. */
export const REDIS_LIST_ARGUMENTS_TEXT =
  'schema, pageToken and showSystem are not Redis arguments: a Redis connection lists its databases in one page.';

/** The refusal of a collection or a locator. */
export const REDIS_DESCRIBE_ARGUMENTS_TEXT =
  'A Redis database is named by dbName. It has no collection and no locator.';

/** The refusal of a `dbName` that is not a database index, in every Redis tool. */
export const REDIS_INDEX_TEXT = `dbName must be a Redis database index as text, such as "0", from 0 to ${RD_DATABASE.max}.`;

/** The canonical index text: no sign, no leading zero. */
const INDEX = /^(0|[1-9][0-9]{0,4})$/;

/** The database index `text` names, or null when it is not one in its canonical form. */
export function redisIndexOf(text: string): number | null {
  if (!INDEX.test(text)) return null;
  const index = Number(text);
  return index <= RD_DATABASE.max ? index : null;
}

/**
 * A tool's failure: a password the session lacks in fixed words, else the catalog's words, with
 * `scrub` applied to them (a key read replaces the key in them).
 */
export function redisFailure(
  action: string,
  error: unknown,
  scrub: (text: string) => string = (text) => text
): MCPToolResult {
  if (error instanceof PasswordRequiredError) {
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            status: 'error',
            code: PASSWORD_REQUIRED,
            message: 'This Redis connection needs its password. Enter it in Monghoul first.'
          })
        }
      ],
      isError: true
    };
  }
  const code = (error as { code?: unknown }).code;
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          status: 'error',
          ...(typeof code === 'string' ? { code } : {}),
          message: scrub(`Failed to ${action}: ${(error as Error).message}`)
        })
      }
    ],
    isError: true
  };
}

/** One database as an answer: the counts a source read, `null` when nothing counted it. */
function itemOf(item: RedisDatabasePage['items'][number]): Record<string, unknown> {
  const counted = item.metadata.source !== 'none';
  return {
    name: item.name,
    kind: 'database',
    keys: counted ? item.metadata.keys : null,
    expires: counted && item.metadata.source === 'info' ? item.metadata.expires : null,
    countSource: item.metadata.source
  };
}

export async function listRedisResources(
  catalog: McpRedisListing,
  input: { connectionId: string; dbName?: string },
  filterDatabases: (names: string[]) => string[],
  signal?: AbortSignal
): Promise<MCPToolResult> {
  if (input.dbName !== undefined) {
    return { content: [{ type: 'text', text: REDIS_NO_LISTING_TEXT }], isError: true };
  }
  try {
    const page = await catalog.listDatabases(
      { connectionId: input.connectionId, providerId: 'redis', refresh: true },
      signal
    );
    const allowed = new Set(filterDatabases(page.items.map((item) => item.name)));
    return jsonAnswer({
      providerId: 'redis',
      parent: null,
      items: page.items.filter((item) => allowed.has(item.name)).map(itemOf),
      nextToken: null,
      cut: page.cut
    });
  } catch (error) {
    return redisFailure('list the databases', error);
  }
}

export async function describeRedisResource(
  catalog: McpRedisListing,
  input: { connectionId: string; dbName: string },
  capabilities: readonly string[],
  signal?: AbortSignal
): Promise<MCPToolResult> {
  if (redisIndexOf(input.dbName) === null) {
    return { content: [{ type: 'text', text: REDIS_INDEX_TEXT }], isError: true };
  }
  const base = {
    kind: 'database',
    providerId: 'redis',
    connectionId: input.connectionId,
    database: input.dbName
  };
  try {
    // The cache only: a describe never reaches the server.
    const page = await catalog.listDatabases(
      { connectionId: input.connectionId, providerId: 'redis', refresh: false },
      signal
    );
    // Before any listing the cache answers the profile's own database with no counts: not cached.
    const item =
      page.listedAt === null ? undefined : page.items.find((each) => each.name === input.dbName);
    if (!item) return jsonAnswer({ ...base, cached: false, capabilities });
    const { name: _name, kind: _kind, ...counts } = itemOf(item);
    return jsonAnswer({ ...base, cached: true, ...counts, capabilities });
  } catch (error) {
    return redisFailure('describe the database', error);
  }
}
