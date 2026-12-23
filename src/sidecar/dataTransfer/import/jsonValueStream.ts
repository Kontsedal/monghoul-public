import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';
import { createGunzip } from 'node:zlib';

/**
 * A JSON import as a stream of top-level value texts, since V8 caps strings at 500 MB. The first
 * bytes decide array or object sequence; anything else returns `null` before any document, and the
 * caller reads the file whole.
 */

const TAB = 9;
const NEWLINE = 10;
const CARRIAGE_RETURN = 13;
const SPACE = 32;
const QUOTE = 34;
const COMMA = 44;
const LEFT_BRACKET = 91;
const BACKSLASH = 92;
const RIGHT_BRACKET = 93;
const LEFT_BRACE = 123;
const RIGHT_BRACE = 125;

/** How much leading text to read before giving up on deciding the shape. */
const SNIFF_LIMIT_CHARS = 4096;

/** From its code point: a literal BOM is invisible in review. */
const BOM = String.fromCharCode(0xfeff);

function isWhitespace(code: number): boolean {
  return code === SPACE || code === NEWLINE || code === TAB || code === CARRIAGE_RETURN;
}

type Shape = 'array' | 'sequence' | 'unstreamable' | 'undecided';

/** `undecided` only after a lot of leading whitespace. */
export function sniffShape(text: string): Shape {
  let i = 0;
  while (i < text.length && isWhitespace(text.charCodeAt(i))) i++;
  if (i >= text.length) return 'undecided';

  const first = text.charCodeAt(i);
  if (first === LEFT_BRACE) return 'sequence';
  if (first !== LEFT_BRACKET) return 'unstreamable';

  // An array, but only of objects or arrays. `[1, 2, 3]` is not a document list, and letting
  // the scanner meet a scalar is how it would have to grow scalar-termination rules.
  i++;
  while (i < text.length && isWhitespace(text.charCodeAt(i))) i++;
  if (i >= text.length) return 'undecided';

  const second = text.charCodeAt(i);
  if (second === LEFT_BRACE || second === LEFT_BRACKET || second === RIGHT_BRACKET) {
    return 'array';
  }
  return 'unstreamable';
}

/** One value grew past the caller's bound before it closed. */
export class JsonValueTooLargeError extends Error {
  readonly maxValueChars: number;
  constructor(maxValueChars: number) {
    super(`A JSON value holds more than ${maxValueChars} characters.`);
    this.name = 'JsonValueTooLargeError';
    this.maxValueChars = maxValueChars;
  }
}

/** Depth counting over `{}` and `[]`, ignoring braces and `\"` inside strings. */
export async function* scanJsonValues(
  chunks: AsyncIterable<string>,
  mode: 'array' | 'sequence',
  /**
   * The most characters one value may hold. The scan stops as soon as the part it keeps passes
   * it, so a huge value or an unclosed string is not read whole.
   */
  maxValueChars?: number
): AsyncGenerator<string> {
  let depth = 0;
  let inString = false;
  let escaped = false;
  /** Where the current value began in THIS chunk, or -1 when it began in an earlier one. */
  let start = -1;
  /** The part of the current value that arrived in earlier chunks. */
  let carry = '';
  let closed = false;
  /** In array mode, consume `[` first, or the whole array is one value. */
  let awaitingArrayOpen = mode === 'array';

  for await (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) {
      const code = chunk.charCodeAt(i);

      if (depth === 0) {
        // Between values: whitespace and separators are the only things allowed here.
        if (isWhitespace(code)) continue;
        if (awaitingArrayOpen) {
          if (code !== LEFT_BRACKET) {
            throw new SyntaxError(`Expected '[' at the start of the file, found '${chunk[i]}'`);
          }
          awaitingArrayOpen = false;
          continue;
        }
        if (code === COMMA) continue;
        if (mode === 'array' && code === RIGHT_BRACKET) {
          closed = true;
          break;
        }
        if (code !== LEFT_BRACE && code !== LEFT_BRACKET) {
          throw new SyntaxError(
            `Unexpected character '${chunk[i]}' where a JSON object or array was expected`
          );
        }
        start = i;
        depth = 1;
        continue;
      }

      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (code === BACKSLASH) {
          escaped = true;
        } else if (code === QUOTE) {
          inString = false;
        }
        continue;
      }

      if (code === QUOTE) {
        inString = true;
      } else if (code === LEFT_BRACE || code === LEFT_BRACKET) {
        depth++;
      } else if (code === RIGHT_BRACE || code === RIGHT_BRACKET) {
        depth--;
        if (depth === 0) {
          const text = start >= 0 ? chunk.slice(start, i + 1) : carry + chunk.slice(0, i + 1);
          carry = '';
          start = -1;
          yield text;
        }
      }
    }

    if (closed) break;

    // The value runs past the end of this chunk — keep the part we have.
    if (depth > 0) {
      carry += start >= 0 ? chunk.slice(start) : chunk;
      start = -1;
      if (maxValueChars !== undefined && carry.length > maxValueChars) {
        throw new JsonValueTooLargeError(maxValueChars);
      }
    }
  }

  if (depth > 0) {
    throw new SyntaxError('Unexpected end of JSON input: a value is not closed');
  }
}

/** Decode a byte stream to text, without splitting a multi-byte character across chunks. */
async function* decodeUtf8(source: NodeJS.ReadableStream): AsyncGenerator<string> {
  const decoder = new StringDecoder('utf8');
  for await (const chunk of source) {
    const text = decoder.write(chunk as Buffer);
    if (text) yield text;
  }
  const tail = decoder.end();
  if (tail) yield tail;
}

/** Drop one leading BOM, which PowerShell, Notepad and Excel write. */
async function* stripLeadingBom(chunks: AsyncIterable<string>): AsyncGenerator<string> {
  let first = true;
  for await (const chunk of chunks) {
    if (!first) {
      yield chunk;
      continue;
    }
    first = false;
    // A chunk that was only the mark leaves nothing to yield; the next one is already past it.
    const text = chunk.startsWith(BOM) ? chunk.slice(BOM.length) : chunk;
    if (text) yield text;
  }
}

/** Replay the chunks the sniff already pulled, then continue with the rest of the stream. */
async function* replay(buffered: string[], rest: AsyncIterator<string>): AsyncGenerator<string> {
  for (const chunk of buffered) yield chunk;
  while (true) {
    const next = await rest.next();
    if (next.done) return;
    yield next.value;
  }
}

export interface JsonValueStream {
  /** The file's size in bytes — the denominator for `fraction()`. */
  totalBytes: number;
  /** 0..1 of the file consumed. Bytes, not documents: a streaming read has no document total. */
  fraction: () => number;
  /** The raw text of each top-level value, in file order. */
  values: AsyncIterable<string>;
  /**
   * Stop reading and release the file handle. Safe to call twice, and required on an early exit,
   * because abandoning an async iterator does not close the stream behind it.
   */
  close: () => void;
}

/**
 * Open a JSON import file as a stream of top-level values, or answer `null` when its shape is
 * not one this can stream, in which case the caller reads the file whole.
 */
export async function openJsonValueStream(
  filePath: string,
  options: { maxValueChars?: number } = {}
): Promise<JsonValueStream | null> {
  const totalBytes = (await stat(filePath)).size;

  const file = createReadStream(filePath);

  const gunzip = /\.gz$/i.test(filePath) ? file.pipe(createGunzip()) : undefined;
  // `pipe` does not pass an error on, and an error that nobody hears ends the sidecar.
  if (gunzip) file.on('error', (error) => gunzip.destroy(error));
  const source: NodeJS.ReadableStream = gunzip ?? file;

  const close = (): void => {
    gunzip?.destroy();
    file.destroy();
  };

  const iterator = stripLeadingBom(decodeUtf8(source))[Symbol.asyncIterator]();
  const buffered: string[] = [];
  let head = '';
  let shape: Shape = 'undecided';

  while (shape === 'undecided' && head.length < SNIFF_LIMIT_CHARS) {
    const next = await iterator.next().catch((error: unknown) => {
      close();
      throw error;
    });
    if (next.done) break;
    buffered.push(next.value);
    head += next.value;
    shape = sniffShape(head);
  }

  if (shape !== 'array' && shape !== 'sequence') {
    close();
    return null;
  }

  return {
    totalBytes,
    /** Bytes read over size, from `bytesRead`: a `'data'` listener would race the loop. */
    fraction: () => (totalBytes === 0 ? 1 : Math.min(1, file.bytesRead / totalBytes)),
    values: scanJsonValues(replay(buffered, iterator), shape, options.maxValueChars),
    close
  };
}
