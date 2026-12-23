import type { RedisBytes, RedisReplyJson } from '@shared/providers/redis/redisReply';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import {
  MCP_RESULT_BUDGET_BYTES,
  type MongoResultPayload,
  type ResultEnvelope
} from '@shared/providers/resultEnvelope';
import { type SqlResult, tabularOf } from '@shared/providers/sql/sqlResult';
import type { QueryResult } from '@shared/types';

/**
 * The MongoDB answer an MCP response may hold: the envelope as compact UTF-8 JSON (the form the
 * tools send) within the budget. It keeps whole items in order and leaves out the rest with their
 * exact-type marks; it never cuts a document, value or string, or rounds a number. If even the
 * first item does not fit, the list is empty and every item counted out. A non-list result, or one
 * whose fields alone exceed the budget, is left out whole with the reason. A view for one answer;
 * the stored outcome never changes.
 */

/** An envelope with a MongoDB payload, as `projectResult` builds it. */
export type MongoEnvelope = Omit<ResultEnvelope, 'result'> & { result?: MongoResultPayload };

/** An envelope with a PostgreSQL payload, as `projectSqlResult` builds it. */
export type PostgresqlEnvelope = Omit<ResultEnvelope, 'result'> & { result?: SqlResult };

/** An envelope with a Redis payload, as `projectRedisResult` builds it. */
export type RedisEnvelope = Omit<ResultEnvelope, 'result'> & { result?: RedisResult };

/** The native payload of a stored or live MongoDB result: its own fields, nothing of the tab's. */
export function toMongoPayload(result: QueryResult): MongoResultPayload {
  return {
    version: 1,
    providerId: 'mongodb',
    ...(result.value !== undefined && { value: result.value }),
    ...(result.exactTypes !== undefined && { exactTypes: result.exactTypes }),
    ...(result.exactTypesTruncated !== undefined && {
      exactTypesTruncated: result.exactTypesTruncated
    }),
    ...(result.error !== undefined && { error: result.error }),
    ...(result.autoRunStopped !== undefined && { autoRunStopped: result.autoRunStopped }),
    ...(result.executedAt !== undefined && { executedAt: result.executedAt }),
    ...(result.executionTimeMs !== undefined && { executionTimeMs: result.executionTimeMs }),
    ...(result.connectionTimeMs !== undefined && { connectionTimeMs: result.connectionTimeMs }),
    ...(result.collectionName !== undefined && { collectionName: result.collectionName }),
    ...(result.source !== undefined && { source: result.source }),
    ...(result.hasMore !== undefined && { hasMore: result.hasMore }),
    ...(result.resultLimit !== undefined && { resultLimit: result.resultLimit }),
    ...(result.explainStats !== undefined && { explainStats: result.explainStats }),
    ...(result.logs !== undefined && { logs: result.logs })
  };
}

const bytesOf = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), 'utf8');

/**
 * The envelope for one answer. `base` names the operation and its availability; `result` is the
 * payload to fit, or `undefined` when nothing is available to send.
 */
export function projectResult(
  base: Omit<MongoEnvelope, 'result' | 'projection'>,
  result: QueryResult | undefined,
  budget: number = MCP_RESULT_BUDGET_BYTES
): MongoEnvelope {
  // Nothing held: the answer is not complete, and no output limit is why.
  if (result === undefined) return { ...base, projection: { complete: false } };

  const payload = toMongoPayload(result);
  const fitted = fitPayload(base, payload, budget, undefined);
  if (fitted) return fitted;
  // Printed output can outweigh the documents; it goes before them, and the answer counts it.
  if (payload.logs !== undefined) {
    const { logs, ...withoutLogs } = payload;
    const fittedWithout = fitPayload(base, withoutLogs, budget, logs.length);
    if (fittedWithout) return fittedWithout;
  }
  return { ...base, projection: { complete: false, reason: 'output-limit' } };
}

/**
 * The largest answer of `payload` within the budget, or `undefined` when even its fields with an
 * empty list pass it. `omittedLogs` is set when the logs were left out already.
 */
function fitPayload(
  base: Omit<MongoEnvelope, 'result' | 'projection'>,
  payload: MongoResultPayload,
  budget: number,
  omittedLogs: number | undefined
): MongoEnvelope | undefined {
  const logsLeftOut = omittedLogs === undefined ? {} : { omittedLogs };
  const whole: MongoEnvelope = {
    ...base,
    result: payload,
    projection:
      omittedLogs === undefined
        ? { complete: true }
        : { complete: false, reason: 'output-limit', ...logsLeftOut }
  };
  if (bytesOf(whole) <= budget) return whole;
  const items = payload.value;
  if (!Array.isArray(items)) return undefined;

  const withItems = (kept: number): MongoEnvelope => ({
    ...base,
    result: {
      ...payload,
      value: items.slice(0, kept),
      ...(payload.exactTypes !== undefined && {
        exactTypes: payload.exactTypes.filter(
          (mark) => typeof mark.path[0] !== 'number' || mark.path[0] < kept
        )
      })
    },
    projection: {
      complete: false,
      reason: 'output-limit',
      omittedItems: items.length - kept,
      ...logsLeftOut
    }
  });

  const empty = bytesOf(withItems(0));
  if (empty > budget) return undefined;

  // Count up with each item's own marks, so the loop never steps back and re-serializes the
  // envelope.
  const marksAt = new Map<number, number>();
  for (const mark of payload.exactTypes ?? []) {
    const index = mark.path[0];
    if (typeof index === 'number')
      marksAt.set(index, (marksAt.get(index) ?? 0) + bytesOf(mark) + 1);
  }
  let size = empty;
  let kept = 0;
  while (kept < items.length) {
    const next = size + bytesOf(items[kept]) + (kept > 0 ? 1 : 0) + (marksAt.get(kept) ?? 0);
    if (next > budget) break;
    size = next;
    kept += 1;
  }
  // The count never passes the budget: it starts from the largest omitted count, whose digits only
  // shrink as items are kept, and gives every mark a comma, the first one too. So no check and no
  // step back are needed.
  return withItems(kept);
}

/**
 * The PostgreSQL answer an MCP response may hold: the whole envelope as compact UTF-8 JSON stays
 * within the budget.
 *
 * It keeps whole rows, in order, and leaves out the rest from the end: it never cuts a cell and
 * never changes a value. The payload's own `completeness` stays as the run wrote it, because it
 * describes the execution; `projection` describes this answer. A result whose fields alone pass
 * the budget is left out whole. The stored result never changes.
 */
export function projectSqlResult(
  base: Omit<ResultEnvelope, 'result' | 'projection'>,
  result: SqlResult | undefined,
  budget: number = MCP_RESULT_BUDGET_BYTES
): PostgresqlEnvelope {
  if (result === undefined) return { ...base, projection: { complete: false } };
  const whole: PostgresqlEnvelope = { ...base, result, projection: { complete: true } };
  if (bytesOf(whole) <= budget) return whole;
  // A script over the budget leaves out its kept results first: the summary names every step.
  // Its own rows then fit as any read's do.
  if (result.script && result.script.results.length > 0) {
    const steps = result.script.steps.map(({ result: _kept, ...step }) => step);
    const omitted = result.script.results.length;
    const light = projectSqlResult(base, { ...result, script: { steps, results: [] } }, budget);
    return {
      ...light,
      projection: {
        ...light.projection,
        complete: false,
        reason: 'output-limit',
        omittedResults: omitted
      }
    };
  }
  const payload = tabularOf(result);
  const leftOut: PostgresqlEnvelope = {
    ...base,
    projection: { complete: false, reason: 'output-limit' }
  };
  if (payload === undefined) return leftOut;
  const rows = payload.rows;
  const withRows = (kept: number): PostgresqlEnvelope => ({
    ...base,
    result: { ...result, payload: { ...payload, rows: rows.slice(0, kept) } },
    projection: { complete: false, reason: 'output-limit', omittedItems: rows.length - kept }
  });
  // The count of left-out rows only gets shorter as rows are kept, so a size measured with the
  // largest count never passes the budget.
  let size = bytesOf(withRows(0));
  if (size > budget) return leftOut;
  let kept = 0;
  while (kept < rows.length) {
    const next = size + bytesOf(rows[kept]) + (kept > 0 ? 1 : 0);
    if (next > budget) break;
    size = next;
    kept += 1;
  }
  return withRows(kept);
}

/** A reply's top-level items cut to the first `kept`, or null for a reply that is no container. */
function replyWithItems(reply: RedisReplyJson, kept: number): RedisReplyJson | null {
  if (reply.kind === 'map') return { ...reply, entries: reply.entries.slice(0, kept) };
  if (reply.kind === 'array' || reply.kind === 'set' || reply.kind === 'push') {
    return { ...reply, items: reply.items.slice(0, kept) };
  }
  return null;
}

/**
 * A Redis result for one answer: the reply without `table` (a grid view of the reply, so dropping
 * it cuts nothing). Over the budget it keeps whole top-level items (a map's whole pairs) and counts
 * the rest, as `projectSqlResult` keeps rows; if even the first does not fit, the list is empty.
 * The reply's own `cut` stays. One byte string over the budget, as the whole reply or a container's
 * first item or value, keeps the start that fits and its whole `size`, so `redisBytesCut` reports
 * it cut; any other reply that does not fit is left out.
 */
export function projectRedisResult(
  base: Omit<RedisEnvelope, 'result' | 'projection'>,
  result: RedisResult | undefined,
  budget: number = MCP_RESULT_BUDGET_BYTES
): RedisEnvelope {
  if (result === undefined) return { ...base, projection: { complete: false } };
  const { table: _table, ...shown } = result;
  const whole: RedisEnvelope = { ...base, result: shown, projection: { complete: true } };
  if (bytesOf(whole) <= budget) return whole;
  const leftOut: RedisEnvelope = {
    ...base,
    projection: { complete: false, reason: 'output-limit' }
  };
  const reply = shown.reply;
  const items =
    reply?.kind === 'map' ? reply.entries : reply && 'items' in reply ? reply.items : null;
  const cutOne = (more: Pick<RedisEnvelope, 'projection'>['projection']) =>
    reply ? stringStart(base, shown, reply, budget, more) : null;
  if (reply && 'bytes' in reply) {
    return cutOne({ complete: false, reason: 'output-limit' }) ?? leftOut;
  }
  if (!reply || !items) return leftOut;
  const withItems = (kept: number): RedisEnvelope => ({
    ...base,
    result: { ...shown, reply: replyWithItems(reply, kept) as RedisReplyJson },
    projection: { complete: false, reason: 'output-limit', omittedItems: items.length - kept }
  });
  // The count of left-out items only gets shorter as items are kept, so a size measured with the
  // largest count never passes the budget.
  let size = bytesOf(withItems(0));
  if (size > budget) return leftOut;
  let kept = 0;
  while (kept < items.length) {
    const next = size + bytesOf(items[kept]) + (kept > 0 ? 1 : 0);
    if (next > budget) break;
    size = next;
    kept += 1;
  }
  if (kept === 0 && items.length > 0) {
    const first = cutOne({
      complete: false,
      reason: 'output-limit',
      omittedItems: items.length - 1
    });
    if (first) return first;
  }
  return withItems(kept);
}

/** The start of a byte string: its size stays whole, so the string reads as cut. */
function bytesStart(bytes: RedisBytes, keep: number): RedisBytes {
  const all = Buffer.from(bytes.base64, 'base64');
  return { base64: all.subarray(0, keep).toString('base64'), size: bytes.size };
}

/** A reply whose one byte string, or whose first item's, keeps `keep` bytes; else null. */
function withStringStart(reply: RedisReplyJson, keep: number): RedisReplyJson | null {
  if ('bytes' in reply) return { ...reply, bytes: bytesStart(reply.bytes, keep) };
  if (reply.kind === 'array' || reply.kind === 'set' || reply.kind === 'push') {
    const first = reply.items[0];
    if (!first || !('bytes' in first)) return null;
    return { ...reply, items: [{ ...first, bytes: bytesStart(first.bytes, keep) }] };
  }
  if (reply.kind === 'map') {
    const [name, value] = reply.entries[0] ?? [];
    if (!name || !value || !('bytes' in value)) return null;
    return { ...reply, entries: [[name, { ...value, bytes: bytesStart(value.bytes, keep) }]] };
  }
  return null;
}

/**
 * The answer with the reply's one byte string cut to the bytes that fit the budget, or null when
 * the reply has no such string or not one byte fits. Base64 is 4 characters for 3 bytes, and JSON
 * escapes none of them, so the first guess is close; a smaller one is tried until it fits.
 */
function stringStart(
  base: Omit<RedisEnvelope, 'result' | 'projection'>,
  shown: Omit<RedisResult, 'table'>,
  reply: RedisReplyJson,
  budget: number,
  projection: RedisEnvelope['projection']
): RedisEnvelope | null {
  const envelope = (keep: number): RedisEnvelope | null => {
    const cut = withStringStart(reply, keep);
    return cut ? { ...base, result: { ...shown, reply: cut }, projection } : null;
  };
  const empty = envelope(0);
  if (!empty) return null;
  let keep = Math.floor(((budget - bytesOf(empty)) * 3) / 4);
  while (keep > 0) {
    const answer = envelope(keep) as RedisEnvelope;
    if (bytesOf(answer) <= budget) return answer;
    keep = Math.floor(keep * 0.98) - 1;
  }
  return null;
}
