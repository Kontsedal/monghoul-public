/**
 * The strict schema and decoder of a stored Redis result (`tab_results.result`). No row is no
 * result; a row of another version or provider, or of an invalid shape, reads as unavailable and
 * stays untouched, as in `decodeSqlResult`. Byte strings are canonical base64 of at most `size`
 * bytes (fewer is a cut value); numbers are text; a cut container holds `cut.kept` of `cut.total`;
 * `table` uses the neutral `redis-text` columns with bytes as hex. Nesting is checked first, so a
 * stored row cannot reach the parser's recursion limit (`REDIS_STORED_DEPTH` is far above any real
 * reply).
 */

import type { UnavailableProviderResult } from '@shared/providers/providerTab';
import { RD_CONSOLE_NOTICES } from '@shared/providers/redis/redisLimits';
import { base64ByteCount, type RedisReplyJson } from '@shared/providers/redis/redisReply';
import { REDIS_RESULT_VERSION, type RedisResult } from '@shared/providers/redis/redisResult';
import z from 'zod';
import { jsonDepth } from '../../../platform/jsonValues';
import { neutralColumnSchemaOf, tabularSchemaOf } from '../../sql/run/sqlResultSchema';

export const REDIS_COLUMN_FORMAT = 'redis-text';

/**
 * The most nested JSON levels of a stored result. A reply level takes two of them in an array and
 * three in a map, so it holds 127 nested arrays or 84 nested maps. The executor
 * cuts a reply that does not fit, with the reason `depth-limit` (`fitsStoredDepth`).
 */
export const REDIS_STORED_DEPTH = 256;

const INTEGER = /^-?[0-9]+$/;
const DOUBLE = /^(?:[-+]?(?:inf|nan)|[-+]?[0-9]+(?:\.[0-9]+)?(?:[eE][-+]?[0-9]+)?)$/;

/** Whether a text is base64 as `Buffer` writes it: padded, and with no bits it drops. */
function canonicalBase64(text: string): boolean {
  return Buffer.from(text, 'base64').toString('base64') === text;
}

const bytesSchema = z
  .strictObject({ base64: z.string(), size: z.number().int().nonnegative() })
  .refine(
    (bytes) => canonicalBase64(bytes.base64) && base64ByteCount(bytes.base64) <= bytes.size,
    'a byte string is canonical base64 of at most its size'
  );

const cutSchema = z
  .strictObject({ kept: z.number().int().nonnegative(), total: z.number().int().positive() })
  .refine((cut) => cut.kept < cut.total, 'a cut keeps fewer items than it had');

const replySchema: z.ZodType<RedisReplyJson> = z.lazy(() => {
  const attributes = z.array(z.tuple([replySchema, replySchema])).optional();
  return z.union([
    z.strictObject({ kind: z.enum(['simple', 'error', 'bulk']), bytes: bytesSchema, attributes }),
    z.strictObject({ kind: z.literal('integer'), text: z.string().regex(INTEGER), attributes }),
    z.strictObject({ kind: z.literal('bignum'), text: z.string().regex(INTEGER), attributes }),
    z.strictObject({ kind: z.literal('double'), text: z.string().regex(DOUBLE), attributes }),
    z.strictObject({ kind: z.literal('boolean'), value: z.boolean(), attributes }),
    z.strictObject({ kind: z.literal('null'), attributes }),
    z.strictObject({
      kind: z.literal('verbatim'),
      format: z.string().length(3),
      bytes: bytesSchema,
      attributes
    }),
    z
      .strictObject({
        kind: z.enum(['array', 'set', 'push']),
        items: z.array(replySchema),
        cut: cutSchema.optional(),
        attributes
      })
      .refine((reply) => !reply.cut || reply.cut.kept === reply.items.length, 'cut.kept items'),
    z
      .strictObject({
        kind: z.literal('map'),
        entries: z.array(z.tuple([replySchema, replySchema])),
        cut: cutSchema.optional(),
        attributes
      })
      .refine((reply) => !reply.cut || reply.cut.kept === reply.entries.length, 'cut.kept items')
  ]);
  // A recursive schema: zod cannot infer the type it defines, so it is named here, and
  // `redisResults.unit.test.ts` decodes each reply kind against it.
}) as unknown as z.ZodType<RedisReplyJson>;

const errorSchema = z.strictObject({
  code: z.string().min(1),
  message: z.string(),
  retryable: z.boolean(),
  prefix: z.string().min(1).max(64).optional()
});

const strictResultSchema = z
  .strictObject({
    version: z.literal(REDIS_RESULT_VERSION),
    providerId: z.literal('redis'),
    operationId: z.string().min(1),
    requestDigest: z.string().min(1),
    status: z.enum(['success', 'error', 'cancelled', 'unknown']),
    executedAt: z.string().datetime(),
    executionTimeMs: z.number().nonnegative(),
    connectionTimeMs: z.number().nonnegative(),
    database: z.string().regex(/^(?:0|[1-9][0-9]{0,4})$/),
    requestRevision: z.number().int().positive().optional(),
    command: z.string().min(1).max(128).optional(),
    commandClass: z.enum(['read', 'write']),
    reply: replySchema.optional(),
    table: tabularSchemaOf(neutralColumnSchemaOf(REDIS_COLUMN_FORMAT), true).optional(),
    completeness: z
      .strictObject({
        complete: z.boolean(),
        reason: z.enum(['complete', 'item-limit', 'byte-limit', 'value-limit', 'depth-limit'])
      })
      .refine(
        (completeness) => completeness.complete === (completeness.reason === 'complete'),
        'complete matches its reason'
      ),
    writeOutcome: z.enum(['not-dispatched', 'committed', 'unknown', 'conflict']).optional(),
    error: errorSchema.optional(),
    cancellation: z.strictObject({ reason: z.string(), confirmation: z.string() }).optional(),
    rowsWithheld: z.literal(true).optional(),
    notices: z
      .array(
        z.strictObject({
          code: z.enum([
            'count-cut',
            'block-cut',
            'slow-read',
            'not-checked',
            'may-finish',
            'block-failed',
            'block-reply-cut'
          ]),
          text: z.string().min(1).max(RD_CONSOLE_NOTICES.textChars)
        })
      )
      .max(RD_CONSOLE_NOTICES.items)
      .optional()
  })
  .refine(
    (result) => !result.rowsWithheld || (result.reply === undefined && result.table === undefined),
    'a withheld copy holds no reply and no table'
  );

/** Whether a result (or a reply in it) nests no deeper than a stored result holds. */
export function fitsStoredDepth(value: unknown): boolean {
  return jsonDepth(value, REDIS_STORED_DEPTH) <= REDIS_STORED_DEPTH;
}

/** The strict schema of a stored Redis result, with its nesting checked first. */
export const redisResultSchema: z.ZodType<RedisResult> = z
  .unknown()
  .refine(fitsStoredDepth, 'the result nests too deep')
  .pipe(strictResultSchema);

export function decodeRedisResult(
  stored: unknown
): RedisResult | UnavailableProviderResult | undefined {
  if (stored === null || stored === undefined) return undefined;
  // Not an object, or an object with no version: a row this build cannot read.
  if (typeof stored !== 'object' || Array.isArray(stored) || !('version' in stored)) {
    return { unavailable: 'invalid' };
  }
  if ((stored as { version?: unknown }).version !== REDIS_RESULT_VERSION) {
    return { unavailable: 'version' };
  }
  // A result of another engine is not Redis's to read.
  if ((stored as { providerId?: unknown }).providerId !== 'redis') {
    return { unavailable: 'invalid' };
  }
  const parsed = redisResultSchema.safeParse(stored);
  return parsed.success ? parsed.data : { unavailable: 'invalid' };
}
