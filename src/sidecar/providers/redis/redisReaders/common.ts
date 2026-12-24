/**
 * What every type reader of the key inspector shares: the reader's shape, the cell of a value's
 * bytes, a table of the format `redis-text`, and a byte string as JSON. A reader is pure over the
 * replies it gets; the frame (`redisInspectorReads.ts`) sends its commands.
 *
 * A cell keeps the bytes exact: valid UTF-8 is the string as it is, with control
 * characters, `\x00` and U+FEFF kept, because the client escapes them for display. Bytes that are
 * not UTF-8 are a hex cell. A valid string and a hex cell cannot be equal, so two different values
 * never give equal cells.
 */
import type { RedisKeyFact } from '@shared/providers/redis/redisCatalog';
import type {
  RedisInspectorPage,
  RedisInspectorValue
} from '@shared/providers/redis/redisInspector';
import { RD_INSPECTOR_PAGE, type RedisReaderBounds } from '@shared/providers/redis/redisLimits';
import type { RedisReplyJson } from '@shared/providers/redis/redisReply';
import type { SqlCategory, SqlCell, SqlColumn, TabularPayload } from '@shared/providers/tabular';
import { isCutCell } from '@shared/providers/tabular';
import { cellOf } from '../../sql/run/sqlResultSchema';
import { batchOf } from '../catalog/redisScan';
import type { RedisArgument, RedisReply } from '../client/redisReplies';
import { REDIS_COLUMN_FORMAT } from '../run/redisResultSchema';

/** What a reader knows of the read it serves. */
export interface ReaderContext {
  /** The key's bytes. */
  key: Uint8Array;
  /** The key's facts: from `TYPE` before the value is read, sized after. */
  fact: RedisKeyFact;
  /** The bounds of this read: the inspector's, or an MCP read's smaller ones. */
  bounds: RedisReaderBounds;
  cursor: string;
  pageSize: number;
  path?: string;
  /** One more read of the key's database, for a reader that needs a third round. */
  read: (commands: readonly (readonly RedisArgument[])[]) => Promise<RedisReply[]>;
}

interface ReaderPage {
  value: RedisInspectorValue;
  page: RedisInspectorPage;
}

/**
 * A type's reader. `commands` gives the value commands of one attempt, or null when the cursor
 * does not fit the type; the frame decides the state from the first command's reply. `build` reads
 * the replies, or answers `retry` to ask again with the next attempt, up to `attempts` more.
 */
export interface Reader {
  /** The attempts after the first: a scan or range reader's follow its page size. */
  attempts?(context: ReaderContext): number;
  commands(context: ReaderContext, attempt: number): RedisArgument[][] | null;
  build(
    context: ReaderContext,
    replies: readonly RedisReply[],
    attempt: number
  ): ReaderPage | 'retry' | Promise<ReaderPage | 'retry'>;
}

/**
 * A reply that ends a reader's read: the key went away or changed its type
 * during a reader's own read, the value is too large for the inspector, or a value command's
 * error reply, which the frame answers as it answers round 2's.
 */
export class ReadStop extends Error {
  readonly stop: 'gone' | 'changed' | 'too-large' | Extract<RedisReply, { kind: 'error' }>;
  constructor(stop: ReadStop['stop']) {
    super('The read of the key stopped.');
    this.name = 'ReadStop';
    this.stop = stop;
  }
}

// `ignoreBOM`: a value can start with U+FEFF, and it is part of the value.
const strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/**
 * One value's bytes as a cell: valid UTF-8 as its exact text, cut at a character boundary past
 * `cap` bytes; other bytes as the hex of their start, `cap / 2` bytes at most.
 */
export function bytesCell(bytes: Uint8Array, cap: number = RD_INSPECTOR_PAGE.cellBytes): SqlCell {
  let text: string;
  try {
    text = strict.decode(bytes);
  } catch {
    return cellOf(bytes, cap);
  }
  return cellOf(text, cap);
}

/** The columns of a Redis table: `c0`, `c1`... by place, with the reply kind each came from. */
export function columnsOf(
  specs: readonly (readonly [name: string, category: SqlCategory, typeName: string])[]
): SqlColumn[] {
  return specs.map(([name, category, typeName], ordinal) => ({
    id: `c${ordinal}`,
    ordinal,
    name,
    typeName,
    format: REDIS_COLUMN_FORMAT,
    category
  }));
}

/** A page's table: its rows are whole, and a cut cell makes its values incomplete. */
export function tableOf(columns: SqlColumn[], rows: SqlCell[][]): TabularPayload {
  const cut = rows.some((row) => row.some((cell) => isCutCell(cell)));
  return {
    kind: 'tabular',
    columns,
    rows,
    completeness: {
      rowsComplete: true,
      valuesComplete: !cut,
      reason: cut ? 'value-limit' : 'complete',
      continuation: null,
      rerunRequired: false
    }
  };
}

/** A byte string as a `bulk` reply in JSON: its exact bytes as base64, and their count. */
export function bulkJson(bytes: Uint8Array): RedisReplyJson {
  return {
    kind: 'bulk',
    bytes: { base64: Buffer.from(bytes).toString('base64'), size: bytes.length }
  };
}

/** A decimal cursor as a safe integer, or null: a stream ID or a number past 2^53 is not one. */
export function offsetOf(cursor: string): number | null {
  if (!/^(0|[1-9][0-9]*)$/.test(cursor)) return null;
  const offset = Number(cursor);
  return Number.isSafeInteger(offset) ? offset : null;
}

/** The JSON bytes a cell adds to a page, near enough for the page budget. */
export function cellBytes(cell: SqlCell): number {
  if (cell === null) return 4;
  if (typeof cell === 'string') return Buffer.byteLength(cell, 'utf8') + 2;
  return cell.kind === 'bytes' ? cell.hex.length + 40 : Buffer.byteLength(cell.prefix, 'utf8') + 40;
}

/**
 * The `COUNT` of each attempt of a `HSCAN` or `SSCAN` page: the page size, then each
 * smaller step of `RD_INSPECTOR_PAGE.shrink`.
 */
export function scanCounts(pageSize: number): number[] {
  return [pageSize, ...RD_INSPECTOR_PAGE.shrink.filter((count) => count < pageSize)];
}

/** The `HSCAN` or `SSCAN` call of one attempt, or null for a cursor that is not a scan cursor. */
export function scanCommands(
  name: 'HSCAN' | 'SSCAN',
  { key, cursor, pageSize }: ReaderContext,
  attempt: number
): RedisArgument[][] | null {
  // A scan cursor is an unsigned 64-bit number: it stays text.
  if (!/^(0|[1-9][0-9]*)$/.test(cursor)) return null;
  return [[name, key, cursor, 'COUNT', String(rangeCount(pageSize, attempt))]];
}

/** The attempts after the first of a scan or range reader: one a smaller shrink step. */
export const shrinkAttempts = ({ pageSize }: ReaderContext) => scanCounts(pageSize).length - 1;

/** The calls that follow an empty batch with a live cursor, at most. */
const EMPTY_BATCH_CALLS = 8;

/**
 * The batch of a `HSCAN` or `SSCAN` page. A sparse hashtable can answer an empty batch with a live
 * cursor, so the reader asks on from that cursor, up to 8 more calls, before it answers an empty
 * page.
 */
export async function scanBatch(
  name: 'HSCAN' | 'SSCAN',
  context: ReaderContext,
  reply: RedisReply | undefined,
  attempt: number
): Promise<{ cursor: string; keys: Uint8Array[] }> {
  let batch = batchOf(reply);
  const count = String(rangeCount(context.pageSize, attempt));
  for (
    let call = 0;
    batch.keys.length === 0 && batch.cursor !== '0' && call < EMPTY_BATCH_CALLS;
    call++
  ) {
    const [next] = await context.read([[name, context.key, batch.cursor, 'COUNT', count]]);
    if (next?.kind === 'error') throw new ReadStop(next);
    batch = batchOf(next);
  }
  return batch;
}

/** The `COUNT` or the range of one attempt: the page size, then each smaller shrink step. */
export function rangeCount(pageSize: number, attempt: number): number {
  const counts = scanCounts(pageSize);
  return counts[Math.min(attempt, counts.length - 1)] as number;
}

/**
 * How many rows of a page by index, rank or entry ID fit the page budget, at least one:
 * such a page can stop at any row, because its cursor names the row after the last kept. A cell
 * holds 1 MiB at most, but a stream entry of many fields can pass the budget alone.
 */
export function rowsWithin(
  rows: readonly SqlCell[][],
  payloadBytes: number = RD_INSPECTOR_PAGE.payloadBytes
): number {
  let bytes = 0;
  for (const [i, row] of rows.entries()) {
    bytes += row.reduce((sum, cell) => sum + cellBytes(cell), 0);
    if (bytes > payloadBytes) return Math.max(1, i);
  }
  return rows.length;
}

/**
 * The cursor after a page by index or rank: the row after the last kept while the size command's
 * count says there is more. With no count, a page cut at the budget or as long as asked may have
 * more. An empty page is the last.
 */
export function pageNext(
  { fact }: ReaderContext,
  start: number,
  kept: number,
  got: number,
  asked: number
): string | null {
  if (kept === 0) return null;
  const end = start + kept;
  const total = fact.size ? Number(fact.size.count) : null;
  const more = total === null ? kept < got || got >= asked : end < total;
  return more ? String(end) : null;
}

/**
 * The pairs of a reply such as `ZRANGE ... WITHSCORES`: RESP3 sends `[a, b]` arrays, RESP2 one flat
 * array. Another reply has none.
 */
export function replyPairs(reply: RedisReply | undefined): [RedisReply, RedisReply][] {
  if (reply?.kind !== 'array') return [];
  if (reply.items[0]?.kind === 'array') {
    return reply.items.flatMap((item) =>
      item.kind === 'array' && item.items.length === 2
        ? [item.items as [RedisReply, RedisReply]]
        : []
    );
  }
  const pairs: [RedisReply, RedisReply][] = [];
  for (let i = 0; i + 1 < reply.items.length; i += 2) {
    pairs.push([reply.items[i] as RedisReply, reply.items[i + 1] as RedisReply]);
  }
  return pairs;
}
