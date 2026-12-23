/**
 * The block of one imported key and how its replies end: pure. The run sends `MULTI`, the block,
 * `EXEC` in one pipeline.
 *
 * - replace mode puts `UNLINK key` first, so the old value and the new one never mix; its reply
 *   says whether a key was replaced.
 * - The value goes in commands of at most 500 parts. A stream gets one XADD an entry; an empty
 *   stream is made by `XGROUP CREATE ... MKSTREAM` and its group destroyed in the same block.
 * - The TTL is `PEXPIRE` last, in the same block, so a key never lands without it.
 */
import type { RedisImportMode } from '@shared/providers/redis/redisKeysImport';
import type { RedisReply } from '../client/redisReplies';
import type { RedisImportRecord } from './redisKeysImportLines';

/** The most parts one command of the block writes. */
export const IMPORT_CHUNK = 500;

const word = (text: string) => new TextEncoder().encode(text);
const EMPTY_GROUP = word('monghoul-import');

/** `name key` and the parts, in commands of at most `IMPORT_CHUNK` parts. */
function chunked(name: string, key: Uint8Array, parts: Uint8Array[][]): Uint8Array[][] {
  const commands: Uint8Array[][] = [];
  for (let at = 0; at < parts.length; at += IMPORT_CHUNK) {
    commands.push([word(name), key, ...parts.slice(at, at + IMPORT_CHUNK).flat()]);
  }
  return commands;
}

/** The commands of one key, with no MULTI and EXEC. */
export function redisImportBlock(record: RedisImportRecord, mode: RedisImportMode): Uint8Array[][] {
  const { key, value } = record;
  const commands: Uint8Array[][] = mode === 'replace' ? [[word('UNLINK'), key]] : [];
  switch (value.type) {
    case 'string':
      commands.push([word('SET'), key, value.bytes]);
      break;
    case 'json':
      commands.push([word('JSON.SET'), key, word('$'), value.bytes]);
      break;
    case 'hash':
      commands.push(...chunked('HSET', key, value.fields));
      break;
    case 'list':
      commands.push(
        ...chunked(
          'RPUSH',
          key,
          value.items.map((one) => [one])
        )
      );
      break;
    case 'set':
      commands.push(
        ...chunked(
          'SADD',
          key,
          value.items.map((one) => [one])
        )
      );
      break;
    case 'zset':
      commands.push(
        ...chunked(
          'ZADD',
          key,
          value.members.map(([member, score]) => [word(score), member])
        )
      );
      break;
    case 'stream':
      if (value.entries.length === 0) {
        commands.push([
          word('XGROUP'),
          word('CREATE'),
          key,
          EMPTY_GROUP,
          word('$'),
          word('MKSTREAM')
        ]);
        commands.push([word('XGROUP'), word('DESTROY'), key, EMPTY_GROUP]);
      }
      for (const entry of value.entries) {
        commands.push([word('XADD'), key, word(entry.id), ...entry.fields.flat()]);
      }
      break;
  }
  if (record.ttlMs !== null) commands.push([word('PEXPIRE'), key, word(record.ttlMs)]);
  return commands;
}

/** How one key's block ended. */
export type RedisImportOutcome =
  | { kind: 'written'; replaced: boolean }
  | { kind: 'conflict' }
  | { kind: 'denied'; prefix: string }
  | { kind: 'unsupported' }
  | { kind: 'failed'; prefix: string }
  | { kind: 'stop'; prefix: string; message: string };

/** The errors after which the server takes no write: the run ends. */
const STOPS = new Set(['OOM', 'READONLY', 'MISCONF', 'LOADING', 'BUSY', 'NOAUTH', 'MASTERDOWN']);

const errorWords = (reply: Extract<RedisReply, { kind: 'error' }>) =>
  new TextDecoder().decode(reply.bytes);
const prefixOf = (words: string) => words.split(' ', 1)[0] ?? 'ERR';

export function errorOutcome(reply: Extract<RedisReply, { kind: 'error' }>): RedisImportOutcome {
  const words = errorWords(reply);
  const prefix = prefixOf(words);
  if (STOPS.has(prefix)) return { kind: 'stop', prefix, message: words };
  if (prefix === 'NOPERM') return { kind: 'denied', prefix };
  if (/unknown command/i.test(words)) return { kind: 'unsupported' };
  return { kind: 'failed', prefix };
}

/**
 * The outcome of the replies of `[MULTI, ...block, EXEC]`: a queue-time error first (the block
 * did not run), then EXEC null (a watched key changed), then an error inside EXEC (the block ran,
 * and the key may be written in part).
 */
export function classifyImportReplies(
  replies: readonly RedisReply[],
  mode: RedisImportMode
): RedisImportOutcome {
  const queued = replies.slice(0, -1);
  const refused = queued.find((reply) => reply.kind === 'error');
  if (refused?.kind === 'error') return errorOutcome(refused);
  const exec = replies.at(-1);
  if (!exec || exec.kind === 'null') return { kind: 'conflict' };
  if (exec.kind === 'error') return errorOutcome(exec);
  const items = exec.kind === 'array' ? exec.items : [];
  const failed = items.find((item) => item.kind === 'error');
  if (failed?.kind === 'error') return errorOutcome(failed);
  const first = items[0];
  const replaced = mode === 'replace' && first?.kind === 'integer' && first.text === '1';
  return { kind: 'written', replaced };
}
