/**
 * The hash reader of the key inspector. A page is one uncut `HSCAN` batch (its cursor names the
 * batch end); an oversized batch is asked again with a smaller `COUNT`, and a one-field batch is
 * kept with cells cut at 1 MiB. Never `HGETALL`, `HVALS` or `HKEYS`. Field TTLs are a third read,
 * `HPTTL key FIELDS n ...` in milliseconds: null for no TTL, `denied` when refused, `unavailable`
 * on another error (Redis before 7.4, Valkey 8.1), `skipped` for field names over 1 MiB. Without a
 * read the page has no `ttl` column, so no cell claims "no TTL".
 */
import type { RedisInspectorExtra } from '@shared/providers/redis/redisInspector';
import type { SqlCell } from '@shared/providers/tabular';
import { serverErrorOf } from '../client/redisErrors';
import { replyText } from '../client/redisReplies';
import {
  bytesCell,
  cellBytes,
  columnsOf,
  type Reader,
  type ReaderContext,
  scanBatch,
  scanCommands,
  scanCounts,
  shrinkAttempts,
  tableOf
} from './common';

/**
 * The TTL of each field of the page, or why there is none. `undefined` is a field that `HPTTL`
 * says is gone (`-2`): it went away after `HSCAN`, so its row leaves the page.
 */
async function fieldTtls(
  { key, read, bounds }: ReaderContext,
  fields: readonly Uint8Array[]
): Promise<{
  state: NonNullable<RedisInspectorExtra['fieldTtls']>;
  ttls: (SqlCell | undefined)[];
}> {
  if (fields.length === 0) return { state: 'none', ttls: [] };
  const names = fields.reduce((sum, field) => sum + field.length, 0);
  if (names > bounds.cellBytes) return { state: 'skipped', ttls: [] };
  const [reply] = await read([['HPTTL', key, 'FIELDS', String(fields.length), ...fields]]);
  if (reply?.kind === 'error') {
    return {
      state: serverErrorOf(reply, []).prefix === 'NOPERM' ? 'denied' : 'unavailable',
      ttls: []
    };
  }
  const items = reply?.kind === 'array' ? reply.items : [];
  // -1 is a field with no TTL: a null cell, never a number.
  const ttls = fields.map((_, i) => {
    const item = items[i];
    const text = item ? replyText(item) : '-1';
    return text === '-2' ? undefined : text === '-1' ? null : text;
  });
  return { state: 'read', ttls };
}

export const hashReader: Reader = {
  attempts: shrinkAttempts,
  commands: (context, attempt) => scanCommands('HSCAN', context, attempt),
  async build(context, [reply], attempt) {
    const batch = await scanBatch('HSCAN', context, reply, attempt);
    const fields: Uint8Array[] = [];
    let rows: SqlCell[][] = [];
    const seen = new Set<string>();
    let bytes = 0;
    for (let i = 0; i + 1 < batch.keys.length; i += 2) {
      const field = batch.keys[i] as Uint8Array;
      // HSCAN may give a field twice; the page shows it once.
      const id = Buffer.from(field).toString('base64');
      if (seen.has(id)) continue;
      seen.add(id);
      const row = [
        bytesCell(field, context.bounds.cellBytes),
        bytesCell(batch.keys[i + 1] as Uint8Array, context.bounds.cellBytes)
      ];
      bytes += row.reduce((sum, cell) => sum + cellBytes(cell), 0);
      fields.push(field);
      rows.push(row);
    }
    // The last attempt keeps its batch: `COUNT` is a hint, so the budget is best effort there.
    if (bytes > context.bounds.payloadBytes && attempt < scanCounts(context.pageSize).length - 1) {
      return 'retry';
    }
    const ttls = await fieldTtls(context, fields);
    const read = ttls.state === 'read';
    if (read) {
      rows = rows.flatMap((row, i) => {
        const ttl = ttls.ttls[i];
        return ttl === undefined ? [] : [[...row, ttl]];
      });
    }
    const columns = columnsOf([
      ['field', 'text', 'bulk'],
      ['value', 'text', 'bulk'],
      ...(read ? [['ttl', 'integer', 'integer'] as const] : [])
    ]);
    const table = tableOf(columns, rows);
    return {
      value: { shape: 'table', table, extra: { fieldTtls: ttls.state } },
      page: {
        cursor: context.cursor,
        next: batch.cursor === '0' ? null : batch.cursor,
        unit: 'fields',
        kept: rows.length,
        cut: table.completeness.valuesComplete ? null : 'values'
      }
    };
  }
};
