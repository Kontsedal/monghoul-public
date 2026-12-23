/**
 * The tokens of SQLite source. The sidecar does not parse SQLite: the host prepares each statement, and the
 * split comes from these tokens. The lexer knows only what a split needs: where a string, a quoted
 * name (`"x"`, `[x]`, `` `x` ``), a blob literal and a comment start and end. Comments and white
 * space make no token. Every offset is a UTF-16 offset into the text.
 */

type SqliteSqlTokenKind =
  /** A keyword or a name, as typed. */
  | 'word'
  /** A name in double quotes, brackets or backticks. */
  | 'quoted'
  /** A string in single quotes, or a blob literal `X'…'`. */
  | 'string'
  | 'number'
  /** A bound parameter: `?`, `?1`, `:name`, `@name`, `$name`. */
  | 'parameter'
  | 'semicolon'
  /** Any other character: an operator, a comma, a dot, a bracket. */
  | 'symbol';

export interface SqliteSqlToken {
  kind: SqliteSqlTokenKind;
  text: string;
  start: number;
  end: number;
}

export type SqliteLexOutcome =
  | { ok: true; tokens: SqliteSqlToken[] }
  /** A string, a quoted name or a comment with no end; `at` is where it starts. */
  | { ok: false; message: string; at: number };

// SQLite's words: ASCII letters, digits, `_` and `$` after the first, and every non-ASCII character.
const WORD = /[A-Za-z_\u{80}-\u{10FFFF}][A-Za-z0-9_$\u{80}-\u{10FFFF}]*/uy;
const NUMBER =
  /(?:0[xX][0-9A-Fa-f_]+|(?:[0-9][0-9_]*(?:\.[0-9_]*)?|\.[0-9][0-9_]*)(?:[eE][+-]?[0-9_]+)?)/y;
const PARAMETER =
  /(?:\?[0-9]*|[:@$][A-Za-z0-9_$\u{80}-\u{10FFFF}]+(?:::[A-Za-z0-9_]+)*(?:\([^)]*\))?)/uy;

/** The end of a run closed by `close`, where a doubled `close` is the character itself. */
function closedBy(text: string, from: number, close: string, doubles: boolean): number {
  let at = from;
  while (at < text.length) {
    if (text[at] === close) {
      if (doubles && text[at + 1] === close) {
        at += 2;
        continue;
      }
      return at + 1;
    }
    at++;
  }
  return -1;
}

const UNCLOSED: Record<string, string> = {
  "'": 'This string has no closing quote.',
  '"': 'This quoted name has no closing quote.',
  '[': 'This quoted name has no closing bracket.',
  '`': 'This quoted name has no closing backtick.',
  '/*': 'This comment has no closing */.'
};

/** The tokens of `text`, or the place of a string, a name or a comment that has no end. */
export function lexSqlite(text: string): SqliteLexOutcome {
  const tokens: SqliteSqlToken[] = [];
  let at = 0;
  const push = (kind: SqliteSqlTokenKind, end: number) => {
    tokens.push({ kind, text: text.slice(at, end), start: at, end });
    at = end;
  };
  while (at < text.length) {
    const char = text[at] ?? '';
    if (/\s/.test(char)) {
      at++;
      continue;
    }
    if (text.startsWith('--', at)) {
      const end = text.indexOf('\n', at);
      at = end === -1 ? text.length : end + 1;
      continue;
    }
    if (text.startsWith('/*', at)) {
      const end = text.indexOf('*/', at + 2);
      if (end === -1) return { ok: false, message: UNCLOSED['/*'] as string, at };
      at = end + 2;
      continue;
    }
    // A blob literal: X'…' or x'…', one token.
    if ((char === 'x' || char === 'X') && text[at + 1] === "'") {
      const end = closedBy(text, at + 2, "'", false);
      if (end === -1) return { ok: false, message: UNCLOSED["'"] as string, at: at + 1 };
      push('string', end);
      continue;
    }
    if (char === "'" || char === '"' || char === '`' || char === '[') {
      const close = char === '[' ? ']' : char;
      const end = closedBy(text, at + 1, close, char !== '[');
      if (end === -1) return { ok: false, message: UNCLOSED[char] as string, at };
      push(char === "'" ? 'string' : 'quoted', end);
      continue;
    }
    if (char === ';') {
      push('semicolon', at + 1);
      continue;
    }
    WORD.lastIndex = at;
    const word = WORD.exec(text);
    if (word) {
      push('word', at + word[0].length);
      continue;
    }
    NUMBER.lastIndex = at;
    const number = /[0-9.]/.test(char) ? NUMBER.exec(text) : null;
    if (number && number[0] !== '.') {
      push('number', at + number[0].length);
      continue;
    }
    PARAMETER.lastIndex = at;
    const parameter = /[?:@$]/.test(char) ? PARAMETER.exec(text) : null;
    if (parameter) {
      push('parameter', at + parameter[0].length);
      continue;
    }
    push('symbol', at + 1);
  }
  return { ok: true, tokens };
}
