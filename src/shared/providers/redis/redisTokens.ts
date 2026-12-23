/**
 * A console text read as redis-cli reads it.
 * Pure, with no Node import, so the console's editor in the renderer uses the same rules.
 *
 * redis-cli splits each line with `sdssplitargs`:
 *
 * - White space before an argument is skipped: space, tab, LF, CR, VT and FF.
 * - A bare word runs to a space, a tab, an LF or a CR. It has no escapes: `a\x41` is five bytes.
 * - A `"` or `'` in a bare word starts a quoted part, which ends the argument: `ab"c d"` is
 *   `abc d`.
 * - In double quotes, `\xHH` is one byte, `\n`, `\r`, `\t`, `\a` and `\b` are LF, CR, TAB, BEL and
 *   BS, and a backslash before any other character keeps that character: `\q` is `q`, `\x4` is
 *   `x4`.
 * - In single quotes, `\'` is `'`; every other character is itself, a backslash too.
 * - A closing quote must have white space or the end of the line after it, and a quote must close.
 *
 * Text over U+007F is its UTF-8 bytes. A literal U+0000, which redis-cli reads as the end of the
 * line, and a lone surrogate, which UTF-8 cannot hold, are errors. The text is split at LF first,
 * and each line starts clean, so a line break inside quotes leaves the quote open. Each error
 * carries its UTF-16 offset in the whole text, for the editor's mark.
 */

type RedisTokenErrorCode = 'unterminated-quote' | 'text-after-quote' | 'nul' | 'surrogate';

export interface RedisTokenError {
  code: RedisTokenErrorCode;
  /** The UTF-16 offset of the error in the whole text. */
  at: number;
  message: string;
}

/** One line with a command; `start` and `end` are its UTF-16 offsets, `line` counts from 0. */
export type RedisLine =
  | { ok: true; line: number; start: number; end: number; args: Uint8Array[] }
  | { ok: false; line: number; start: number; end: number; error: RedisTokenError };

const MESSAGES: Readonly<Record<RedisTokenErrorCode, string>> = {
  'unterminated-quote': 'This quote is not closed.',
  'text-after-quote': 'A closing quote must have a space after it.',
  nul: 'Write a NUL byte as \\x00.',
  surrogate: 'This character cannot be sent. Delete it and type it again.'
};

/** The white space skipped before an argument (`isspace`). */
const SKIP = new Set([' ', '\t', '\n', '\r', '\v', '\f']);
/** The characters that end a bare word: VT and FF do not. */
const END = new Set([' ', '\t', '\n', '\r']);
const ESCAPES: Readonly<Record<string, number>> = { n: 10, r: 13, t: 9, b: 8, a: 7 };
const HEX = /^[0-9a-fA-F]{2}$/;

/** Appends the UTF-8 bytes of one code point. */
function pushCode(out: number[], code: number): void {
  if (code < 0x80) out.push(code);
  else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
  else if (code < 0x10000) {
    out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
  } else {
    out.push(
      0xf0 | (code >> 18),
      0x80 | ((code >> 12) & 0x3f),
      0x80 | ((code >> 6) & 0x3f),
      0x80 | (code & 0x3f)
    );
  }
}

/** The code point at `i`, or an error code for a NUL or a lone surrogate. */
function codeAt(line: string, i: number): number | 'nul' | 'surrogate' {
  const code = line.codePointAt(i) ?? 0;
  if (code === 0) return 'nul';
  if (code >= 0xd800 && code <= 0xdfff) return 'surrogate';
  return code;
}

/** The arguments of one line, or its first error; `offset` is the line's place in the text. */
export function tokenizeRedisLine(
  line: string,
  offset = 0
): { args: Uint8Array[] } | { error: RedisTokenError } {
  const fail = (code: RedisTokenErrorCode, at: number) => ({
    error: { code, at: offset + at, message: MESSAGES[code] }
  });
  const args: Uint8Array[] = [];
  let i = 0;
  for (;;) {
    while (i < line.length && SKIP.has(line[i] as string)) i++;
    if (i >= line.length) return { args };
    const current: number[] = [];
    let quote: '"' | "'" | null = null;
    let quoteAt = 0;
    for (;;) {
      if (i >= line.length) {
        if (quote !== null) return fail('unterminated-quote', quoteAt);
        break;
      }
      const code = codeAt(line, i);
      if (typeof code === 'string') return fail(code, i);
      const width = code > 0xffff ? 2 : 1;
      const char = line[i] as string;
      if (quote === null) {
        if (END.has(char)) break;
        if (char === '"' || char === "'") {
          quote = char;
          quoteAt = i;
          i++;
          continue;
        }
        pushCode(current, code);
        i += width;
        continue;
      }
      if (char === quote) {
        const after = line[i + 1];
        if (after !== undefined && !SKIP.has(after)) return fail('text-after-quote', i + 1);
        i++;
        break;
      }
      if (char === '\\' && quote === "'") {
        if (line[i + 1] === "'") {
          current.push(0x27);
          i += 2;
          continue;
        }
      } else if (char === '\\' && i + 1 < line.length) {
        const hex = line.slice(i + 2, i + 4);
        if (line[i + 1] === 'x' && HEX.test(hex)) {
          current.push(Number.parseInt(hex, 16));
          i += 4;
          continue;
        }
        const next = codeAt(line, i + 1);
        if (typeof next === 'string') return fail(next, i + 1);
        const mapped = ESCAPES[line[i + 1] as string];
        if (mapped === undefined) pushCode(current, next);
        else current.push(mapped);
        i += 1 + (next > 0xffff ? 2 : 1);
        continue;
      }
      pushCode(current, code);
      i += width;
    }
    args.push(Uint8Array.from(current));
  }
}

/** Each line of `text` with a command, in order; a line with no argument is skipped. */
export function tokenizeRedisText(text: string): RedisLine[] {
  const lines: RedisLine[] = [];
  let start = 0;
  for (let line = 0; ; line++) {
    const found = text.indexOf('\n', start);
    const end = found === -1 ? text.length : found;
    const read = tokenizeRedisLine(text.slice(start, end), start);
    if ('error' in read) lines.push({ ok: false, line, start, end, error: read.error });
    else if (read.args.length > 0) lines.push({ ok: true, line, start, end, args: read.args });
    if (found === -1) return lines;
    start = found + 1;
  }
}
