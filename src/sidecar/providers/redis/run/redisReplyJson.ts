/**
 * A reply of the server as JSON: the `RedisReply` tree with each byte string as base64 and its
 * real size, and each number as its text. A byte string over `maxValueBytes` keeps its start; a container over
 * `maxItems` keeps its first items and says so in `cut`. A tree the reader cut in keep mode
 * already holds a part: its `size` and `cut.total` are the server's counts. The key
 * inspector's stream reader uses it. `consoleResultParts` makes what a console run stores of a
 * reply: the JSON, the table of a flat reply, the completeness, or the run's error.
 */
import { redisCommandName } from '@shared/providers/redis/redisCommandTable';
import { RD_CONSOLE_REPLY } from '@shared/providers/redis/redisLimits';
import { type RedisReplyJson, redisBytesCut } from '@shared/providers/redis/redisReply';
import type { RedisCompletenessReason } from '@shared/providers/redis/redisResult';
import {
  isCutCell,
  type SqlCategory,
  type SqlCell,
  type SqlCompletenessReason,
  type TabularPayload
} from '@shared/providers/tabular';
import { serverErrorOf } from '../client/redisErrors';
import type { RedisReply } from '../client/redisReplies';
import { bytesCell, columnsOf } from '../redisReaders/common';
import { hideConfigSecrets } from './redisRedaction';

export interface ReplyJsonBounds {
  /** The items a container keeps. */
  maxItems: number;
  /** The bytes a byte string keeps. */
  maxValueBytes: number;
}

/** A byte string's bytes; `size` is the value's whole size when the reader kept its start. */
const bytesOf = (
  bytes: Uint8Array,
  size: number | undefined,
  { maxValueBytes }: ReplyJsonBounds
) => ({
  base64: Buffer.from(bytes.subarray(0, maxValueBytes)).toString('base64'),
  size: size ?? bytes.length
});

/**
 * The cut of a container that holds `length` items of the `total` the server sent, or nothing
 * when it keeps them all.
 */
function cutOf(length: number, total: number, { maxItems }: ReplyJsonBounds) {
  const kept = Math.min(length, maxItems);
  return kept < total ? { cut: { kept, total } } : {};
}

export function replyJsonOf(reply: RedisReply, bounds: ReplyJsonBounds): RedisReplyJson {
  const pairs = (entries: [RedisReply, RedisReply][]): [RedisReplyJson, RedisReplyJson][] =>
    entries
      .slice(0, bounds.maxItems)
      .map(([key, value]) => [replyJsonOf(key, bounds), replyJsonOf(value, bounds)]);
  const attributes = reply.attributes ? { attributes: pairs(reply.attributes) } : {};
  switch (reply.kind) {
    case 'simple':
    case 'error':
    case 'bulk':
      return { kind: reply.kind, bytes: bytesOf(reply.bytes, reply.size, bounds), ...attributes };
    case 'verbatim':
      return {
        kind: 'verbatim',
        format: reply.format,
        bytes: bytesOf(reply.bytes, reply.size, bounds),
        ...attributes
      };
    case 'integer':
    case 'double':
    case 'bignum':
      return { kind: reply.kind, text: reply.text, ...attributes };
    case 'boolean':
      return { kind: 'boolean', value: reply.value, ...attributes };
    case 'null':
      return { kind: 'null', ...attributes };
    case 'array':
    case 'set':
    case 'push':
      return {
        kind: reply.kind,
        items: reply.items.slice(0, bounds.maxItems).map((item) => replyJsonOf(item, bounds)),
        ...cutOf(reply.items.length, reply.cut?.total ?? reply.items.length, bounds),
        ...attributes
      };
    case 'map':
      return {
        kind: 'map',
        entries: pairs(reply.entries),
        ...cutOf(reply.entries.length, reply.cut?.total ?? reply.entries.length, bounds),
        ...attributes
      };
  }
}

/** Whether a reply in JSON holds less than the server sent: a cut byte string or container. */
export function isReplyCut(reply: RedisReplyJson): boolean {
  if ('cut' in reply && reply.cut) return true;
  if ('bytes' in reply) return redisBytesCut(reply.bytes);
  if ('items' in reply) return reply.items.some(isReplyCut);
  if ('entries' in reply) {
    return reply.entries.some(([key, value]) => isReplyCut(key) || isReplyCut(value));
  }
  return false;
}

/**
 * What the console stores of one reply. A top-level error reply is the run's error, with no reply; any other reply is stored as JSON,
 * with a table when it is flat.
 */
export type ConsoleReplyParts =
  | { kind: 'error'; prefix: string; message: string }
  | {
      kind: 'reply';
      reply: RedisReplyJson;
      table?: TabularPayload;
      completeness: { complete: boolean; reason: RedisCompletenessReason };
    };

/** The stored JSON keeps what the keep mode kept: the same items and cell. */
const CONSOLE_BOUNDS: ReplyJsonBounds = {
  maxItems: RD_CONSOLE_REPLY.items,
  maxValueBytes: RD_CONSOLE_REPLY.cellBytes
};

/**
 * The stored parts of a console reply, which the keep mode read with `RD_CONSOLE_REPLY`.
 * `commands` are the commands the run sent, a MULTI block whole. `scrub` clears an error's text:
 * the run gives the connection's password, the command's secrets and Redis's echo of the
 * arguments.
 *
 * - A top-level error is the run's error, its text scrubbed.
 * - A `CONFIG GET` reply hides the value of each secret configuration, and `ACL LIST` and
 *   `ACL GETUSER` hide the password hashes, in a block too: the EXEC reply holds one item a
 *   command.
 * - Each error node inside the reply is scrubbed: an EXEC item can be an error.
 * - A container deeper than the keep mode's depth keeps no items: a backstop for a tree the keep
 *   mode did not read.
 * - The completeness is the first bound the reader met, else the first cut the backstops made.
 * - A flat reply gets a table of at most `payloadBytes` of JSON of its own; the stored reply has
 *   the same bound by the reader's budget.
 */
export function consoleResultParts(
  reply: RedisReply,
  commands: readonly (readonly Uint8Array[])[],
  scrub: (text: string) => string
): ConsoleReplyParts {
  if (reply.kind === 'error') {
    const error = serverErrorOf(scrubbed(reply, scrub), []);
    return { kind: 'error', prefix: error.prefix, message: error.message };
  }
  const state: TreeState = { first: undefined };
  const tree = consoleTree(hiddenSecrets(reply, commands), scrub, 1, state);
  const json = replyJsonOf(tree, CONSOLE_BOUNDS);
  const reason = reply.cutBy ?? state.first ?? 'complete';
  const table = consoleTable(tree, RD_CONSOLE_REPLY.payloadBytes);
  return {
    kind: 'reply',
    reply: json,
    ...(table ? { table } : {}),
    completeness: { complete: reason === 'complete', reason }
  };
}

/** An error node with its text scrubbed; the node itself when the scrub changed nothing. */
function scrubbed(
  node: Extract<RedisReply, { kind: 'error' }>,
  scrub: (text: string) => string
): Extract<RedisReply, { kind: 'error' }> {
  const text = Buffer.from(node.bytes).toString('utf8');
  const clean = scrub(text);
  if (clean === text) return node;
  const bytes = new TextEncoder().encode(clean);
  // A cut error keeps its size while the scrubbed start is shorter than the whole; a size under
  // the bytes would make the stored node invalid.
  const { size: whole, ...rest } = node;
  return {
    ...rest,
    bytes,
    ...(whole !== undefined && bytes.length < whole ? { size: whole } : {})
  };
}

const HASH = /#[0-9a-f]{64}/g;
const encoder = new TextEncoder();
const HIDDEN_HASH: RedisReply = { kind: 'bulk', bytes: encoder.encode('<hidden>') };

/** A byte string with each password hash of an ACL rule hidden. */
function withoutHashes(node: RedisReply): RedisReply {
  if (node.kind !== 'bulk' && node.kind !== 'simple' && node.kind !== 'verbatim') return node;
  const text = Buffer.from(node.bytes).toString('latin1');
  if (!HASH.test(text)) return node;
  HASH.lastIndex = 0;
  return { ...node, bytes: Buffer.from(text.replace(HASH, '#<hidden>'), 'latin1') };
}

/** `ACL LIST`: each rule line with its password hashes hidden. */
function hideAclList(reply: RedisReply): RedisReply {
  return 'items' in reply ? { ...reply, items: reply.items.map(withoutHashes) } : reply;
}

/** `ACL GETUSER`: the `passwords` field's hashes hidden, in a RESP3 map or a RESP2 flat array. */
function hideAclUser(reply: RedisReply): RedisReply {
  const isPasswords = (key: RedisReply | undefined) =>
    key !== undefined &&
    'bytes' in key &&
    Buffer.from(key.bytes).toString('latin1') === 'passwords';
  const hidden = (value: RedisReply): RedisReply =>
    'items' in value ? { ...value, items: value.items.map(() => HIDDEN_HASH) } : HIDDEN_HASH;
  if (reply.kind === 'map') {
    return {
      ...reply,
      entries: reply.entries.map(([key, value]) => [key, isPasswords(key) ? hidden(value) : value])
    };
  }
  if (reply.kind === 'array') {
    return {
      ...reply,
      items: reply.items.map((item, at) =>
        at % 2 === 1 && isPasswords(reply.items[at - 1]) ? hidden(item) : item
      )
    };
  }
  return reply;
}

/** The hiding a command's reply takes: a secret configuration's value, or a password hash. */
function hiderOf(
  args: readonly Uint8Array[] | undefined
): ((reply: RedisReply) => RedisReply) | null {
  const [name, sub] = [args?.[0], args?.[1]].map((arg) =>
    arg === undefined ? null : redisCommandName(arg)
  );
  if (name === 'CONFIG' && sub === 'GET') return hideConfigSecrets;
  if (name === 'ACL' && sub === 'LIST') return hideAclList;
  if (name === 'ACL' && sub === 'GETUSER') return hideAclUser;
  return null;
}

/** The reply with each secret hidden, an EXEC item's too. */
function hiddenSecrets(reply: RedisReply, commands: readonly (readonly Uint8Array[])[]) {
  const first = commands[0]?.[0];
  if (first === undefined || redisCommandName(first) !== 'MULTI') {
    return hiderOf(commands[0])?.(reply) ?? reply;
  }
  const inner = commands.slice(1, -1);
  if (reply.kind !== 'array') return reply;
  return {
    ...reply,
    items: reply.items.map((item, at) => hiderOf(inner[at])?.(item) ?? item)
  };
}

/** The first cut the backstops of `consoleTree` made. */
interface TreeState {
  first: RedisCompletenessReason | undefined;
}

/**
 * The tree to store: each error node scrubbed, and each container past the keep mode's depth with
 * no items. It notes the first cut that `replyJsonOf` will make in a tree the keep mode did not
 * read. Its recursion ends at the depth.
 */
function consoleTree(
  node: RedisReply,
  scrub: (text: string) => string,
  depth: number,
  state: TreeState
): RedisReply {
  const inner = (child: RedisReply) => consoleTree(child, scrub, depth + 1, state);
  const attributes = node.attributes
    ? {
        attributes: node.attributes.map(
          ([key, value]) => [inner(key), inner(value)] as [RedisReply, RedisReply]
        )
      }
    : {};
  switch (node.kind) {
    case 'error': {
      const clean = scrubbed(node, scrub);
      if (clean.bytes.length > CONSOLE_BOUNDS.maxValueBytes) state.first ??= 'value-limit';
      return { ...clean, ...attributes };
    }
    case 'simple':
    case 'bulk':
    case 'verbatim':
      if (node.bytes.length > CONSOLE_BOUNDS.maxValueBytes) state.first ??= 'value-limit';
      return { ...node, ...attributes };
    case 'array':
    case 'set':
    case 'push':
    case 'map': {
      const count = node.kind === 'map' ? node.entries.length : node.items.length;
      if (count > 0 && depth > RD_CONSOLE_REPLY.depth) {
        state.first ??= 'depth-limit';
        const cut = { kept: 0, total: node.cut?.total ?? count };
        return node.kind === 'map'
          ? { kind: 'map', entries: [], cut, ...attributes }
          : { kind: node.kind, items: [], cut, ...attributes };
      }
      if (count > CONSOLE_BOUNDS.maxItems) state.first ??= 'item-limit';
      return node.kind === 'map'
        ? {
            ...node,
            entries: node.entries.map(([key, value]) => [inner(key), inner(value)]),
            ...attributes
          }
        : { ...node, items: node.items.map(inner), ...attributes };
    }
    default:
      return { ...node, ...attributes };
  }
}

const SCALARS: ReadonlySet<RedisReply['kind']> = new Set([
  'simple',
  'error',
  'bulk',
  'verbatim',
  'integer',
  'double',
  'bignum',
  'boolean',
  'null'
]);

const CATEGORIES: Partial<Record<RedisReply['kind'], SqlCategory>> = {
  integer: 'integer',
  double: 'float',
  bignum: 'decimal',
  boolean: 'boolean'
};

/** A column's category and type name: the kind its values share, else `other` and `mixed`. */
function columnKind(nodes: readonly RedisReply[]): [SqlCategory, string] {
  const kinds = new Set(nodes.map((node) => node.kind).filter((kind) => kind !== 'null'));
  if (kinds.size > 1) return ['other', 'mixed'];
  const [kind = 'null'] = kinds;
  return [CATEGORIES[kind] ?? 'text', kind];
}

/**
 * The cell of a value the reader cut: its start as text when that is UTF-8, with the end of a
 * character it cut dropped, else as hex. Either way the cell says the value's whole size.
 */
function cutCell(bytes: Uint8Array, size: number): SqlCell {
  for (let drop = 0; drop < 4 && drop < bytes.length; drop++) {
    const cell = bytesCell(bytes.subarray(0, bytes.length - drop), RD_CONSOLE_REPLY.cellBytes);
    if (typeof cell === 'string') return { kind: 'truncated', prefix: cell, originalBytes: size };
  }
  const cell = bytesCell(bytes, RD_CONSOLE_REPLY.cellBytes);
  return cell !== null && typeof cell === 'object' ? { ...cell, originalBytes: size } : cell;
}

/** One scalar as a cell: a byte string as `bytesCell` writes it, a number as its exact text. */
function scalarCell(node: RedisReply): SqlCell {
  switch (node.kind) {
    case 'simple':
    case 'error':
    case 'bulk':
    case 'verbatim':
      return node.size === undefined
        ? bytesCell(node.bytes, RD_CONSOLE_REPLY.cellBytes)
        : cutCell(node.bytes, node.size);
    case 'integer':
    case 'double':
    case 'bignum':
      return node.text;
    case 'boolean':
      return node.value ? 'true' : 'false';
    default:
      return null;
  }
}

/**
 * The table of a flat reply: an array or a set of scalars by position from 1, as redis-cli
 * numbers them, or a map of scalars by key. A RESP2 flat array of field and value pairs
 * is a list here: the reply does not say it is a map. Rows past `budget` bytes of JSON are not
 * built, and the reply still holds them. Undefined for any other reply.
 */
function consoleTable(tree: RedisReply, budget: number): TabularPayload | undefined {
  let entries: [SqlCell, RedisReply][];
  let entry: [SqlCategory, string];
  if (
    (tree.kind === 'array' || tree.kind === 'set') &&
    tree.items.every((n) => SCALARS.has(n.kind))
  ) {
    entries = tree.items.map((item, at) => [String(at + 1), item]);
    entry = ['integer', 'position'];
  } else if (
    tree.kind === 'map' &&
    tree.entries.every(([key, value]) => SCALARS.has(key.kind) && SCALARS.has(value.kind))
  ) {
    entries = tree.entries.map(([key, value]) => [scalarCell(key), value]);
    entry = columnKind(tree.entries.map(([key]) => key));
  } else {
    return undefined;
  }
  const total = tree.cut?.total ?? entries.length;
  const kept = entries.slice(0, RD_CONSOLE_REPLY.items);
  const rows: SqlCell[][] = [];
  let used = 0;
  for (const [key, value] of kept) {
    const row = [key, scalarCell(value)];
    used += Buffer.byteLength(JSON.stringify(row)) + 1;
    if (used > budget) break;
    rows.push(row);
  }
  const built = rows.length === kept.length;
  const cutCells = rows.some((row) => row.some((cell) => isCutCell(cell)));
  const reason: SqlCompletenessReason = !built
    ? 'byte-limit'
    : kept.length < total
      ? kept.length >= RD_CONSOLE_REPLY.items
        ? 'row-limit'
        : 'byte-limit'
      : cutCells
        ? 'value-limit'
        : 'complete';
  return {
    kind: 'tabular',
    columns: columnsOf([
      ['entry', ...entry],
      ['value', ...columnKind(kept.map(([, value]) => value))]
    ]),
    rows,
    completeness: {
      rowsComplete: built && kept.length === total,
      valuesComplete: !cutCells,
      reason,
      continuation: null,
      rerunRequired: false
    }
  };
}
