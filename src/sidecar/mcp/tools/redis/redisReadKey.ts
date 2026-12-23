/**
 * `redis_read_key`: one key's facts and one page of its value, through the key inspector's own read
 * (`RedisCatalog.inspect`). It sends none of its own commands. The read takes smaller bounds than
 * the inspector's (`RD_MCP_READ`), and an answer over the 1 MiB budget is read again from the same
 * cursor with half the byte bounds, at most 3 more times, then answers `too-large`: a page is
 * never cut afterwards, so a hash's and a set's cursors stay exact. A server's words in an answer
 * have the key's text, base64 and quoted form replaced by `<key>`.
 */
import { redisCliQuote } from '@shared/providers/redis/redisBytesText';
import type { RedisInspectorRead } from '@shared/providers/redis/redisInspector';
import { RD_MCP_READ, type RedisReaderBounds } from '@shared/providers/redis/redisLimits';
import { MCP_RESULT_BUDGET_BYTES } from '@shared/providers/resultEnvelope';
import { z } from 'zod';
import type { RedisCatalog } from '../../../providers/redis/catalog/redisCatalogService';
import { PAGE_NO_LONGER_FITS } from '../../../providers/redis/inspector/redisInspectorReads';
import { jsonAnswer } from '../../answers/toolAnswers';
import type { MCPToolResult } from '../../approval/approvalBroker';
import { REDIS_INDEX_TEXT, redisFailure, redisIndexOf } from '../browsing/redisBrowsing';
import { keyBytesOf } from './redisKeys';
import { readValueOf } from './redisReadValue';
import { dbNameSchema } from './redisScanKeys';

/** The catalog the tool reads. */
export type McpRedisReadCatalog = Pick<RedisCatalog, 'inspect'>;

/** The words of a cursor with no type to check it against. */
export const EXPECT_NEEDED_TEXT =
  'A cursor other than 0 needs expect, the type of the earlier pages.';

/** The words of a key whose type is no longer `expect`. */
export const changedNoteOf = (type: string | undefined) =>
  `The key is now ${type === undefined ? 'another type' : `a ${type}`}. Read it again from cursor "0": the earlier cursor does not apply.`;

/** The words of a cursor the key no longer has: the inspector's say "Refresh", a button. */
export const CURSOR_GONE_TEXT =
  'This cursor no longer fits the key. Read it again from cursor "0".';

/** The words of a key whose page passes the budget at the smallest bounds. */
export const READ_A_PART_TEXT = 'Read a part of it: a smaller pageSize, or a path for a JSON key.';

export const readKeyShape = {
  connectionId: z.string().describe('Connection ID'),
  dbName: dbNameSchema,
  key: z.string().optional().describe('The key as UTF-8 text, as redis_scan_keys gave it.'),
  keyBase64: z
    .string()
    .optional()
    .describe('The key as base64, as redis_scan_keys gave it. Give key or keyBase64.'),
  cursor: z
    .string()
    .regex(
      /^(0|[1-9][0-9]{0,19}|[0-9]{1,20}-[0-9]{1,20})$/,
      'cursor must be "0" or the page.next an answer gave.'
    )
    .optional()
    .describe('Where the page starts: "0" (the default), or the page.next of the last answer.'),
  expect: z
    .string()
    .regex(/^[\x21-\x7e]{1,64}$/, 'expect must be one word, the type of the earlier pages.')
    .optional()
    .describe('The type the earlier pages had. Required with a cursor other than "0".'),
  pageSize: z
    .number()
    .int()
    .min(RD_MCP_READ.minPage, 'pageSize must be from 10 to 1000.')
    .max(RD_MCP_READ.maxPage, 'pageSize must be from 10 to 1000.')
    .optional()
    .describe('The items of a page, from 10 to 1000. Default 100.'),
  path: z
    .string()
    .max(1024, 'path must be at most 1024 characters.')
    .optional()
    .describe('A JSON path that reads one part of a ReJSON-RL key, such as "$.user".')
};

/** Replace the key's text, base64 and quoted form in a server's words. */
export function scrubKey(text: string, key: Uint8Array): string {
  const forms = [
    Buffer.from(key).toString('utf8'),
    Buffer.from(key).toString('base64'),
    redisCliQuote(key)
  ].filter((form) => form.length >= 3);
  let out = text;
  for (const form of forms.sort((a, b) => b.length - a.length)) out = out.split(form).join('<key>');
  return out;
}

/** The answer of a read, its facts as text and the key as the caller named it. */
function answerOf(
  read: RedisInspectorRead,
  base: Record<string, unknown>,
  key: Uint8Array,
  rereads: number
): Record<string, unknown> {
  const { fact } = read;
  const facts = {
    ...(fact.type === undefined ? {} : { type: fact.type }),
    ...(fact.encoding === undefined ? {} : { encoding: fact.encoding }),
    ...(fact.pttl === undefined ? {} : { ttl: { pttl: fact.pttl } }),
    ...(fact.size === undefined ? {} : { size: fact.size }),
    ...(fact.memory === undefined ? {} : { memory: fact.memory }),
    ...(fact.error === undefined ? {} : { factError: scrubKey(fact.error, key) })
  };
  const head = { ...base, state: read.state, ...facts, observedAt: read.observedAt };
  switch (read.state) {
    case 'ok': {
      const { value, page, extra } = readValueOf(read);
      const complete = page.cut === null;
      return {
        ...head,
        value,
        page,
        ...(extra === undefined ? {} : { extra }),
        projection: { complete, rereads }
      };
    }
    case 'changed':
      return { ...head, was: read.was, note: changedNoteOf(fact.type) };
    case 'error':
      return {
        ...head,
        error: read.error === PAGE_NO_LONGER_FITS ? CURSOR_GONE_TEXT : scrubKey(read.error, key)
      };
    case 'gone':
    case 'denied':
      return { ...head, ...(read.error === undefined ? {} : { error: scrubKey(read.error, key) }) };
    default:
      return { ...head, note: READ_A_PART_TEXT };
  }
}

/** The bounds of the next read: the byte bounds halved. */
const halved = (bounds: RedisReaderBounds): RedisReaderBounds => ({
  items: bounds.items,
  payloadBytes: Math.floor(bounds.payloadBytes / 2),
  cellBytes: Math.floor(bounds.cellBytes / 2),
  stringBytes: Math.floor(bounds.stringBytes / 2)
});

export async function readRedisKeyTool(
  catalog: McpRedisReadCatalog,
  input: {
    connectionId: string;
    dbName: string;
    key?: string | undefined;
    keyBase64?: string | undefined;
    cursor?: string | undefined;
    expect?: string | undefined;
    pageSize?: number | undefined;
    path?: string | undefined;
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
  const key = keyBytesOf(input);
  if ('error' in key) return { content: [{ type: 'text', text: key.error }], isError: true };
  const cursor = input.cursor ?? '0';
  if (cursor !== '0' && input.expect === undefined) {
    return { content: [{ type: 'text', text: EXPECT_NEEDED_TEXT }], isError: true };
  }
  const pageSize = input.pageSize ?? RD_MCP_READ.defaultPage;
  const base = {
    providerId: 'redis',
    connectionId: input.connectionId,
    dbName: input.dbName,
    ...(input.key === undefined ? { keyBase64: input.keyBase64 } : { key: input.key })
  };
  const request = {
    connectionId: input.connectionId,
    database,
    key: Buffer.from(key).toString('base64'),
    cursor,
    pageSize,
    ...(input.expect === undefined ? {} : { expect: input.expect }),
    ...(input.path === undefined ? {} : { path: input.path })
  };
  let bounds: RedisReaderBounds = { ...RD_MCP_READ.bounds, items: pageSize };
  try {
    for (let rereads = 0; ; rereads++) {
      const read = await catalog.inspect(request, signal, bounds);
      const answer = answerOf(read, base, key, rereads);
      if (Buffer.byteLength(JSON.stringify(answer), 'utf8') <= MCP_RESULT_BUDGET_BYTES) {
        return jsonAnswer(answer);
      }
      if (rereads === RD_MCP_READ.rereads) {
        return jsonAnswer(
          answerOf(
            { state: 'too-large', fact: read.fact, observedAt: read.observedAt },
            base,
            key,
            rereads
          )
        );
      }
      bounds = halved(bounds);
    }
  } catch (error) {
    return redisFailure('read the key', error, (text) => scrubKey(text, key));
  }
}
