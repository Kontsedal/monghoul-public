/**
 * The Redis console workspaces: a `console` tab of the
 * `Sessions` profile's db0, as `redisTabs.openConsole` makes one, empty or with commands typed.
 * A restored console reads nothing from the server, so a scene shows the text and the marks.
 */
import type { RedisTab } from '../../src/shared/providers/redis/redisTab';
import { SESSIONS_REDIS_ID } from './redisCatalog';
import { panel, workspace } from './workspace';

/** The db0 console, with `patch` over it. */
export const redisConsoleTab = (patch: Partial<RedisTab> = {}): RedisTab => ({
  id: 'tab-redis-console',
  type: 'redis',
  title: 'db0 console',
  order: 0,
  active: true,
  connectionId: SESSIONS_REDIS_ID,
  providerId: 'redis',
  database: '0',
  view: 'console',
  console: { text: '', requestRevision: 1 },
  ...patch
});

/** A new console: no text, no result. */
export const REDIS_CONSOLE_EMPTY = workspace([panel('panel-main', [redisConsoleTab()])]);

/**
 * An assistant's command under review: the console `query_execute`
 * opened, of origin `mcp`, with the command it asked to run.
 */
export const REDIS_CONSOLE_REVIEW = workspace([
  panel('panel-main', [
    redisConsoleTab({
      id: 'tab-redis-review',
      title: 'MCP Command (Review)',
      origin: 'mcp',
      console: { text: 'HGETALL session:7f3a', requestRevision: 1 }
    })
  ])
]);

/** An assistant's destructive write under review: a DEL of two keys. */
export const REDIS_CONSOLE_REVIEW_WRITE = workspace([
  panel('panel-main', [
    redisConsoleTab({
      id: 'tab-redis-review',
      title: 'MCP Command (Review)',
      origin: 'mcp',
      console: { text: 'DEL session:1 session:2', requestRevision: 1 }
    })
  ])
]);

/** An assistant's write to a write-protected connection under review. */
export const REDIS_CONSOLE_REVIEW_PROTECTED = workspace([
  panel('panel-main', [
    redisConsoleTab({
      id: 'tab-redis-review',
      title: 'MCP Command (Review)',
      origin: 'mcp',
      console: { text: 'SET session:1 logged-in', requestRevision: 1 }
    })
  ])
]);

/** Three commands, the second refused, the third a block: the band, the Run buttons and a mark. */
export const REDIS_CONSOLE_TYPED = workspace([
  panel('panel-main', [
    redisConsoleTab({
      console: {
        text: 'HGETALL user:1\nKEYS session:*\nMULTI\nGET cart:7\nTTL cart:7\nEXEC',
        requestRevision: 3
      }
    })
  ])
]);
