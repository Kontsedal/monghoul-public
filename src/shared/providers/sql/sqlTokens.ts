/**
 * A light SQL lexer for the editor's completion: fast and forgiving on half-typed text, so it
 * never throws. It knows what changes the meaning of the text around the
 * caret: strings (`'..'` with `''`, PostgreSQL's `E'..'` with backslash escapes, `$tag$..$tag$`),
 * quoted names (`"..."` with `""`, ClickHouse's backticks), comments (`--`, `#!` and nested
 * `/* *\/`), brackets and `;`. A string or a quoted name the text has not closed yet runs to the
 * end and says so (`open`). Pure; the server's parsers stay the authority for a run.
 *
 * It is shared code, because the formatter's guard (`formatSql.ts`) reads it in the renderer and
 * in the sidecar, which formats a new draft.
 *
 * The guard also reads SQLite: quoted names in `"..."`, backticks and `[...]`, strings
 * with `''` only, the parameters `?NNN`, `:name`, `@name`, `$name` and `#name` as one token each,
 * with the Tcl forms `$a::b` and `$a(x)`, and flat `/* *\/` comments. The completion
 * reads only the two dialects of `SqlDialect`.
 */

export type SqlDialect = 'postgresql' | 'clickhouse';

/** The dialects the lexer reads: the completion's two, and SQLite for the formatter's guard. */
export type LexDialect = SqlDialect | 'sqlite';

type SqlTokenKind =
  'word' | 'quoted' | 'string' | 'number' | 'symbol' | 'open' | 'close' | 'comment';

export interface SqlToken {
  kind: SqlTokenKind;
  /** The token's text as written. */
  text: string;
  /** UTF-16 offsets in the whole text. */
  start: number;
  end: number;
  /** A word, or a quoted name with its quotes taken off and its escapes read. */
  value: string;
  /** A string, a quoted name or a comment the text does not close. */
  open?: boolean;
}

/**
 * SQLite's white space: tab, line feed, form feed, carriage return and space only. It reads
 * U+00A0 and U+FEFF as name characters, so a name may start with one.
 */
const SQLITE_SPACE = /[\t\n\f\r ]/;

const isWordStart = (ch: string) => /[A-Za-z_\u0080-￿]/.test(ch);
const isWordPart = (ch: string) => /[A-Za-z0-9_$\u0080-￿]/.test(ch);

/**
 * A SQLite parameter at the sticky index: `?NNN`, or `:`, `@`, `$` or `#` and a name. As SQLite's
 * own tokenizer reads it, the name may hold `::` and may end in a bracket with no space in it:
 * `$a::b`, `$a(x)`. So the guard sees a formatter that splits one.
 */
const SQLITE_PARAMETER =
  /\?[0-9]+|[:@$#](?:::)*[A-Za-z0-9_$\u0080-\uffff](?:[A-Za-z0-9_$\u0080-\uffff]|::)*(?:\([^\s)]*\))?/y;

/** The tokens of `text`. Spaces are dropped; comments are kept as tokens, so offsets inside them can be told apart. */
export function lexSql(text: string, dialect: LexDialect = 'postgresql'): SqlToken[] {
  const tokens: SqlToken[] = [];
  let i = 0;
  const n = text.length;
  const push = (kind: SqlTokenKind, start: number, end: number, value: string, open = false) => {
    tokens.push({
      kind,
      text: text.slice(start, end),
      start,
      end,
      value,
      ...(open ? { open } : {})
    });
  };
  const space = dialect === 'sqlite' ? SQLITE_SPACE : /\s/;
  while (i < n) {
    const ch = text[i] as string;
    const next = text[i + 1];
    if (space.test(ch)) {
      i++;
      continue;
    }
    // Comments, as the sidecar's lexers read them: `--` to the end of the line (ClickHouse also
    // `# ` and `#!`), and `/* */`, which nest in both dialects. SQLite's do not
    // nest: one ends at the first `*/`.
    if (
      (ch === '-' && next === '-') ||
      (dialect === 'clickhouse' && ch === '#' && (next === ' ' || next === '!'))
    ) {
      const start = i;
      while (i < n && text[i] !== '\n') i++;
      push('comment', start, i, '');
      continue;
    }
    if (ch === '/' && next === '*') {
      const start = i;
      let depth = 0;
      while (i < n) {
        if (text[i] === '/' && text[i + 1] === '*' && (depth === 0 || dialect !== 'sqlite')) {
          depth++;
          i += 2;
        } else if (text[i] === '*' && text[i + 1] === '/') {
          depth--;
          i += 2;
          if (depth === 0) break;
        } else i++;
      }
      push('comment', start, i, '', depth > 0 && i >= n);
      continue;
    }
    // A string: `'...'` with `''`; `E'...'` (PostgreSQL) and every ClickHouse string read a
    // backslash escape too.
    const prefixed =
      dialect === 'postgresql' &&
      (ch === 'E' || ch === 'e') &&
      next === "'" &&
      !isWordPart(text[i - 1] ?? ' ');
    const escaped = dialect === 'clickhouse' || prefixed;
    if (ch === "'" || prefixed) {
      const start = i;
      i += ch === "'" ? 1 : 2;
      let value = '';
      let closed = false;
      while (i < n) {
        const c = text[i] as string;
        if (escaped && c === '\\' && i + 1 < n) {
          value += text[i + 1];
          i += 2;
        } else if (c === "'") {
          if (text[i + 1] === "'") {
            value += "'";
            i += 2;
          } else {
            i++;
            closed = true;
            break;
          }
        } else {
          value += c;
          i++;
        }
      }
      push('string', start, i, value, !closed);
      continue;
    }
    // A dollar-quoted string: `$$...$$` or `$tag$...$tag$`. ClickHouse's heredoc takes a tag of
    // digits too, and only when its closing tag follows; else `$` is part of a name there, as in
    // `clickhouseTokens.ts` (the parameter scan's parity test).
    if (ch === '$' && dialect !== 'sqlite') {
      const pattern =
        dialect === 'postgresql' ? /\$([A-Za-z_][A-Za-z0-9_]*)?\$/y : /\$([A-Za-z0-9_]*)\$/y;
      // Sticky at `i`, with no length cap, as the sidecar reads a tag.
      pattern.lastIndex = i;
      const tag = pattern.exec(text)?.[0];
      const close = tag ? text.indexOf(tag, i + tag.length) : -1;
      if (tag && (dialect === 'postgresql' || close >= 0)) {
        const start = i;
        const end = close < 0 ? n : close + tag.length;
        push(
          'string',
          start,
          end,
          text.slice(start + tag.length, close < 0 ? n : close),
          close < 0
        );
        i = end;
        continue;
      }
    }
    // SQLite's `[...]` name, which ends at the first `]` and has no escape.
    if (dialect === 'sqlite' && ch === '[') {
      const close = text.indexOf(']', i + 1);
      const end = close < 0 ? n : close + 1;
      push('quoted', i, end, text.slice(i + 1, close < 0 ? n : close), close < 0);
      i = end;
      continue;
    }
    // SQLite's parameters: `?NNN`, `:name`, `@name`, `$name` and `#name`, each one token.
    if (dialect === 'sqlite') {
      SQLITE_PARAMETER.lastIndex = i;
      const found = SQLITE_PARAMETER.exec(text)?.[0];
      if (found) {
        push('word', i, i + found.length, found);
        i += found.length;
        continue;
      }
    }
    // A quoted name: `"..."` with `""`; ClickHouse also backticks with `` ` `` doubled or escaped,
    // and SQLite backticks with `` ` `` doubled.
    if (ch === '"' || (dialect !== 'postgresql' && ch === '`')) {
      const start = i;
      const quote = ch;
      i++;
      let value = '';
      let closed = false;
      while (i < n) {
        const c = text[i] as string;
        if (dialect === 'clickhouse' && c === '\\' && i + 1 < n) {
          value += text[i + 1];
          i += 2;
        } else if (c === quote) {
          if (text[i + 1] === quote) {
            value += quote;
            i += 2;
          } else {
            i++;
            closed = true;
            break;
          }
        } else {
          value += c;
          i++;
        }
      }
      push('quoted', start, i, value, !closed);
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(next ?? ''))) {
      const start = i;
      i++;
      while (i < n && /[0-9A-Za-z_.]/.test(text[i] as string)) i++;
      push('number', start, i, text.slice(start, i));
      continue;
    }
    if (isWordStart(ch)) {
      const start = i;
      i++;
      while (i < n && isWordPart(text[i] as string)) i++;
      push('word', start, i, text.slice(start, i));
      continue;
    }
    if (ch === '(' || ch === '[') {
      push('open', i, i + 1, ch);
      i++;
      continue;
    }
    if (ch === ')' || ch === ']') {
      push('close', i, i + 1, ch);
      i++;
      continue;
    }
    // Two-character operators stay one symbol: `<>`, `!=`, `<=`, `>=`, `::`, `||`, `==`.
    const pair = text.slice(i, i + 2);
    if (['<>', '!=', '<=', '>=', '::', '||', '=='].includes(pair)) {
      push('symbol', i, i + 2, pair);
      i += 2;
      continue;
    }
    push('symbol', i, i + 1, ch);
    i++;
  }
  return tokens;
}

/** A token's keyword, upper case, or null for a token that is no bare word. */
export const keywordOf = (token: SqlToken | undefined): string | null =>
  token?.kind === 'word' ? token.value.toUpperCase() : null;

/**
 * Whether `offset` is inside a string, a quoted name or a comment: completion of names stops. The
 * end of a line comment is still inside it, because the comment runs to the end of its line.
 */
export function tokenAt(tokens: readonly SqlToken[], offset: number): SqlToken | undefined {
  for (const token of tokens) {
    const toLineEnd = token.kind === 'comment' && !token.text.startsWith('/*');
    if (
      token.start < offset &&
      (offset < token.end || ((token.open || toLineEnd) && offset <= token.end))
    ) {
      return token;
    }
    if (token.start >= offset) break;
  }
  return undefined;
}
