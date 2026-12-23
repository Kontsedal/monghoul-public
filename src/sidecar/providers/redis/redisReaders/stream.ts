/**
 * The stream reader of the key inspector: a page of entries by `XRANGE` with `XINFO STREAM` and
 * `XINFO GROUPS` in the same read, and each group's `XINFO CONSUMERS` in a third.
 * - Entries: the cursor is `0` or the last kept ID; later pages start at the exclusive `(id` (Redis
 *   6.2). Columns are `id` and field names in first-seen order (a repeated field gets another
 *   column of the same name; a missing one is null). A page keeps what fits in 8 MiB, at least one
 *   entry; over 128 field columns the page is the `XRANGE` reply itself.
 * - Groups: at most 100 groups and 100 consumers, `groupsCut` when cut. A refused `XINFO GROUPS`
 *   says `denied`; `entries-read` and `lag` are null when not sent.
 */

import { redisBytesText } from '@shared/providers/redis/redisBytesText';
import type { RedisInspectorExtra } from '@shared/providers/redis/redisInspector';
import { RD_INSPECTOR_PAGE, type RedisReaderBounds } from '@shared/providers/redis/redisLimits';
import type { SqlCategory, SqlCell } from '@shared/providers/tabular';
import { serverErrorOf } from '../client/redisErrors';
import { type RedisReply, replyText } from '../client/redisReplies';
import { isReplyCut, replyJsonOf } from '../run/redisReplyJson';
import {
  bytesCell,
  columnsOf,
  type Reader,
  type ReaderContext,
  rangeCount,
  rowsWithin,
  shrinkAttempts,
  tableOf
} from './common';

/** A stream entry ID, `ms-seq`. */
const ENTRY_ID = /^[0-9]{1,20}-[0-9]{1,20}$/;

/** The bounds of a reply in a page: as many items as a page, a value as long as a cell. */
const replyBoundsOf = (bounds: RedisReaderBounds) => ({
  maxItems: bounds.items,
  maxValueBytes: bounds.cellBytes
});

const bytesOfReply = (reply: RedisReply | undefined): Uint8Array =>
  reply && 'bytes' in reply ? reply.bytes : new TextEncoder().encode(reply ? replyText(reply) : '');

interface Entry {
  reply: RedisReply;
  id: string;
  pairs: [Uint8Array, Uint8Array][];
}

/** One entry of an `XRANGE` reply: its ID and its field and value pairs. */
function entryOf(reply: RedisReply): Entry | null {
  if (reply.kind !== 'array' || reply.items.length !== 2) return null;
  const [id, fields] = reply.items as [RedisReply, RedisReply];
  const flat =
    fields.kind === 'array' ? fields.items : fields.kind === 'map' ? fields.entries.flat() : [];
  const pairs: [Uint8Array, Uint8Array][] = [];
  for (let i = 0; i + 1 < flat.length; i += 2) {
    pairs.push([bytesOfReply(flat[i]), bytesOfReply(flat[i + 1])]);
  }
  return { reply, id: replyText(id), pairs };
}

/** The fields of a reply that is a RESP3 map or RESP2's flat array, by name. */
function fieldsOf(reply: RedisReply): Map<string, RedisReply> {
  const entries: [RedisReply, RedisReply | undefined][] =
    reply.kind === 'map'
      ? reply.entries
      : reply.kind === 'array'
        ? reply.items.flatMap((item, i, all) => (i % 2 === 0 ? [[item, all[i + 1]]] : []))
        : [];
  return new Map(
    entries.flatMap(([key, value]) => (value ? [[replyText(key), value] as const] : []))
  );
}

/** A fact as a cell: a name's exact bytes, a number's text, or null when missing or nil. */
function factCell(value: RedisReply | undefined, cellBytes: number): SqlCell {
  if (!value || value.kind === 'null') return null;
  return 'bytes' in value ? bytesCell(value.bytes, cellBytes) : replyText(value);
}

/** One column of a facts table: its name, the reply field it reads, and its category. */
type FactSpec = readonly [name: string, field: string, category: SqlCategory];

/** A table of named facts, one row an item. */
const factsTable = (
  items: readonly Map<string, RedisReply>[],
  specs: readonly FactSpec[],
  cellBytes: number
) =>
  tableOf(
    columnsOf(
      specs.map(([name, , category]) => [name, category, category === 'text' ? 'bulk' : 'integer'])
    ),
    items.map((fields) => specs.map(([, field]) => factCell(fields.get(field), cellBytes)))
  );

const GROUP_FACTS: readonly FactSpec[] = [
  ['group', 'name', 'text'],
  ['consumers', 'consumers', 'integer'],
  ['pending', 'pending', 'integer'],
  ['last-delivered-id', 'last-delivered-id', 'text'],
  ['entries-read', 'entries-read', 'integer'],
  ['lag', 'lag', 'integer']
];

/** The consumer facts; `group` is a field the reader adds to each consumer. */
const CONSUMER_FACTS: readonly FactSpec[] = [
  ['group', 'group', 'text'],
  ['consumer', 'name', 'text'],
  ['pending', 'pending', 'integer'],
  ['idle (ms)', 'idle', 'integer']
];

/** The groups and their consumers, or why there are none. */
async function groupsOf(
  { key, read, bounds }: ReaderContext,
  reply: RedisReply | undefined
): Promise<RedisInspectorExtra> {
  if (!reply || reply.kind === 'error') {
    const denied = reply?.kind === 'error' && serverErrorOf(reply, []).prefix === 'NOPERM';
    return {
      groups: null,
      consumers: null,
      groupsState: denied ? 'denied' : 'unavailable',
      groupsCut: false
    };
  }
  const all = reply.kind === 'array' ? reply.items.map(fieldsOf) : [];
  const groups = all.slice(0, RD_INSPECTOR_PAGE.groups);
  let cut = all.length > groups.length;
  const names = groups.map((fields) => fields.get('name'));
  const replies =
    names.length > 0
      ? await read(names.map((name) => ['XINFO', 'CONSUMERS', key, bytesOfReply(name)]))
      : [];
  const consumers: Map<string, RedisReply>[] = [];
  let consumersState: RedisInspectorExtra['consumersState'] = 'read';
  for (const [i, listed] of replies.entries()) {
    if (listed.kind !== 'array') {
      // A group deleted after XINFO GROUPS has no consumers to show; the others still show.
      if (listed.kind === 'error' && serverErrorOf(listed, []).prefix === 'NOGROUP') continue;
      // A refused or failed XINFO CONSUMERS says why the consumers are missing.
      consumersState =
        listed.kind === 'error' && serverErrorOf(listed, []).prefix === 'NOPERM'
          ? 'denied'
          : 'unavailable';
      continue;
    }
    cut ||= listed.items.length > RD_INSPECTOR_PAGE.consumers;
    for (const item of listed.items.slice(0, RD_INSPECTOR_PAGE.consumers)) {
      const fields = fieldsOf(item);
      const group = names[i];
      if (group) fields.set('group', group);
      consumers.push(fields);
    }
  }
  return {
    // The read's cell bound, so an MCP read's smaller bounds reach the names.
    groups: factsTable(groups, GROUP_FACTS, bounds.cellBytes),
    consumers:
      consumersState === 'read' ? factsTable(consumers, CONSUMER_FACTS, bounds.cellBytes) : null,
    groupsState: 'read',
    consumersState,
    groupsCut: cut
  };
}

/** A reply that is a flat array of names and values (RESP2), as the map RESP3 sends. */
function asMap(reply: RedisReply): RedisReply {
  if (reply.kind !== 'array' || reply.items.length % 2 !== 0) return reply;
  return {
    kind: 'map',
    entries: [...fieldsOf(reply).entries()].map(([name, value]) => [
      { kind: 'bulk', bytes: new TextEncoder().encode(name) },
      value
    ])
  };
}

/** The longest column name, in characters: a field name of 1 MiB would fill the header. */
const COLUMN_NAME_CHARACTERS = 256;

/** A field name as a column name: its escaped text, cut with an ellipsis. */
function columnName(field: Uint8Array): string {
  const text = redisBytesText(field);
  return text.length > COLUMN_NAME_CHARACTERS
    ? `${text.slice(0, COLUMN_NAME_CHARACTERS - 1)}\u2026`
    : text;
}

/** How many entries fit the page budget as reply JSON, at least one. */
function entriesWithin(entries: readonly Entry[], payloadBytes: number): number {
  let bytes = 0;
  for (const [i, entry] of entries.entries()) {
    // Base64 is 4 bytes for 3, and each byte string has its own few bytes of JSON around it.
    bytes += entry.id.length + entry.pairs.reduce((sum, [f, v]) => sum + f.length + v.length, 0);
    if ((bytes * 4) / 3 + 60 * (i + 1) > payloadBytes) return Math.max(1, i);
  }
  return entries.length;
}

export const streamReader: Reader = {
  attempts: shrinkAttempts,
  commands({ key, cursor, pageSize }, attempt) {
    if (cursor !== '0' && !ENTRY_ID.test(cursor)) return null;
    const start = cursor === '0' ? '-' : `(${cursor}`;
    // XINFO STREAM holds the first and the last entry, so it goes out on the first attempt only:
    // a stream whose last entry is too large still reads its first page.
    return [
      ['XRANGE', key, start, '+', 'COUNT', String(rangeCount(pageSize, attempt))],
      ...(attempt === 0 ? [['XINFO', 'STREAM', key]] : []),
      ['XINFO', 'GROUPS', key]
    ];
  },
  async build(context, [range, ...rest], attempt) {
    const [info, groups] = attempt === 0 ? rest : [undefined, ...rest];
    const entries = (range?.kind === 'array' ? range.items : []).flatMap((item) => {
      const entry = entryOf(item);
      return entry ? [entry] : [];
    });
    // A page as long as asked may have more after it.
    const full = entries.length >= rangeCount(context.pageSize, attempt);
    const extra = await groupsOf(context, groups);
    if (info && info.kind !== 'error') {
      extra.info = replyJsonOf(asMap(info), replyBoundsOf(context.bounds));
    }
    // The columns: the field names in the order first seen, a repeat in one entry as one more.
    const columnOf = new Map<string, number>();
    const names: Uint8Array[] = [];
    const placed = entries.map(({ pairs }) => {
      const times = new Map<string, number>();
      return pairs.map(([field, value]) => {
        const id = Buffer.from(field).toString('base64');
        const time = times.get(id) ?? 0;
        times.set(id, time + 1);
        const slot = `${id}#${time}`;
        if (!columnOf.has(slot)) {
          columnOf.set(slot, names.length);
          names.push(field);
        }
        return [columnOf.get(slot) as number, value] as const;
      });
    });
    if (names.length > RD_INSPECTOR_PAGE.streamColumns) {
      const kept = entriesWithin(entries, context.bounds.payloadBytes);
      const last = entries[kept - 1];
      const reply = replyJsonOf(
        { kind: 'array', items: entries.slice(0, kept).map((entry) => entry.reply) },
        replyBoundsOf(context.bounds)
      );
      return {
        value: { shape: 'reply', reply, extra },
        page: {
          cursor: context.cursor,
          next: last && (kept < entries.length || full) ? last.id : null,
          unit: 'entries',
          kept,
          cut: kept < entries.length ? 'bytes' : isReplyCut(reply) ? 'values' : null
        }
      };
    }
    const rows: SqlCell[][] = entries.map(({ id }, i) => {
      const row: SqlCell[] = [id, ...names.map(() => null)];
      for (const [column, value] of placed[i] ?? []) {
        row[column + 1] = bytesCell(value, context.bounds.cellBytes);
      }
      return row;
    });
    const kept = rowsWithin(rows, context.bounds.payloadBytes);
    const table = tableOf(
      columnsOf([
        ['id', 'text', 'bulk'],
        ...names.map((name) => [columnName(name), 'text', 'bulk'] as const)
      ]),
      rows.slice(0, kept)
    );
    const last = entries[kept - 1];
    return {
      value: { shape: 'table', table, extra },
      page: {
        cursor: context.cursor,
        next: last && (kept < rows.length || full) ? last.id : null,
        unit: 'entries',
        kept,
        cut: kept < rows.length ? 'bytes' : table.completeness.valuesComplete ? null : 'values'
      }
    };
  }
};
