/**
 * The RESP2 and RESP3 reply codec: bytes to a tagged `RedisReply` tree, with every string kept as
 * bytes and every number as text, so nothing loses digits. `RespReader` is incremental and bounded
 * per reply (`RespLimits`); keep mode (`RespKeep`) keeps the start of a large console reply.
 */
import type { RedisCut } from '@shared/providers/redis/redisReply';

/** Why the keep mode cut a reply: the first bound it met. */
export type RespCutReason = 'item-limit' | 'byte-limit' | 'value-limit' | 'depth-limit';

export type RedisReply = (
  | { kind: 'simple'; bytes: Uint8Array; size?: number }
  | { kind: 'error'; bytes: Uint8Array; size?: number }
  | { kind: 'integer'; text: string }
  | { kind: 'bulk'; bytes: Uint8Array; size?: number }
  | { kind: 'null' }
  | { kind: 'double'; text: string }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'bignum'; text: string }
  | { kind: 'verbatim'; format: string; bytes: Uint8Array; size?: number }
  | { kind: 'array'; items: RedisReply[]; cut?: RedisCut }
  | { kind: 'set'; items: RedisReply[]; cut?: RedisCut }
  | { kind: 'push'; items: RedisReply[]; cut?: RedisCut }
  | { kind: 'map'; entries: [RedisReply, RedisReply][]; cut?: RedisCut }
) & {
  /** The attribute the server sent before this reply (RESP3 `|`), as its pairs. */
  attributes?: [RedisReply, RedisReply][];
  /** On a top-level reply the keep mode cut: the first bound the reader met. */
  cutBy?: RespCutReason;
};

/** The bytes of a reply the server sent that is not RESP. The connection cannot go on. */
export class RespProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RespProtocolError';
  }
}

/** One argument of a command: text is sent as its UTF-8 bytes, bytes as they are. */
export type RedisArgument = string | Uint8Array;

const CRLF = Buffer.from('\r\n');

/** A command as RESP: an array of blob strings. */
export function encodeCommand(args: readonly RedisArgument[]): Buffer {
  const parts: Buffer[] = [Buffer.from(`*${args.length}\r\n`)];
  for (const arg of args) {
    const bytes = typeof arg === 'string' ? Buffer.from(arg, 'utf8') : Buffer.from(arg);
    parts.push(Buffer.from(`$${bytes.length}\r\n`), bytes, CRLF);
  }
  return Buffer.concat(parts);
}

/** The largest blob string or container the reader takes: RESP's own limit of 512 MiB. */
const MAX_LENGTH = 512 * 1024 * 1024;

/**
 * Bounds of one reply; past one the reader throws before buffering. In keep mode bytes stop the
 * reader.
 */
export interface RespLimits {
  /** The longest line that is not a blob: a simple string, an error, a number or a length. */
  maxLineBytes: number;
  /** The most bytes of one top-level reply, on the wire. */
  maxReplyBytes: number;
  /** The most values and containers of one top-level reply. */
  maxReplyItems: number;
}

export const DEFAULT_RESP_LIMITS: RespLimits = {
  maxLineBytes: 64 * 1024,
  maxReplyBytes: 64 * 1024 * 1024,
  maxReplyItems: 1_000_000
};

/**
 * What a console reply keeps: a long string keeps its start and size; past the item, node or depth
 * bound the reply closes with `cut` counts and the reader stops.
 */
export interface RespKeep {
  /** The items a container keeps; a map keeps this many pairs. */
  items: number;
  /** The budget of the kept nodes: each costs 48 bytes and the base64 of its bytes or its text. */
  payloadBytes: number;
  /** The bytes a byte string keeps. A simple string or an error line of this length or longer. */
  cellBytes: number;
  /** The deepest container whose items the reader keeps; the top-level container is depth 1. */
  depth: number;
}

/** About the stored JSON cost of one kept node. */
export const NODE_COST = 48;

const base64Length = (bytes: number) => Math.ceil(bytes / 3) * 4;

/** A reply past one of the reader's bounds. The connection cannot go on. */
export class RespLimitError extends RespProtocolError {
  readonly limit: 'line' | 'bytes' | 'items';
  constructor(limit: 'line' | 'bytes' | 'items', message: string) {
    super(message);
    this.name = 'RespLimitError';
    this.limit = limit;
  }
}

/** An open container: what it becomes, and how many replies it still waits for. */
interface Frame {
  kind: 'array' | 'set' | 'push' | 'map' | 'attribute';
  left: number;
  /** The count its header said: items, or pairs for a map and an attribute. */
  total: number;
  items: RedisReply[];
  /** The attribute that came before the container, or before this attribute (merged). */
  attributes?: [RedisReply, RedisReply][];
}

const INTEGER = /^-?[0-9]+$/;
const DOUBLE = /^(?:[-+]?(?:inf|nan)|[-+]?[0-9]+(?:\.[0-9]+)?(?:[eE][-+]?[0-9]+)?)$/;

/** Pairs of a map's or an attribute's flat list. */
function pairsOf(items: RedisReply[]): [RedisReply, RedisReply][] {
  const pairs: [RedisReply, RedisReply][] = [];
  for (let i = 0; i < items.length; i += 2) {
    pairs.push([items[i] as RedisReply, items[i + 1] as RedisReply]);
  }
  return pairs;
}

/** `size` is the full length when only the start is kept. */
function blobNode(type: string, bytes: Uint8Array, size?: number): RedisReply {
  const cut = size === undefined ? {} : { size: type === '=' ? size - 4 : size };
  if (type === '$') return { kind: 'bulk', bytes, ...cut };
  if (type === '!') return { kind: 'error', bytes, ...cut };
  // A verbatim string starts with its three-letter format and a colon.
  if (bytes.length < 4 || bytes[3] !== 58) {
    throw new RespProtocolError('A verbatim string has no format.');
  }
  return {
    kind: 'verbatim',
    format: Buffer.from(bytes.subarray(0, 3)).toString('latin1'),
    bytes: bytes.subarray(4),
    ...cut
  };
}

export class RespReader {
  readonly #limits: RespLimits;
  #buffer: Buffer = Buffer.alloc(0);
  #at = 0;
  /** Bytes the socket read and the reader has not needed yet: merged once, when needed. */
  #chunks: Buffer[] = [];
  #chunkBytes = 0;
  /** The waiting chunks a line's end was looked for in, and not found. */
  #searched = 0;
  #stack: Frame[] = [];
  /** An attribute read, waiting for the reply it belongs to. */
  #attributes: [RedisReply, RedisReply][] | undefined;
  #done: RedisReply[] = [];
  /** What the top-level reply in progress has used of the bounds. */
  #replyBytes = 0;
  #replyItems = 0;
  /** The keep mode of the top-level reply in progress, what it kept, and its first cut. */
  #keep: RespKeep | undefined;
  #kept = 0;
  #cutBy: RespCutReason | undefined;
  /** The bytes of a cut byte string the reader skips before the next element. */
  #skip = 0;
  #abandoned = false;

  constructor(limits: Partial<RespLimits> = {}) {
    this.#limits = { ...DEFAULT_RESP_LIMITS, ...limits };
  }

  push(chunk: Uint8Array): void {
    if (chunk.length === 0) return;
    this.#chunks.push(Buffer.from(chunk));
    this.#chunkBytes += chunk.length;
  }

  /** The next whole reply, or `undefined`; a reply in progress keeps its keep mode. */
  next(keep?: RespKeep): RedisReply | undefined {
    if (this.#replyBytes === 0) this.#keep = keep;
    while (this.#done.length === 0) {
      if (this.#abandoned || !this.#step()) return undefined;
    }
    return this.#done.shift();
  }

  /** Whether the keep mode stopped in a reply: the reader reads nothing more after it. */
  get abandoned(): boolean {
    return this.#abandoned;
  }

  /** The waiting chunks joined to the unread bytes: one copy of what is unread. */
  #merge(): void {
    if (this.#chunks.length === 0) return;
    this.#buffer = Buffer.concat([this.#buffer.subarray(this.#at), ...this.#chunks]);
    this.#at = 0;
    this.#chunks = [];
    this.#chunkBytes = 0;
    this.#searched = 0;
  }

  /** Join only once a line feed waits, so a long line is joined once. */
  #lineFeedWaits(): boolean {
    for (; this.#searched < this.#chunks.length; this.#searched++) {
      if ((this.#chunks[this.#searched] as Buffer).includes(10)) return true;
    }
    return false;
  }

  /** Skips the rest of a cut byte string; false while its bytes have not all come. */
  #skipped(): boolean {
    const here = Math.min(this.#skip, this.#buffer.length - this.#at);
    this.#at += here;
    this.#skip -= here;
    while (this.#skip > 0 && this.#chunks.length > 0) {
      const chunk = this.#chunks[0] as Buffer;
      const used = Math.min(this.#skip, chunk.length);
      if (used === chunk.length) this.#chunks.shift();
      else this.#chunks[0] = chunk.subarray(used);
      this.#chunkBytes -= used;
      this.#skip -= used;
      this.#searched = 0;
    }
    return this.#skip === 0;
  }

  /** Takes the element from the read point to `to`: the bounds count it. */
  #take(to: number, items: number): void {
    this.#replyBytes += to - this.#at;
    this.#replyItems += items;
    this.#check();
    this.#at = to;
  }

  #check(): void {
    if (this.#replyBytes > this.#limits.maxReplyBytes) {
      throw new RespLimitError('bytes', 'The reply is larger than the app reads in one reply.');
    }
    if (this.#replyItems > this.#limits.maxReplyItems) {
      throw new RespLimitError(
        'items',
        'The reply has more values than the app reads in one reply.'
      );
    }
  }

  /** In keep mode, charge the node; false stops the reader. */
  #fits(wire: number, payload: number): boolean {
    const keep = this.#keep;
    if (!keep) return true;
    const cost = NODE_COST + payload;
    if (
      this.#kept + cost > keep.payloadBytes ||
      this.#replyBytes + wire > this.#limits.maxReplyBytes
    ) {
      this.#stop('byte-limit');
      return false;
    }
    this.#kept += cost;
    return true;
  }

  /** A line element up to `after`: its node goes out when the keep mode's budget holds it. */
  #line(after: number, node: RedisReply, payload: number): true {
    if (this.#fits(after - this.#at, payload)) {
      this.#take(after, 1);
      this.#emit(node);
    }
    return true;
  }

  /** Reads one element; false when its bytes are not all here yet. */
  #step(): boolean {
    if (this.#skip > 0 && !this.#skipped()) return false;
    if (this.#at >= this.#buffer.length) {
      if (this.#chunks.length === 0) return false;
      this.#merge();
    }
    const type = String.fromCharCode(this.#buffer[this.#at] as number);
    const keep = this.#keep;
    // A console reply's string line keeps its start; a number or length keeps the line bound.
    const lineBound =
      keep && (type === '+' || type === '-')
        ? Math.max(this.#limits.maxLineBytes, keep.payloadBytes)
        : this.#limits.maxLineBytes;
    let end = this.#buffer.indexOf(CRLF, this.#at + 1);
    if (end === -1 && this.#lineFeedWaits()) {
      this.#merge();
      end = this.#buffer.indexOf(CRLF, this.#at + 1);
    }
    const start = this.#at;
    if (end === -1 || end - start > lineBound) {
      if (this.#buffer.length + this.#chunkBytes - start > lineBound) {
        throw new RespLimitError('line', 'The server sent a line longer than a reply line can be.');
      }
      return false;
    }
    const line = this.#buffer.subarray(start + 1, end);
    const text = () => line.toString('latin1');
    const after = end + 2;
    switch (type) {
      case '+':
      case '-': {
        const kind = type === '+' ? 'simple' : 'error';
        const size = line.length;
        const kept = keep ? Math.min(size, keep.cellBytes) : size;
        const bytes = Uint8Array.from(line.subarray(0, kept));
        if (kept === size) return this.#line(after, { kind, bytes }, base64Length(kept));
        if (this.#fits(after - start, base64Length(kept))) {
          this.#cutBy ??= 'value-limit';
          this.#take(after, 1);
          this.#emit({ kind, bytes, size });
        }
        return true;
      }
      case ':': {
        const value = text();
        if (!INTEGER.test(value)) throw new RespProtocolError('An integer reply is not a number.');
        return this.#line(after, { kind: 'integer', text: value }, value.length);
      }
      case ',': {
        const value = text();
        if (!DOUBLE.test(value)) throw new RespProtocolError('A double reply is not a number.');
        return this.#line(after, { kind: 'double', text: value }, value.length);
      }
      case '(': {
        const value = text();
        if (!INTEGER.test(value)) {
          throw new RespProtocolError('A big number reply is not a number.');
        }
        return this.#line(after, { kind: 'bignum', text: value }, value.length);
      }
      case '#': {
        const value = text();
        if (value !== 't' && value !== 'f') {
          throw new RespProtocolError('A boolean reply is not t or f.');
        }
        return this.#line(after, { kind: 'boolean', value: value === 't' }, 1);
      }
      case '_':
        return this.#line(after, { kind: 'null' }, 0);
      case '$':
      case '!':
      case '=': {
        const length = this.#length(text());
        if (length === -1) return this.#line(after, { kind: 'null' }, 0);
        // A console reply keeps the start of a long value and skips the rest.
        if (keep && length > keep.cellBytes) {
          return this.#cutBlob(type, after, length, keep.cellBytes);
        }
        const needed = after + length + 2;
        // The bound is checked before the bytes are kept, so a huge blob is never buffered.
        if (!keep && this.#replyBytes + (needed - start) > this.#limits.maxReplyBytes) {
          this.#replyBytes += needed - start;
          this.#check();
        }
        if (this.#buffer.length < needed) {
          if (this.#buffer.length + this.#chunkBytes < needed) return false;
          // All of the blob is here: join it once and read the element again.
          this.#merge();
          return true;
        }
        const bytes = Uint8Array.from(this.#buffer.subarray(after, after + length));
        if (this.#buffer[after + length] !== 13 || this.#buffer[after + length + 1] !== 10) {
          throw new RespProtocolError('A blob string does not end its line.');
        }
        const node = blobNode(type, bytes);
        if (this.#fits(needed - start, base64Length(length))) {
          this.#take(needed, 1);
          this.#emit(node);
        }
        return true;
      }
      case '*':
      case '~':
      case '>':
      case '%':
      case '|': {
        const count = this.#length(text());
        if (count === -1) return this.#line(after, { kind: 'null' }, 0);
        const kind =
          type === '*'
            ? 'array'
            : type === '~'
              ? 'set'
              : type === '>'
                ? 'push'
                : type === '%'
                  ? 'map'
                  : 'attribute';
        const left = kind === 'map' || kind === 'attribute' ? count * 2 : count;
        // The count is checked before the items; keep mode cuts instead.
        if (!keep && this.#replyItems + 1 + left > this.#limits.maxReplyItems) {
          this.#replyItems += 1 + left;
          this.#check();
        }
        if (!this.#fits(after - start, 0)) return true;
        this.#take(after, 1);
        const frame: Frame = { kind, left, total: count, items: [] };
        // An attribute belongs to the next container; two in a row merge.
        if (this.#attributes) {
          frame.attributes = this.#attributes;
          this.#attributes = undefined;
        }
        if (left === 0) {
          const closed = this.#closed(frame);
          if (closed) this.#emit(closed);
          return true;
        }
        this.#stack.push(frame);
        // A container past the depth keeps none of its items.
        if (keep && this.#stack.length > keep.depth) this.#stop('depth-limit');
        return true;
      }
      default:
        throw new RespProtocolError(`The server sent a reply of an unknown type (${type}).`);
    }
  }

  /** Keep a blob's first `kept` bytes with its size and skip the rest. */
  #cutBlob(type: string, after: number, length: number, kept: number): boolean {
    const start = this.#at;
    const at = after + kept;
    if (this.#buffer.length < at) {
      if (this.#buffer.length + this.#chunkBytes < at) return false;
      this.#merge();
      return true;
    }
    const node = blobNode(type, Uint8Array.from(this.#buffer.subarray(after, at)), length);
    if (!this.#fits(at - start, base64Length(kept))) return true;
    this.#cutBy ??= 'value-limit';
    const rest = length + 2 - kept;
    const over = this.#replyBytes + (at - start) + rest > this.#limits.maxReplyBytes;
    this.#take(at, 1);
    if (over) {
      this.#stop('byte-limit', node);
      return true;
    }
    this.#replyBytes += rest;
    this.#skip = rest;
    this.#emit(node);
    return true;
  }

  /** A length line: a count, or -1 for RESP2's null. */
  #length(value: string): number {
    if (!/^-?[0-9]+$/.test(value)) throw new RespProtocolError('A length is not a number.');
    const length = Number(value);
    if (length < -1 || length > MAX_LENGTH) {
      throw new RespProtocolError('A length is out of range.');
    }
    return length;
  }

  /** The reply a finished container makes, or null for an attribute, which waits. */
  #closed(frame: Frame): RedisReply | null {
    if (frame.kind === 'attribute') {
      this.#attributes = [...(frame.attributes ?? []), ...pairsOf(frame.items)];
      return null;
    }
    const reply: RedisReply =
      frame.kind === 'map'
        ? { kind: 'map', entries: pairsOf(frame.items) }
        : { kind: frame.kind, items: frame.items };
    if (frame.attributes) reply.attributes = frame.attributes;
    return reply;
  }

  /** Place a whole reply; a loop, so deep replies need no deep stack. */
  #emit(first: RedisReply): void {
    let reply = first;
    for (;;) {
      if (this.#attributes && !reply.attributes) {
        reply.attributes = this.#attributes;
        this.#attributes = undefined;
      }
      const frame = this.#stack[this.#stack.length - 1];
      if (!frame) {
        this.#finish(reply);
        return;
      }
      frame.items.push(reply);
      frame.left -= 1;
      if (frame.left > 0) {
        // A console reply keeps the first items of a container; the next one is cut.
        const pairs = frame.kind === 'map' || frame.kind === 'attribute' ? 2 : 1;
        if (this.#keep && frame.items.length >= this.#keep.items * pairs) {
          this.#stop('item-limit');
        }
        return;
      }
      this.#stack.pop();
      const closed = this.#closed(frame);
      if (!closed) return;
      reply = closed;
    }
  }

  /** A top-level reply out, with the keep mode's first cut; the next reply starts afresh. */
  #finish(reply: RedisReply): void {
    if (this.#cutBy) reply.cutBy = this.#cutBy;
    this.#done.push(reply);
    this.#replyBytes = 0;
    this.#replyItems = 0;
    this.#kept = 0;
    this.#cutBy = undefined;
  }

  /** End a console reply at a bound: close open containers with their counts, then stop reading. */
  #stop(reason: RespCutReason, last?: RedisReply): void {
    // A stop loses whole items, which says more than a value's cut before it.
    if (this.#cutBy === undefined || this.#cutBy === 'value-limit') this.#cutBy = reason;
    let child = last;
    for (let i = this.#stack.length - 1; i >= 0; i--) {
      const frame = this.#stack[i] as Frame;
      if (frame.kind === 'attribute') {
        child = undefined;
        continue;
      }
      if (child) frame.items.push(child);
      if (frame.kind === 'map' && frame.items.length % 2 === 1) frame.items.pop();
      const reply = this.#closed(frame) as Extract<RedisReply, { cut?: RedisCut }>;
      const kept = frame.kind === 'map' ? frame.items.length / 2 : frame.items.length;
      if (kept < frame.total) reply.cut = { kept, total: frame.total };
      child = reply;
    }
    this.#stack = [];
    this.#attributes = undefined;
    this.#abandoned = true;
    this.#buffer = Buffer.alloc(0);
    this.#at = 0;
    this.#chunks = [];
    this.#chunkBytes = 0;
    this.#searched = 0;
    this.#skip = 0;
    this.#finish(child ?? { kind: 'null' });
  }
}

/** The text of a reply's bytes, for a message: UTF-8, with each invalid byte as U+FFFD. */
export function replyText(reply: RedisReply): string {
  if ('bytes' in reply) return Buffer.from(reply.bytes).toString('utf8');
  if ('text' in reply) return reply.text;
  if (reply.kind === 'boolean') return reply.value ? 'true' : 'false';
  return '';
}
