/**
 * How a Redis value's table cells look: the grid's one cell draws each through
 * `SqlColumnLook.display`, and its title through `SqlColumnLook.title`.
 *
 * - **Text** draws as it is. A control character draws as its escape, a line break as `\n`,
 *   because a cell is one line, and the cell draws in the binary colour.
 * - **Bytes that are not UTF-8** draw as escapes: the text of each valid character and `\xNN` for
 *   each other byte, a backslash doubled, in the binary colour, with no `bytes` badge. The title
 *   says so and holds the escapes, not the hex.
 * - **A hash field's TTL** (`ttl`) draws in words, such as `29m 52s`, as it was read: it does not
 *   count down. Its title keeps the milliseconds and the time of its page's read.
 *   An empty one is "No TTL". A row of a page that read no TTLs
 *   (skipped or denied) draws a dim "Not read", with the reason as its title.
 * - **An empty cell** of another column, such as a stream entry with no such field, draws a dim
 *   "(none)". In a console's reply the cell is a null reply, so it draws a dim "(nil)", as
 *   redis-cli prints one (`redisConsoleColumnLook`). Neither title says SQL.
 *
 * The copies and the exports keep the exact cell.
 */
import type {
  ColumnLookOf,
  SqlCellDisplay,
  SqlColumnLook
} from '@renderer/workspace/providers/sql/sqlColumnLook';
import { redisValueTokens } from '@shared/providers/redis/redisBytesText';
import type { SqlCell, SqlColumn } from '@shared/providers/sql/sqlResult';
import type { FieldTtlRead } from './inspector/redisInspector.value';
import { ttlText, ttlTitle } from './redisKeyLook';

const enc = new TextEncoder();

/** The bytes of a cell's value, or of its start when it is cut. */
function bytesOfCell(cell: Exclude<SqlCell, null>): Uint8Array {
  if (typeof cell === 'string') return enc.encode(cell);
  if (cell.kind === 'truncated') return enc.encode(cell.prefix);
  return Uint8Array.from({ length: cell.hex.length / 2 }, (_, i) =>
    Number.parseInt(cell.hex.slice(i * 2, i * 2 + 2), 16)
  );
}

/**
 * A cell's text on one line: escapes, with a line break and a tab escaped too. A cell with an
 * escape doubles its backslashes, as the key text does, so the four characters `\n` and a line
 * break never draw alike.
 */
function oneLine(bytes: Uint8Array): SqlCellDisplay {
  const tokens = redisValueTokens(bytes);
  const binary = tokens.some((token) => token.escape || token.text === '\n' || token.text === '\t');
  let text = '';
  for (const token of tokens) {
    if (token.text === '\n') text += '\\n';
    else if (token.text === '\t') text += '\\t';
    else if (token.text === '\\' && binary) text += '\\\\';
    else text += token.text;
  }
  return { text, binary };
}

/** A hash's field TTL column: the integer `ttl` column the hash reader adds. */
const isTtlColumn = (column: SqlColumn) => column.name === 'ttl' && column.category === 'integer';
const isTtlText = (cell: SqlCell): cell is string =>
  typeof cell === 'string' && /^-?[0-9]+$/.test(cell);

/** Why a row's page read no field TTLs, as the title of its Not read cell. */
const UNREAD_TITLES: Record<Extract<FieldTtlRead, { unread: string }>['unread'], string> = {
  unavailable: 'Not read: this server has no field TTLs.',
  denied: 'Not read: no permission to read the field TTLs of this page.',
  skipped: 'Not read: the field names of this page are too long to read their TTLs.',
  none: 'Not read: the page had no fields.'
};

/**
 * The display of one cell of `column`, or null for a cell that draws as its text. `read` is the
 * field TTL read of the cell's row, for a hash's value.
 */
export function redisCellDisplay(
  column: SqlColumn,
  cell: SqlCell,
  empty = '(none)',
  read?: FieldTtlRead
): SqlCellDisplay | null {
  if (isTtlColumn(column)) {
    if (read && 'unread' in read) return { text: 'Not read', binary: false, dim: true };
    if (cell === null) return { text: 'No TTL', binary: false, dim: true };
    // The words of a TTL do not take the time of the read: the cell shows it as read.
    if (isTtlText(cell))
      return { text: ttlText(cell, 0).text?.replace(/^TTL /, '') ?? 'No TTL', binary: false };
  }
  if (cell === null) return { text: empty, binary: false, dim: true };
  const display = oneLine(bytesOfCell(cell));
  // A plain text cell draws as every engine does: its search marks and its category's face.
  return display.binary || typeof cell !== 'string' ? display : null;
}

const byteCount = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'byte' : 'bytes'}`;

/**
 * The title of one cell of `column` in Redis's words, or undefined for the title every engine
 * gives (a text cell's own text). `nullTitle` is what an empty cell is.
 */
export function redisCellTitle(
  column: SqlColumn,
  cell: SqlCell,
  nullTitle: string,
  read?: FieldTtlRead
): string | undefined {
  if (isTtlColumn(column)) {
    if (read && 'unread' in read) return UNREAD_TITLES[read.unread];
    if (cell === null) return 'The field has no expiry.';
    if (isTtlText(cell)) return read ? ttlTitle(cell, read.readAt) : `PTTL ${cell} ms`;
  }
  if (cell === null) return nullTitle;
  if (typeof cell === 'string' || cell.kind !== 'bytes') return undefined;
  const what = `Bytes that are not UTF-8 text, shown as escapes: ${byteCount(cell.originalBytes)}.`;
  const kept = cell.hex.length / 2;
  if (kept < cell.originalBytes) {
    return `${what} Cut at ${byteCount(kept)}. Open the value to see the whole start.`;
  }
  const text = oneLine(bytesOfCell(cell)).text;
  return text.length <= 2000 ? `${what}\n${text}` : what;
}

const EMPTY_TITLE = 'No value: the entry has no such field.';
const NIL_TITLE = 'A null reply (nil).';

function lookOf(
  column: SqlColumn,
  empty: string,
  nullTitle: string,
  readOf: (rowIndex: number | undefined) => FieldTtlRead | undefined = () => undefined
): SqlColumnLook {
  return {
    token: null,
    instant: null,
    display: (cell, rowIndex) => redisCellDisplay(column, cell, empty, readOf(rowIndex)),
    title: (cell, rowIndex) => redisCellTitle(column, cell, nullTitle, readOf(rowIndex))
  };
}

/** The Redis look of a column: no type colour, no instant, the Redis cell display and title. */
export const redisColumnLook: ColumnLookOf = (column) => lookOf(column, '(none)', EMPTY_TITLE);

/**
 * The look of a key's own value table: a hash row's TTL cell takes the field TTL read of its row,
 * in the table's row order (`fieldTtlReads`). With no reads it is `redisColumnLook`.
 */
export function redisValueLook(reads: readonly FieldTtlRead[] | undefined): ColumnLookOf {
  if (!reads) return redisColumnLook;
  const readOf = (rowIndex: number | undefined) =>
    rowIndex === undefined ? undefined : reads[rowIndex];
  return (column) => lookOf(column, '(none)', EMPTY_TITLE, readOf);
}

/** The look of a console reply's table: a null item is `(nil)`. */
export const redisConsoleColumnLook: ColumnLookOf = (column) => lookOf(column, '(nil)', NIL_TITLE);
