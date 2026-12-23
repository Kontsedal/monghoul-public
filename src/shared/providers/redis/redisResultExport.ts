/**
 * The export of a Redis console's stored result: its formats, whether it holds a cut value, its
 * count, and its typed JSON. Pure. A flat reply has a table (`entry`, `value`) for CSV, TSV, JSON
 * and Excel; nested replies and scalars get JSON only. JSON is the reply as stored (byte strings as
 * `{ base64, size }`, numbers as text, cut containers with `cut: { kept, total }`), naming the
 * command but no argument. A cut value (a cell cut at 1 MiB, or bytes shorter than `size`) asks
 * first; item, size or depth cuts do not, since the badge and strip already say so.
 */
import type { SqlExportFormat } from '../sql/sqlResultExport';
import { type RedisReplyJson, redisBytesCut } from './redisReply';
import type { RedisResult } from './redisResult';

export const REDIS_EXPORT_JSON_VERSION = 1;

/** The formats a result offers, in the menu's order. */
export function redisExportFormats(result: RedisResult): SqlExportFormat[] {
  return result.table ? ['csv', 'tsv', 'json', 'xlsx'] : ['json'];
}

/** Whether a reply holds a byte string the reader cut. A walk, not a recursion: 64 levels deep. */
function replyHasCutBytes(reply: RedisReplyJson): boolean {
  const stack: RedisReplyJson[] = [reply];
  while (stack.length > 0) {
    const node = stack.pop() as RedisReplyJson;
    if ('bytes' in node && redisBytesCut(node.bytes)) return true;
    if ('items' in node) stack.push(...node.items);
    if ('entries' in node) for (const [key, value] of node.entries) stack.push(key, value);
  }
  return false;
}

/** Whether the file would hold only the start of a value. */
export function redisResultHasCut(result: RedisResult): boolean {
  if (result.table && !result.table.completeness.valuesComplete) return true;
  return result.reply !== undefined && replyHasCutBytes(result.reply);
}

/**
 * How many the file holds: the table's rows in CSV, TSV and Excel; in JSON the reply's top-level
 * items (the kept ones of a cut container), one for a scalar, none for a null.
 */
export function redisExportCount(result: RedisResult, format: SqlExportFormat): number {
  if (format !== 'json' && result.table) return result.table.rows.length;
  const reply = result.reply;
  if (!reply || reply.kind === 'null') return 0;
  if ('items' in reply) return reply.items.length;
  if ('entries' in reply) return reply.entries.length;
  return 1;
}

/** The reply as JSON, with the command's name, the database, the time and what was cut. */
export function redisReplyJsonText(result: RedisResult): string {
  return JSON.stringify(
    {
      version: REDIS_EXPORT_JSON_VERSION,
      command: result.command ?? null,
      database: result.database,
      executedAt: result.executedAt,
      reply: result.reply ?? null,
      completeness: result.completeness,
      notices: result.notices ?? []
    },
    null,
    2
  );
}
