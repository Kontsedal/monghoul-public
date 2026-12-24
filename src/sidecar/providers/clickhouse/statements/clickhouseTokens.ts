/**
 * The tokens of ClickHouse source. ClickHouse has no parser the sidecar can ship, so the statement split
 * and the class come from these tokens. The lexer knows only what a split needs: where a string,
 * a quoted name, a comment, a `$tag$` string and a query parameter start and end. Comments and
 * white space make no token. Every offset is a UTF-16 offset into the text.
 */

type ClickhouseSqlTokenKind =
  /** A keyword or a name, as typed. */
  | 'word'
  /** A name in double quotes or backticks. */
  | 'quoted'
  /** A string in single quotes or between two `$tag$` marks. */
  | 'string'
  | 'number'
  /** A query parameter: `{name: Type}`. */
  | 'parameter'
  | 'semicolon'
  | 'open'
  | 'close'
  /** Any other character: an operator, a comma, a dot. */
  | 'symbol';

export interface ClickhouseSqlToken {
  kind: ClickhouseSqlTokenKind;
  text: string;
  start: number;
  end: number;
}

export type ClickhouseLexOutcome =
  | { ok: true; tokens: ClickhouseSqlToken[] }
  /** A string, a quoted name or a comment with no end; `at` is where it starts. */
  | { ok: false; message: string; at: number };

// ClickHouse's words: ASCII letters, digits, `_` and `$`, and every character outside ASCII.
const WORD = /[A-Za-z_$\u{80}-\u{10FFFF}][A-Za-z0-9_$\u{80}-\u{10FFFF}]*/uy;
const NUMBER = /(?:[0-9]|\.[0-9])(?:[eEpP][+-]?|[0-9A-Za-z_.])*/y;
// A parameter's type holds no brace, semicolon or line break, so a stray `{` never hides a split.
const PARAMETER = /\{\s*[\p{L}_][\p{L}\p{N}_]*\s*:[^};\n\r]*\}/uy;
const HEREDOC = /\$([A-Za-z0-9_]*)\$/y;
// ClickHouse's white space is ASCII only: a no-break space is a word character there.
const SPACE = /[ \t\n\v\f\r]/;

function matchAt(pattern: RegExp, text: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(text);
}

/**
 * The end of a quoted part that starts at `at` with `quote`: after its closing quote, or -1. A
 * backslash escapes the next character, and a doubled quote is one quote, as ClickHouse reads
 * them.
 */
function quotedEnd(text: string, at: number, quote: string): number {
  let i = at + 1;
  while (i < text.length) {
    const c = text[i];
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === quote) {
      if (text[i + 1] === quote) {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i++;
  }
  return -1;
}

/** The end of a block comment that starts at `at`, after its `*\/`, or -1. They nest. */
function commentEnd(text: string, at: number): number {
  let depth = 0;
  let i = at;
  while (i < text.length) {
    if (text.startsWith('/*', i)) {
      depth++;
      i += 2;
    } else if (text.startsWith('*/', i)) {
      depth--;
      i += 2;
      if (depth === 0) return i;
    } else {
      i++;
    }
  }
  return -1;
}

const QUOTE_MESSAGES: Record<string, string> = {
  "'": 'The string has no closing quote.',
  '"': 'The quoted name has no closing quote.',
  '`': 'The quoted name has no closing backtick.'
};

/** The tokens of `text`, or the first part that has no end. */
export function lexClickhouse(text: string): ClickhouseLexOutcome {
  const tokens: ClickhouseSqlToken[] = [];
  // Every token moves the lexer forward. A token that does not is a bug, and it stops here, not as
  // a loop that fills the memory.
  const push = (kind: ClickhouseSqlTokenKind, start: number, end: number) => {
    if (end <= start) throw new Error(`The tokenizer did not move forward at ${start}.`);
    tokens.push({ kind, text: text.slice(start, end), start, end });
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (SPACE.test(c)) {
      i++;
      continue;
    }
    // A line comment: `--`, and ClickHouse's `# ` and `#!`. It ends at a line feed only, as
    // ClickHouse's does: a lone carriage return stays inside it.
    if (text.startsWith('--', i) || (c === '#' && (text[i + 1] === ' ' || text[i + 1] === '!'))) {
      while (i < text.length && text[i] !== '\n') i++;
      continue;
    }
    if (text.startsWith('/*', i)) {
      const end = commentEnd(text, i);
      if (end < 0) return { ok: false, message: 'The comment has no end.', at: i };
      i = end;
      continue;
    }
    const quoteMessage = QUOTE_MESSAGES[c];
    if (quoteMessage !== undefined) {
      const end = quotedEnd(text, i, c);
      if (end < 0) return { ok: false, message: quoteMessage, at: i };
      push(c === "'" ? 'string' : 'quoted', i, end);
      i = end;
      continue;
    }
    // A `$tag$` string starts only where a token starts, and only when its closing tag follows:
    // else `$` begins a name, as in ClickHouse (`$x$a$x` is one name).
    if (c === '$') {
      const mark = matchAt(HEREDOC, text, i);
      const close = mark ? text.indexOf(mark[0], i + mark[0].length) : -1;
      if (mark && close >= 0) {
        const end = close + mark[0].length;
        push('string', i, end);
        i = end;
        continue;
      }
    }
    if (c === '{') {
      const parameter = matchAt(PARAMETER, text, i);
      if (parameter) {
        push('parameter', i, i + parameter[0].length);
        i += parameter[0].length;
        continue;
      }
    }
    const number = matchAt(NUMBER, text, i);
    if (number) {
      push('number', i, i + number[0].length);
      i += number[0].length;
      continue;
    }
    const word = matchAt(WORD, text, i);
    if (word) {
      push('word', i, i + word[0].length);
      i += word[0].length;
      continue;
    }
    // One UTF-16 unit, or a whole surrogate pair.
    const width = (text.codePointAt(i) ?? 0) > 0xffff ? 2 : 1;
    const kind: ClickhouseSqlTokenKind =
      c === ';'
        ? 'semicolon'
        : c === '(' || c === '['
          ? 'open'
          : c === ')' || c === ']'
            ? 'close'
            : 'symbol';
    push(kind, i, i + width);
    i += width;
  }
  return { ok: true, tokens };
}

/** A token's keyword: the word in upper case, or null for a token that is not a word. */
export const keywordOf = (token: ClickhouseSqlToken | undefined): string | null =>
  token?.kind === 'word' ? token.text.toUpperCase() : null;
