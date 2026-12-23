/**
 * Opens the read draft that checks the keys of a write with an unknown outcome: a new console tab
 * on the write's connection and database, that runs nothing. At most ten keys go in; a toast says
 * when more were cut. The title names the first key, so two drafts are told apart:
 * `Check user:1`, `Check user:1 and 2 more`.
 */
import type { AppDeps } from '@renderer/platform/deps';
import { redisBytesTokens } from '@shared/providers/redis/redisBytesText';
import {
  CHECK_KEYS_MAX,
  type RedisCheckKey,
  redisCheckDraftText
} from '@shared/providers/redis/redisCheckDraft';
import { openRedisConsole } from './openRedisConsole';

export const NO_CHECK_KEYS_TEXT = 'This command names no key to check.';

/** The title of every Check keys button: it opens a tab, as Open in Tab says. */
export const CHECK_KEYS_TITLE = 'Open the reads of the keys in a new console tab. It runs nothing.';

/** The most characters of the first key in the title; a longer key is cut with an ellipsis. */
const TITLE_KEY_CHARS = 40;

/** The draft's tab title: the first key as the key list shows it, and how many more. */
export function checkTitleOf(keys: readonly RedisCheckKey[]): string {
  let name = '';
  for (const token of redisBytesTokens(keys[0]?.key ?? new Uint8Array())) {
    if (name.length + token.length > TITLE_KEY_CHARS) {
      name += '…';
      break;
    }
    name += token;
  }
  const first = name === '' ? '""' : name;
  return keys.length > 1 ? `Check ${first} and ${keys.length - 1} more` : `Check ${first}`;
}

export async function openRedisCheck(
  deps: Pick<AppDeps, 'trpc' | 'toast'>,
  target: { connectionId: string; database: number; keys: readonly RedisCheckKey[] }
): Promise<string | null> {
  const { keys } = target;
  if (keys.length === 0) {
    deps.toast.info(NO_CHECK_KEYS_TEXT);
    return null;
  }
  const shown = keys.slice(0, CHECK_KEYS_MAX);
  const id = await openRedisConsole(deps, {
    connectionId: target.connectionId,
    database: target.database,
    title: checkTitleOf(shown),
    text: redisCheckDraftText(shown)
  });
  if (id !== null && keys.length > shown.length) {
    deps.toast.info(`Showing the first ${shown.length} of ${keys.length} keys.`);
  }
  return id;
}
