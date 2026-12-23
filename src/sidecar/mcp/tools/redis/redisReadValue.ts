/**
 * A key read as `redis_read_key` answers it. The inspector's answer in one form an assistant reads:
 *
 * - **string**: a string page, or a JSON document's text, as `{ text }` when its bytes are UTF-8,
 *   else `{ base64, bytes }`. A page that ends inside a character keeps the whole characters
 *   and moves `page.next` back by the bytes it held, so the next page starts them. A JSON text
 *   cut at the bound drops the cut character the same way.
 * - **table**: `{ columns, rows }`; a cell is the exact text, `null`, `{ base64, bytes }` for bytes
 *   that are not UTF-8, or one of those with `cut: true` for a value cut at the cell bound. A
 *   number is never a JSON number: a score, a counter and a TTL are the server's text.
 * - **reply**: any other reply as the console stores it (a stream past 128 columns).
 * - **none**: a type with no reader, with its info command only when the command table runs it.
 *
 * `extra` leaves out a stream's `XINFO STREAM`: its first and last entries are outside the page.
 */
import { classifyRedisCommand } from '@shared/providers/redis/redisClassify';
import type {
  RedisInspectorExtra,
  RedisInspectorPage,
  RedisInspectorRead
} from '@shared/providers/redis/redisInspector';
import type { RedisReplyJson } from '@shared/providers/redis/redisReply';
import { tokenizeRedisText } from '@shared/providers/redis/redisTokens';
import type { SqlCell, TabularPayload } from '@shared/providers/tabular';

/** A table cell in an answer. */
export type ReadCell =
  | string
  | null
  | { base64: string; bytes: number; cut?: true }
  | { text: string; bytes: number; cut: true };

export type ReadValue =
  | { shape: 'string'; text: string }
  | { shape: 'string'; base64: string; bytes: number }
  | { shape: 'table'; columns: string[]; rows: ReadCell[][] }
  | { shape: 'reply'; reply: RedisReplyJson }
  | { shape: 'none'; infoCommand: string | null };

const strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** The text of `bytes` when they are UTF-8, else null. */
function textOf(bytes: Uint8Array): string | null {
  try {
    return strict.decode(bytes);
  } catch {
    return null;
  }
}

/** One cell of a table in an answer. */
export function readCellOf(cell: SqlCell | undefined): ReadCell {
  if (cell === null || cell === undefined) return null;
  if (typeof cell === 'string') return cell;
  if (cell.kind === 'bytes') {
    const bytes = Buffer.from(cell.hex, 'hex');
    return {
      base64: bytes.toString('base64'),
      bytes: cell.originalBytes,
      ...(bytes.length < cell.originalBytes ? { cut: true as const } : {})
    };
  }
  return { text: cell.prefix, bytes: cell.originalBytes, cut: true };
}

/** A table in an answer: its column names, and its rows with each cell's form. */
function readTableOf(table: TabularPayload): {
  columns: string[];
  rows: ReadCell[][];
} {
  return {
    columns: table.columns.map((column) => column.name),
    rows: table.rows.map((row) => row.map(readCellOf))
  };
}

/** The info command of a type with no reader, when the command table runs it. */
function acceptedCommand(text: string | null): string | null {
  if (text === null) return null;
  const [line, ...rest] = tokenizeRedisText(text);
  if (!line?.ok || rest.length > 0) return null;
  return classifyRedisCommand(line.args).ok ? text : null;
}

/** A string page's bytes: the whole characters, and how many trailing bytes it held back. */
function stringPage(bytes: Uint8Array, more: boolean): { value: ReadValue; held: number } {
  const whole = textOf(bytes);
  if (whole !== null) return { value: { shape: 'string', text: whole }, held: 0 };
  // A page cut inside a character: up to 3 bytes of it belong to the next page.
  if (more) {
    for (let held = 1; held <= 3 && held < bytes.length; held++) {
      const text = textOf(bytes.subarray(0, bytes.length - held));
      if (text !== null) return { value: { shape: 'string', text }, held };
    }
  }
  return {
    value: { shape: 'string', base64: Buffer.from(bytes).toString('base64'), bytes: bytes.length },
    held: 0
  };
}

/** The extra facts an answer keeps: every one but a stream's `XINFO STREAM`. */
function extraOf(extra: RedisInspectorExtra | undefined): Record<string, unknown> | undefined {
  if (!extra) return undefined;
  const { info: _info, groups, consumers, ...rest } = extra;
  const kept: Record<string, unknown> = { ...rest };
  if (groups !== undefined) kept['groups'] = groups === null ? null : readTableOf(groups);
  if (consumers !== undefined) {
    kept['consumers'] = consumers === null ? null : readTableOf(consumers);
  }
  return Object.keys(kept).length === 0 ? undefined : kept;
}

/** The value, the page and the extra facts of an `ok` read. */
export function readValueOf(read: Extract<RedisInspectorRead, { state: 'ok' }>): {
  value: ReadValue;
  page: RedisInspectorPage;
  extra?: Record<string, unknown>;
} {
  const { value, page, fact } = read;
  if (value.shape === 'none') {
    return { value: { shape: 'none', infoCommand: acceptedCommand(value.infoCommand) }, page };
  }
  const extra = extraOf(value.extra);
  const withExtra = extra === undefined ? {} : { extra };
  if (value.shape === 'table') {
    return { value: { shape: 'table', ...readTableOf(value.table) }, page, ...withExtra };
  }
  const reply = value.reply;
  const textual = fact.type === 'string' || fact.type === 'ReJSON-RL';
  if (textual && reply.kind === 'bulk') {
    const bytes = new Uint8Array(Buffer.from(reply.bytes.base64, 'base64'));
    // A JSON text cut at the string bound has no next page, but its cut can split a character
    // too.
    const { value: text, held } = stringPage(bytes, page.next !== null || page.cut !== null);
    if (held === 0) return { value: text, page, ...withExtra };
    const next = page.next === null ? null : String(Number(page.next) - held);
    return { value: text, page: { ...page, next, kept: page.kept - held }, ...withExtra };
  }
  return { value: { shape: 'reply', reply }, page, ...withExtra };
}
