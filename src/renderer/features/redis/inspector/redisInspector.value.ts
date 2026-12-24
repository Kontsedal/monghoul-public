/**
 * The key inspector's value as it grows by Load more.
 * Pure: `mergePage` adds one `ok` page of `redisInspector.read` to the value read so far.
 *
 * - **A string** is its pages of bytes, in order. The client joins them, so a character split at a
 *   page edge is one character again.
 * - **A table** (hash, set, list, sorted set, stream) adds the rows whose first cell it does not
 *   hold: a hash's field, a set's member, a list's index, a sorted set's rank, a stream's ID. A
 *   `HSCAN` or `SSCAN` cursor may give a row again in a later batch; the server dedupes inside one
 *   page only. A stream page names only the fields it saw, so the columns join by name, a new
 *   column after the old ones and the old rows with a null cell in it. A hash keeps the field TTL
 *   read of each row (`fieldTtlReads`): the time of its page's read, or why that page read none,
 *   so a row of a page that read no TTLs is not a field with no TTL.
 * - **JSON, a reply and a type with no reader** have one page: a new one takes the place.
 *
 * The value stops at 50,000 rows or 16 MiB of a string; Load more is then off.
 */

import { bytesOfBase64 } from '@shared/providers/redis/redisChangePlans';
import type {
  RedisInspectorExtra,
  RedisInspectorRead,
  RedisInspectorValue
} from '@shared/providers/redis/redisInspector';
import type { RedisReplyJson } from '@shared/providers/redis/redisReply';
import type { SqlCell, SqlColumn, TabularPayload } from '@shared/providers/tabular';
import { isCutCell } from '@shared/providers/tabular';

/** The rows of a table the inspector holds at most. */
export const INSPECTOR_MAX_ROWS = 50_000;
/** The bytes of a string the inspector holds at most. */
export const INSPECTOR_MAX_STRING_BYTES = 16 * 1024 * 1024;

/** A hash row's field TTL read: the time its page was read, or why that page read no TTLs. */
export type FieldTtlRead =
  { readAt: number } | { unread: Exclude<NonNullable<RedisInspectorExtra['fieldTtls']>, 'read'> };

/** A table value; a hash's holds the field TTL read of each row, in the table's row order. */
export type RedisMergedTable = Extract<RedisInspectorValue, { shape: 'table' }> & {
  fieldTtlReads?: readonly FieldTtlRead[];
};

export type RedisMergedValue =
  | { shape: 'string'; chunks: Uint8Array[]; length: number }
  | RedisMergedTable
  | Exclude<RedisInspectorValue, { shape: 'table' }>;

type OkRead = Extract<RedisInspectorRead, { state: 'ok' }>;

/**
 * A cell's identity: two different values never share one, because a text cell, a hex cell and
 * a cut cell each have their own prefix.
 */
export function cellIdentity(cell: SqlCell | undefined): string {
  if (cell === undefined || cell === null) return 'n:';
  if (typeof cell === 'string') return `s:${cell}`;
  if (cell.kind === 'bytes') return `b:${cell.hex}:${cell.originalBytes}`;
  return `t:${cell.originalBytes}:${cell.prefix}`;
}

/** A string's page as bytes: the one `bulk` of a string read. */
function bulkBytes(reply: RedisReplyJson): Uint8Array | null {
  return reply.kind === 'bulk' ? bytesOfBase64(reply.bytes.base64) : null;
}

/** Columns `c0`, `c1`... by their place, as every Redis table numbers them. */
const numbered = (columns: readonly SqlColumn[]): SqlColumn[] =>
  columns.map((column, ordinal) => ({ ...column, id: `c${ordinal}`, ordinal }));

/** A table with the completeness of its cells: a cut cell makes its values incomplete. */
function withCompleteness(columns: SqlColumn[], rows: SqlCell[][]): TabularPayload {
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

/**
 * `next` joined to `held`: the columns by name, the n-th column of a name to the n-th of the same
 * name, a new one at the end; the rows whose first cell `held` lacks, up to the cap.
 */
export function joinTables(held: TabularPayload, next: TabularPayload): TabularPayload {
  const columns = [...held.columns];
  const place = next.columns.map((column, at) => {
    const nth = next.columns.slice(0, at).filter((one) => one.name === column.name).length;
    const same = columns.filter((one) => one.name === column.name);
    const found = same[nth];
    if (found) return columns.indexOf(found);
    columns.push(column);
    return columns.length - 1;
  });
  const widen = (row: readonly SqlCell[]): SqlCell[] => [
    ...row,
    ...Array.from({ length: columns.length - row.length }, () => null)
  ];
  const rows = held.rows.map(widen);
  const seen = new Set(rows.map((row) => cellIdentity(row[0])));
  for (const row of next.rows) {
    if (rows.length >= INSPECTOR_MAX_ROWS) break;
    const id = cellIdentity(row[0]);
    if (seen.has(id)) continue;
    seen.add(id);
    const cells: SqlCell[] = Array.from({ length: columns.length }, () => null);
    for (const [at, cell] of row.entries()) cells[place[at] as number] = cell;
    rows.push(cells);
  }
  return withCompleteness(numbered(columns), rows);
}

/** Whether a merged value is at a cap, so Load more stops. */
export function atCap(value: RedisMergedValue | undefined): boolean {
  if (!value) return false;
  if (value.shape === 'string') return value.length >= INSPECTOR_MAX_STRING_BYTES;
  return value.shape === 'table' && value.table.rows.length >= INSPECTOR_MAX_ROWS;
}

/** The rows or bytes the value holds, for "Loaded N of M". */
export function loadedCount(value: RedisMergedValue | undefined): number {
  if (!value) return 0;
  if (value.shape === 'string') return value.length;
  return value.shape === 'table' ? value.table.rows.length : 0;
}

/** A hash page's field TTL read, or undefined for a table of another type. */
function fieldTtlReadOf(value: RedisInspectorValue, readAt: number): FieldTtlRead | undefined {
  const state = value.shape === 'table' ? value.extra?.fieldTtls : undefined;
  if (state === undefined) return undefined;
  return state === 'read' ? { readAt } : { unread: state };
}

/**
 * The value after one `ok` page. `held` is the value of the earlier pages of the same key and
 * type, or undefined for a first page. `readAt` is when the page was read, for its field TTLs.
 */
export function mergePage(
  held: RedisMergedValue | undefined,
  read: OkRead,
  readAt: number = read.observedAt
): RedisMergedValue {
  const { value } = read;
  const ttlRead = fieldTtlReadOf(value, readAt);
  if (read.fact.type === 'string' && value.shape === 'reply') {
    const bytes = bulkBytes(value.reply);
    if (bytes) {
      const chunks = held?.shape === 'string' ? held.chunks : [];
      const length = held?.shape === 'string' ? held.length : 0;
      return { shape: 'string', chunks: [...chunks, bytes], length: length + bytes.length };
    }
  }
  if (value.shape === 'table' && held?.shape === 'table') {
    const table = joinTables(held.table, value.table);
    if (!ttlRead) return { ...value, table };
    // The held rows keep their reads; the rows this page added, at the end, take its read.
    const before = held.fieldTtlReads ?? held.table.rows.map(() => ttlRead);
    const added = table.rows.length - held.table.rows.length;
    return {
      ...value,
      table,
      fieldTtlReads: [...before, ...Array.from({ length: added }, () => ttlRead)]
    };
  }
  if (value.shape === 'table' && ttlRead) {
    return { ...value, fieldTtlReads: value.table.rows.map(() => ttlRead) };
  }
  return value;
}
