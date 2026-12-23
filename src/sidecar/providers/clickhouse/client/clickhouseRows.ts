/**
 * The byte reader of a `JSONCompactEachRowWithNamesAndTypes` body. Non-UTF-8 strings go out as
 * `bytes` and numbers keep their text, since a read-only user cannot ask for quoted 64-bit values.
 * A mid-body failure ends with an `__exception__` block, which counts only when its footer length
 * matches, so a message containing the marker cannot end it.
 */
import {
  type ClickhouseServerError,
  ClickhouseStreamError,
  parseServerError,
  STREAM_BROKEN_TEXT
} from './clickhouseErrors';

/** One value of a row, as the server wrote it. */
export type ClickhouseToken =
  | { readonly t: 'null' }
  | { readonly t: 'bool'; readonly value: boolean }
  | { readonly t: 'number'; readonly text: string }
  | { readonly t: 'text'; readonly text: string }
  | { readonly t: 'bytes'; readonly bytes: Uint8Array }
  /** An array or object: its JSON text. `lossy` when a byte in it was not UTF-8. */
  | { readonly t: 'json'; readonly text: string; readonly lossy: boolean };

/** The first byte of a row of `JSONCompactEachRow`. */
const OPEN_BRACKET = 0x5b;

/** What the reader yields: the head first, then the rows. */
export type ClickhouseRowsItem =
  | { readonly kind: 'head'; readonly names: string[]; readonly types: string[] }
  | { readonly kind: 'row'; readonly tokens: ClickhouseToken[] };

/** A body the reader cannot read: the server sent what this format does not hold. */
export class ClickhouseRowsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ClickhouseRowsError';
  }
}

/** Over the line limit: the read stops as byte-limited, not as an error. */
export class ClickhouseRowTooLongError extends ClickhouseRowsError {
  readonly maxLineBytes: number;

  constructor(maxLineBytes: number) {
    super(`The server sent a row over ${maxLineBytes} bytes.`);
    this.name = 'ClickhouseRowTooLongError';
    this.maxLineBytes = maxLineBytes;
  }
}

/** The longest line the reader takes by default. A read bounds a row by its result budget. */
const MAX_LINE_BYTES = 64 * 1024 * 1024;

/** The app shows at most 4000 characters, so a longer block is read as its head. */
export const MAX_EXCEPTION_BLOCK_BYTES = 1024 * 1024;

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const COMMA = 0x2c;
const OPEN_ARRAY = 0x5b;
const CLOSE_ARRAY = 0x5d;
const OPEN_OBJECT = 0x7b;
const CLOSE_OBJECT = 0x7d;
const NEWLINE = 0x0a;
const RETURN = 0x0d;

// `ignoreBOM`: a String value may start with U+FEFF, and it is part of the value.
const fatal = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const lenient = new TextDecoder('utf-8', { ignoreBOM: true });

/** A JSON number, as RFC 8259 writes it. */
const JSON_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

function isSpace(byte: number | undefined): boolean {
  return byte === 0x20 || byte === 0x09 || byte === NEWLINE || byte === RETURN;
}

function utf8Of(codePoint: number, out: number[]): void {
  if (codePoint < 0x80) out.push(codePoint);
  else if (codePoint < 0x800) out.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f));
  else if (codePoint < 0x10000) {
    out.push(0xe0 | (codePoint >> 12), 0x80 | ((codePoint >> 6) & 0x3f), 0x80 | (codePoint & 0x3f));
  } else {
    out.push(
      0xf0 | (codePoint >> 18),
      0x80 | ((codePoint >> 12) & 0x3f),
      0x80 | ((codePoint >> 6) & 0x3f),
      0x80 | (codePoint & 0x3f)
    );
  }
}

const SIMPLE_ESCAPES: Record<number, number> = {
  34: 0x22, // "
  92: 0x5c, // \
  47: 0x2f, // /
  98: 0x08, // b
  102: 0x0c, // f
  110: 0x0a, // n
  114: 0x0d, // r
  116: 0x09 // t
};

class Cursor {
  at: number;
  readonly bytes: Uint8Array;
  readonly end: number;

  constructor(bytes: Uint8Array, start: number, end: number) {
    this.bytes = bytes;
    this.at = start;
    this.end = end;
  }

  skipSpace(): void {
    while (this.at < this.end && isSpace(this.bytes[this.at])) this.at += 1;
  }

  fail(what: string): never {
    throw new ClickhouseRowsError(`The server sent a row this reader cannot read: ${what}.`);
  }

  hex4(): number {
    if (this.at + 4 > this.end) this.fail('a cut \\u escape');
    const text = String.fromCharCode(...this.bytes.subarray(this.at, this.at + 4));
    if (!/^[0-9a-fA-F]{4}$/.test(text)) this.fail('a bad \\u escape');
    this.at += 4;
    return Number.parseInt(text, 16);
  }

  /** A `\u` escape's code point; a surrogate must come as a whole pair. */
  escapedCodePoint(): number {
    const first = this.hex4();
    if (first >= 0xdc00 && first <= 0xdfff) this.fail('a lone low surrogate');
    if (first < 0xd800 || first > 0xdbff) return first;
    if (this.bytes[this.at] !== BACKSLASH || this.bytes[this.at + 1] !== 0x75) {
      this.fail('a lone high surrogate');
    }
    this.at += 2;
    const low = this.hex4();
    if (low < 0xdc00 || low > 0xdfff) this.fail('a high surrogate with no low surrogate');
    return 0x10000 + ((first - 0xd800) << 10) + (low - 0xdc00);
  }

  /** A string token's bytes, its escapes undone. The cursor is on the opening quote. */
  stringBytes(): Uint8Array {
    this.at += 1;
    const out: number[] = [];
    for (;;) {
      if (this.at >= this.end) this.fail('a string with no end');
      const byte = this.bytes[this.at] as number;
      if (byte === QUOTE) {
        this.at += 1;
        return Uint8Array.from(out);
      }
      if (byte !== BACKSLASH) {
        out.push(byte);
        this.at += 1;
        continue;
      }
      const escaped = this.bytes[this.at + 1];
      this.at += 2;
      if (escaped === undefined) this.fail('a cut escape');
      const simple = SIMPLE_ESCAPES[escaped];
      if (simple !== undefined) {
        out.push(simple);
        continue;
      }
      if (escaped !== 0x75) this.fail('a bad escape');
      utf8Of(this.escapedCodePoint(), out);
    }
  }

  /** The end of a nested array or object, its brackets matched. The cursor is on its opener. */
  nestedEnd(): number {
    const closers: number[] = [];
    let at = this.at;
    while (at < this.end) {
      const byte = this.bytes[at] as number;
      if (byte === QUOTE) {
        at += 1;
        while (at < this.end && this.bytes[at] !== QUOTE) {
          at += this.bytes[at] === BACKSLASH ? 2 : 1;
        }
        if (at >= this.end) this.fail('a string with no end');
        at += 1;
        continue;
      }
      if (byte === OPEN_ARRAY) closers.push(CLOSE_ARRAY);
      else if (byte === OPEN_OBJECT) closers.push(CLOSE_OBJECT);
      else if (byte === CLOSE_ARRAY || byte === CLOSE_OBJECT) {
        if (closers.pop() !== byte) this.fail('brackets that do not match');
        if (closers.length === 0) return at + 1;
      }
      at += 1;
    }
    return this.fail('an array or object with no end');
  }

  literal(word: string): boolean {
    for (let i = 0; i < word.length; i += 1) {
      if (this.bytes[this.at + i] !== word.charCodeAt(i)) return false;
    }
    this.at += word.length;
    return true;
  }

  token(): ClickhouseToken {
    const byte = this.bytes[this.at];
    if (byte === QUOTE) {
      const bytes = this.stringBytes();
      try {
        return { t: 'text', text: fatal.decode(bytes) };
      } catch {
        return { t: 'bytes', bytes };
      }
    }
    if (byte === OPEN_ARRAY || byte === OPEN_OBJECT) {
      const end = this.nestedEnd();
      const slice = this.bytes.subarray(this.at, end);
      this.at = end;
      try {
        return { t: 'json', text: fatal.decode(slice), lossy: false };
      } catch {
        return { t: 'json', text: lenient.decode(slice), lossy: true };
      }
    }
    if (this.literal('null')) return { t: 'null' };
    if (this.literal('true')) return { t: 'bool', value: true };
    if (this.literal('false')) return { t: 'bool', value: false };
    const start = this.at;
    while (this.at < this.end) {
      const b = this.bytes[this.at] as number;
      const numeric =
        (b >= 0x30 && b <= 0x39) ||
        b === 0x2d ||
        b === 0x2b ||
        b === 0x2e ||
        b === 0x65 ||
        b === 0x45;
      if (!numeric) break;
      this.at += 1;
    }
    const text = String.fromCharCode(...this.bytes.subarray(start, this.at));
    if (!JSON_NUMBER.test(text)) this.fail(this.at === start ? 'an unknown value' : 'a bad number');
    return { t: 'number', text };
  }
}

/** Parses one line, `[v1, v2, ...]`, into its tokens. */
export function parseLine(bytes: Uint8Array, start = 0, end = bytes.byteLength): ClickhouseToken[] {
  const cursor = new Cursor(bytes, start, end);
  cursor.skipSpace();
  if (bytes[cursor.at] !== OPEN_ARRAY) cursor.fail('a line that is not an array');
  cursor.at += 1;
  const tokens: ClickhouseToken[] = [];
  cursor.skipSpace();
  if (bytes[cursor.at] === CLOSE_ARRAY) {
    cursor.at += 1;
  } else {
    for (;;) {
      cursor.skipSpace();
      tokens.push(cursor.token());
      cursor.skipSpace();
      const next = bytes[cursor.at];
      cursor.at += 1;
      if (next === COMMA) continue;
      if (next === CLOSE_ARRAY) break;
      cursor.fail('a row with no end');
    }
  }
  cursor.skipSpace();
  if (cursor.at < end) cursor.fail('text after a row');
  return tokens;
}

function textsOf(tokens: ClickhouseToken[], what: string): string[] {
  return tokens.map((token) => {
    if (token.t !== 'text') {
      throw new ClickhouseRowsError(`The server sent ${what} that are not text.`);
    }
    return token.text;
  });
}

const MARK = new TextEncoder().encode('__exception__');

function startsWith(bytes: Uint8Array, start: number, prefix: Uint8Array): boolean {
  if (start + prefix.byteLength > bytes.byteLength) return false;
  for (let i = 0; i < prefix.byteLength; i += 1) {
    if (bytes[start + i] !== prefix[i]) return false;
  }
  return true;
}

/** Skips `\r\n` or `\n` at `at`; -1 when neither is there. */
function lineEndAt(bytes: Uint8Array, at: number): number {
  if (bytes[at] === RETURN && bytes[at + 1] === NEWLINE) return at + 2;
  if (bytes[at] === NEWLINE) return at + 1;
  return -1;
}

/** Null while the block is incomplete; `block` starts at its first `__exception__`. */
export function exceptionBlockError(
  block: Uint8Array,
  tag: string | null
): ClickhouseServerError | null {
  let at = lineEndAt(block, MARK.byteLength);
  if (!startsWith(block, 0, MARK) || at === -1) return null;
  if (tag !== null) {
    const tagBytes = new TextEncoder().encode(tag);
    if (!startsWith(block, at, tagBytes)) return null;
    at = lineEndAt(block, at + tagBytes.byteLength);
    if (at === -1) return null;
  }
  const messageStart = at;
  // The footer: `<length> <tag>`, then `__exception__`; the length counts message and newline.
  for (
    let nl = block.indexOf(NEWLINE, messageStart);
    nl !== -1;
    nl = block.indexOf(NEWLINE, nl + 1)
  ) {
    let digitsEnd = nl + 1;
    while (
      block[digitsEnd] !== undefined &&
      (block[digitsEnd] as number) >= 0x30 &&
      (block[digitsEnd] as number) <= 0x39
    ) {
      digitsEnd += 1;
    }
    if (digitsEnd === nl + 1 || block[digitsEnd] !== 0x20) continue;
    const length = Number(String.fromCharCode(...block.subarray(nl + 1, digitsEnd)));
    if (length !== nl + 1 - messageStart) continue;
    let after = digitsEnd + 1;
    if (tag !== null) {
      const tagBytes = new TextEncoder().encode(tag);
      if (!startsWith(block, after, tagBytes)) continue;
      after += tagBytes.byteLength;
    } else {
      while (block[after] !== undefined && block[after] !== RETURN && block[after] !== NEWLINE)
        after += 1;
    }
    const footer = lineEndAt(block, after);
    if (footer === -1 || !startsWith(block, footer, MARK)) continue;
    return parseServerError(lenient.decode(block.subarray(messageStart, nl)));
  }
  return null;
}

/** The error of a block the body ended inside: what it holds, read as the server's text. */
function cutBlockError(block: Uint8Array, tag: string | null): ClickhouseServerError {
  let text = lenient.decode(block).replace(/^__exception__\r?\n/, '');
  if (tag !== null && text.startsWith(tag)) text = text.slice(tag.length).replace(/^\r?\n/, '');
  return parseServerError(text.replace(/\r?\n?__exception__\r?\n?$/, ''));
}

function concat(parts: Uint8Array[], size: number): Uint8Array {
  if (parts.length === 1) return parts[0] as Uint8Array;
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.byteLength;
  }
  return out;
}

/** Stands in for a dropped over-long row that a window skip passes; never server data. */
const DROPPED_LINE = new Uint8Array(0);

/** The line state of one body: whole lines out, the exception block kept apart. */
class LineSplitter {
  private pending: Uint8Array[] = [];
  private pendingBytes = 0;
  /** A line over the limit is being dropped until its newline. */
  private dropping = false;
  private readonly maxLineBytes: number;
  /** Whether the reader drops a line that starts with this byte, unread. */
  private readonly drops: (first: number | undefined) => boolean;

  constructor(maxLineBytes: number, drops: (first: number | undefined) => boolean = () => false) {
    this.maxLineBytes = maxLineBytes;
    this.drops = drops;
  }

  /** A line over the limit: dropped when the reader drops it anyway, else the read stops. */
  private overLimit(first: number | undefined): void {
    if (!this.drops(first)) throw new ClickhouseRowTooLongError(this.maxLineBytes);
    this.pending = [];
    this.pendingBytes = 0;
  }

  /** Complete lines without line ends, with each offset after the newline. */
  *lines(chunk: Uint8Array): Generator<[Uint8Array, number]> {
    let start = 0;
    let nl = chunk.indexOf(NEWLINE);
    while (nl !== -1) {
      if (this.dropping) {
        this.dropping = false;
        yield [DROPPED_LINE, nl + 1];
        start = nl + 1;
        nl = chunk.indexOf(NEWLINE, start);
        continue;
      }
      this.pending.push(chunk.subarray(start, nl));
      let line = concat(this.pending, this.pendingBytes + nl - start);
      this.pending = [];
      this.pendingBytes = 0;
      if (line.byteLength > 0 && line[line.byteLength - 1] === RETURN) {
        line = line.subarray(0, line.byteLength - 1);
      }
      if (line.byteLength > this.maxLineBytes) {
        this.overLimit(line[0]);
        line = DROPPED_LINE;
      }
      yield [line, nl + 1];
      start = nl + 1;
      nl = chunk.indexOf(NEWLINE, start);
    }
    // The rest of a dropped line is not kept.
    if (start < chunk.byteLength && !this.dropping) {
      this.pending.push(chunk.subarray(start));
      this.pendingBytes += chunk.byteLength - start;
      // A trailing CR may start a split CRLF, so a row passes wherever it splits.
      const crLast = chunk[chunk.byteLength - 1] === RETURN;
      if (this.pendingBytes > this.maxLineBytes + (crLast ? 1 : 0)) {
        this.overLimit(this.pending.find((part) => part.byteLength > 0)?.[0]);
        this.dropping = true;
      }
    }
  }

  /** The bytes after the last newline. */
  rest(): Uint8Array {
    const rest = concat(this.pending, this.pendingBytes);
    this.pending = [];
    this.pendingBytes = 0;
    return rest;
  }
}

/** The head, then one item a row; throws the server's error; `return()` cancels the body. */
export async function* readRows(
  body: ReadableStream<Uint8Array>,
  exceptionTag: string | null,
  options: {
    maxLineBytes?: number;
    /**
     * Rows to skip, since a `readonly = 1` user cannot set `offset`; only `[` lines are skipped.
     */
    skip?: number;
  } = {}
): AsyncGenerator<ClickhouseRowsItem> {
  const reader = body.getReader();
  let toSkip = options.skip ?? 0;
  let names: string[] | null = null;
  let headDone = false;
  // A row the window skips is dropped unread, so one over the line limit does not stop the read.
  const splitter = new LineSplitter(
    options.maxLineBytes ?? MAX_LINE_BYTES,
    (first) => headDone && toSkip > 0 && first === OPEN_BRACKET
  );
  let finished = false;
  // The exception block once a line starts it, and an unparsed line it may follow.
  let block: Uint8Array[] | null = null;
  let blockBytes = 0;
  let suspect: { line: Uint8Array; error: unknown } | null = null;

  const take = function* (tokens: ClickhouseToken[]): Generator<ClickhouseRowsItem> {
    if (names === null) {
      names = textsOf(tokens, 'column names');
      return;
    }
    if (!headDone) {
      headDone = true;
      yield { kind: 'head', names, types: textsOf(tokens, 'column types') };
      return;
    }
    yield { kind: 'row', tokens };
  };
  const startBlock = (bytes: Uint8Array) => {
    block = [bytes];
    blockBytes = bytes.byteLength;
    suspect = null;
  };
  const line = function* (bytes: Uint8Array): Generator<ClickhouseRowsItem> {
    if (startsWith(bytes, 0, MARK)) {
      // The block's first line; the newline the splitter took is put back.
      startBlock(concat([bytes, Uint8Array.of(RETURN, NEWLINE)], bytes.byteLength + 2));
      return;
    }
    if (suspect) throw suspect.error;
    if (bytes === DROPPED_LINE) {
      toSkip--;
      return;
    }
    if (bytes.byteLength === 0 || bytes.every((b) => isSpace(b))) return;
    if (headDone && toSkip > 0 && bytes[0] === OPEN_BRACKET) {
      toSkip--;
      return;
    }
    try {
      yield* take(parseLine(bytes));
    } catch (error) {
      suspect = { line: bytes, error };
    }
  };

  try {
    for (;;) {
      let next: Awaited<ReturnType<typeof reader.read>>;
      try {
        next = await reader.read();
      } catch {
        // A reset may drop the rest of the body: a received block is the error.
        if (block) throw cutBlockError(concat(block, blockBytes), exceptionTag);
        throw new ClickhouseStreamError(STREAM_BROKEN_TEXT);
      }
      const { done, value } = next;
      if (value && value.byteLength > 0) {
        if (block) {
          (block as Uint8Array[]).push(value);
          blockBytes += value.byteLength;
        } else {
          for (const [whole, after] of splitter.lines(value)) {
            yield* line(whole);
            if (block) {
              // The rest of this chunk belongs to the block, and no line of it is a row.
              const rest = value.subarray(after);
              (block as Uint8Array[]).push(rest);
              blockBytes += rest.byteLength;
              break;
            }
          }
        }
      }
      if (block) {
        const joined = concat(block, blockBytes);
        block = [joined];
        const error = exceptionBlockError(joined, exceptionTag);
        if (error) throw error;
        if (done) throw cutBlockError(joined, exceptionTag);
        // A block that never ends is read as its head, and the rest of the body is cancelled.
        if (blockBytes > MAX_EXCEPTION_BLOCK_BYTES) {
          throw cutBlockError(joined.subarray(0, MAX_EXCEPTION_BLOCK_BYTES), exceptionTag);
        }
      }
      if (done) break;
    }
    const rest = splitter.rest();
    if (rest.byteLength > 0) {
      if (startsWith(rest, 0, MARK)) throw cutBlockError(rest, exceptionTag);
      yield* line(rest);
    }
    if (suspect) {
      const text = lenient.decode((suspect as { line: Uint8Array }).line);
      // An older server writes its error text where a row should be.
      if (/^\s*Code:\s*\d+\./.test(text)) throw parseServerError(text);
      throw (suspect as { error: unknown }).error;
    }
    if (names !== null && !headDone) {
      throw new ClickhouseRowsError('The server sent column names with no column types.');
    }
    if (names === null) yield { kind: 'head', names: [], types: [] };
    finished = true;
  } finally {
    if (!finished) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
