import { randomUUID } from 'node:crypto';
import { RD_MCP_SCAN, RD_SCAN_PATTERN_BYTES } from '@shared/providers/redis/redisLimits';
import { MCP_RESULT_BUDGET_BYTES } from '@shared/providers/resultEnvelope';
import { z } from 'zod';
import type { RedisCatalog } from '../../../providers/redis/catalog/redisCatalogService';
import { jsonAnswer } from '../../answers/toolAnswers';
import type { MCPToolResult } from '../../approval/approvalBroker';
import { REDIS_INDEX_TEXT, redisFailure, redisIndexOf } from '../browsing/redisBrowsing';
import { listedKeyBytes, listedKeyOf } from './redisKeys';

/**
 * `redis_scan_keys`: one Scan action of a database through the key browser's own scan (`RedisCatalog.scan`), with smaller
 * bounds so an answer stays under the MCP budget. It sends SCAN, with the pattern and the type
 * as data, and never KEYS. The keys are `{ key }` or `{ keyBase64 }`, a key over 2 KiB its size
 * and prefix. No total is known: the cursor goes on until it is `0`.
 */

/** The catalog the tool reads. */
export type McpRedisScanCatalog = Pick<RedisCatalog, 'scan'>;

/** A database index as the scope guard and the tool read it: canonical text. */
export const dbNameSchema = z
  .string()
  // The pattern shows a client the form in the tool's JSON schema; the refine keeps 0 to 65535.
  .regex(/^(0|[1-9][0-9]{0,4})$/, REDIS_INDEX_TEXT)
  .refine((value) => redisIndexOf(value) !== null, { message: REDIS_INDEX_TEXT })
  .describe('The database index as text, such as "0". Required.');

export const scanKeysShape = {
  connectionId: z.string().describe('Connection ID'),
  dbName: dbNameSchema,
  pattern: z
    .string()
    .refine((value) => Buffer.byteLength(value, 'utf8') <= RD_SCAN_PATTERN_BYTES, {
      message: `pattern must be at most ${RD_SCAN_PATTERN_BYTES} bytes of UTF-8.`
    })
    .optional()
    .describe('A SCAN MATCH glob, such as "user:*". Empty or "*" lists every key.'),
  type: z
    .string()
    .regex(/^[\x21-\x7e]{1,64}$/, 'type must be one word of printable ASCII, such as "hash".')
    .optional()
    .describe('A key type to keep: string, hash, list, set, zset, stream, or a module type.'),
  cursor: z
    .string()
    .regex(/^(0|[1-9][0-9]{0,19})$/, 'cursor must be the cursor text an answer gave, or "0".')
    .optional()
    .describe('Where to go on: "0" (the default) for a new scan, else the cursor an answer gave.'),
  limit: z
    .number()
    .int()
    .min(1, 'limit must be from 1 to 1000.')
    .max(RD_MCP_SCAN.newKeys, 'limit must be from 1 to 1000.')
    .optional()
    .describe('About this many new keys in one answer, from 1 to 1000. Default 200.')
};

/** The notes an answer adds: what a client may not know about SCAN. */
function notesOf(keys: number, cursor: string, type: string | undefined): string[] {
  const notes: string[] = [];
  if (keys === 0 && cursor !== '0')
    notes.push('No keys in this batch. Call again with this cursor.');
  if (type !== undefined) {
    notes.push(
      'The TYPE filter reads each batch first and filters it, so a rare type gives empty batches.'
    );
  }
  if (keys > 0)
    notes.push('SCAN can return a key more than once across calls. Keep each key once.');
  return notes;
}

export async function scanRedisKeys(
  catalog: McpRedisScanCatalog,
  input: {
    connectionId: string;
    dbName: string;
    pattern?: string | undefined;
    type?: string | undefined;
    cursor?: string | undefined;
    limit?: number | undefined;
  },
  signal?: AbortSignal
): Promise<MCPToolResult> {
  const database = redisIndexOf(input.dbName);
  if (database === null) {
    return {
      content: [{ type: 'text', text: REDIS_INDEX_TEXT }],
      isError: true
    };
  }
  const limit = input.limit ?? RD_MCP_SCAN.defaultKeys;
  try {
    const page = await catalog.scan(
      {
        connectionId: input.connectionId,
        database,
        scanId: randomUUID(),
        pattern: input.pattern ?? '',
        ...(input.type === undefined ? {} : { type: input.type }),
        cursor: input.cursor ?? '0'
      },
      signal,
      {
        bounds: { ...RD_MCP_SCAN.bounds, newKeys: limit },
        countCap: RD_MCP_SCAN.countCap,
        // A key over 2 KiB counts as the prefix it is listed with.
        keyCost: listedKeyBytes
      }
    );
    const answer = {
      providerId: 'redis',
      connectionId: input.connectionId,
      dbName: input.dbName,
      keys: page.keys.map(listedKeyOf),
      count: page.keys.length,
      cursor: page.cursor,
      done: page.cursor === '0',
      ended: page.ended,
      calls: page.calls,
      elapsedMs: page.elapsedMs,
      notes: notesOf(page.keys.length, page.cursor, input.type)
    };
    // A cut list would lose keys behind an advanced cursor, so a page over the budget is refused.
    if (Buffer.byteLength(JSON.stringify(answer), 'utf8') > MCP_RESULT_BUDGET_BYTES) {
      return {
        content: [
          {
            type: 'text',
            text: 'The keys of this batch are over the 1 MiB answer budget. Call again with a lower limit.'
          }
        ],
        isError: true
      };
    }
    return jsonAnswer(answer);
  } catch (error) {
    return redisFailure('scan the keys', error);
  }
}
