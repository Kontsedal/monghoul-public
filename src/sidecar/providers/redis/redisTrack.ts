/**
 * Every telemetry payload of Redis in one place: the run's command counts, the Test Connection's server facts and the key export's
 * counts. No event names the engine; each carries `provider: 'redis'`. A payload holds
 * only the names of `REDIS_TELEMETRY_FIELDS`, and each value is a boolean, a number or a word of a
 * fixed set: never a key, a pattern, a value, a host, a profile name or a database name.
 */

import { classifyRedisCommand } from '@shared/providers/redis/redisClassify';
import type { RedisExportSummary } from '@shared/providers/redis/redisKeysExport';
import { tokenizeRedisText } from '@shared/providers/redis/redisTokens';
import { docCountBucket, durationBucket } from '../../telemetry';

/** Every property name a Redis payload may hold; a test holds each payload to it. */
export const REDIS_TELEMETRY_FIELDS: ReadonlySet<string> = new Set([
  'provider',
  'success',
  'origin',
  'duration_bucket',
  'doc_count_bucket',
  'error_category',
  'read_commands',
  'write_commands',
  'in_block',
  'has_ssh',
  'has_ssl',
  'server_kind',
  'server_major',
  'format',
  'skipped_bucket'
]);

/**
 * The read and write commands of a run's text, and whether it is a `MULTI` block: each
 * line the table knows counts once, a block's inner commands each count, and a refused or broken
 * line counts as neither. The text is read here and dropped; only the numbers leave.
 */
export function redisCommandCounts(text: string): {
  read_commands: number;
  write_commands: number;
  in_block: boolean;
} {
  let reads = 0;
  let writes = 0;
  let block = false;
  for (const line of tokenizeRedisText(text)) {
    if (!line.ok || line.args.length === 0) continue;
    const name = new TextDecoder().decode(line.args[0]).toUpperCase();
    // MULTI marks a block; it, EXEC and DISCARD are no read or write of their own, and the
    // classifier refuses them alone.
    if (name === 'MULTI') block = true;
    const classified = classifyRedisCommand(line.args);
    if (!classified.ok) continue;
    if (classified.commandClass === 'read') reads++;
    else writes++;
  }
  return { read_commands: reads, write_commands: writes, in_block: block };
}

/** A run's payload, before its outcome's fields: the engine, the time, the origin, the counts. */
export function redisRunBase(text: string, origin: string, durationMs: number) {
  return {
    provider: 'redis',
    duration_bucket: durationBucket(durationMs),
    origin,
    ...redisCommandCounts(text)
  };
}

/** Test Connection's server facts: `redis` or `valkey`, and the major version as a number. */
export function redisTestFields(answer: { serverKind: 'redis' | 'valkey'; serverVersion: string }) {
  const major = Number.parseInt(answer.serverVersion, 10);
  return {
    server_kind: answer.serverKind,
    ...(Number.isSafeInteger(major) && major >= 0 ? { server_major: major } : {})
  };
}

/** `import:completed` of Import keys: the keys written and not written as buckets. */
export function redisKeysImportPayload(written: number, skipped: number, durationMs: number) {
  return {
    provider: 'redis',
    format: 'jsonl',
    doc_count_bucket: docCountBucket(written),
    duration_bucket: durationBucket(durationMs),
    skipped_bucket: docCountBucket(skipped)
  };
}

/** `export:completed` of Export keys: the keys written and skipped as buckets. */
export function redisKeysExportPayload(summary: RedisExportSummary, durationMs: number) {
  const skipped = Object.values(summary.skipped).reduce((sum, count) => sum + count, 0);
  return {
    provider: 'redis',
    format: 'jsonl',
    doc_count_bucket: docCountBucket(summary.keys),
    duration_bucket: durationBucket(durationMs),
    skipped_bucket: docCountBucket(skipped)
  };
}
