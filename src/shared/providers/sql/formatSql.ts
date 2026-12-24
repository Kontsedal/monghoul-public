/**
 * The SQL formatter: the `sql-formatter` package, loaded on demand the first time a draft formats,
 * so the app's boot does not carry it (`boot-budget.ts` forbids it there).
 *
 * - The case of every word stays as typed (`'preserve'`).
 * - Each dialect keeps its own parameters: PostgreSQL's `$1`, ClickHouse's `{name:Type}`,
 *   SQLite's `?`, `?1`, `:name`, `@name` and `$name`. SQLite formats in its own dialect, so a
 *   `[name]` or a backtick name keeps every character.
 * - The text's leading and trailing white space stay, so a final newline stays.
 * - **The guard.** The formatter may change white space only. The code tokens of the old and the
 *   new text (`lexSql`) must be the same, in order, and each comment the same with its white space
 *   collapsed, and the space between two tokens the same where it means something (`glueAt`: an
 *   operator, a `.`, a string prefix, two strings); else the result is refused (`changed`).
 *   sql-formatter's tokenizer forgives odd input, so it can return other code without throwing.
 * A text over `FORMAT_SQL_MAX` characters, or nested deeper than `FORMAT_SQL_MAX_DEPTH`, is refused
 * before the package runs (`too-long`, `too-deep`); a result over a run's source limit is
 * `too-long`; a package error is `parse`.
 */
import { SQL_SOURCE_BYTES } from './sqlLimits';
import { type LexDialect, lexSql, type SqlToken } from './sqlTokens';

/** The dialects Format reads: PostgreSQL, ClickHouse and SQLite. */
export type FormatDialect = LexDialect;

/** The longest text the formatter takes. */
export const FORMAT_SQL_MAX = 100_000;

/** Formatting time grows with the square of the depth (2,000 levels took 5.2 s). */
export const FORMAT_SQL_MAX_DEPTH = 100;

export type FormatSqlFailure = 'parse' | 'changed' | 'too-long' | 'too-deep';

export class FormatSqlError extends Error {
  readonly kind: FormatSqlFailure;
  constructor(kind: FormatSqlFailure, message: string) {
    super(message);
    this.kind = kind;
  }
}

type SqlFormatterModule = typeof import('sql-formatter');
let loaded: Promise<SqlFormatterModule> | null = null;
const formatter = () => {
  loaded ??= import('sql-formatter');
  return loaded;
};

/** A symbol that can be part of a longer operator: `->>`, `@>`, `#>>`, `=-`. */
const isOperatorSymbol = (token: SqlToken | undefined) =>
  token !== undefined && token.kind === 'symbol' && /^[-+*/<>=~!@#%^&|?:]+$/.test(token.text);

/** Whether `tokens[i]` touches the token before it, both being operator symbols. */
const touchesOperator = (tokens: SqlToken[], i: number) => {
  const before = tokens[i - 1];
  const token = tokens[i];
  return (
    isOperatorSymbol(before) &&
    isOperatorSymbol(token) &&
    (before as SqlToken).end === (token as SqlToken).start
  );
};

/**
 * Whether `tokens[i]` is part of one operator with the token before it.
 * - PostgreSQL reads a run of operator characters as one operator, but it ends no operator in `+`
 *   or `-` unless the run holds one of `~ ! @ # % ^ & | ?`. So `=-1` is `=` and `-1`, and a sign at
 *   the end of such a run may come apart (`a=-1` formats to `a = -1`). A sign with an operator
 *   character after it is inside the run: `<->` stays one operator.
 * - ClickHouse has a fixed list of operators; `lexSql` already reads `<>`, `!=`, `<=`, `>=`, `::`,
 *   `||` and `==` whole, so only the lambda's `->` and `<=>` remain.
 * - SQLite has a fixed list too: past the pairs `lexSql` reads whole, `->`, `->>`, `<<` and `>>`.
 */
const operatorJoin = (tokens: SqlToken[], i: number, dialect: FormatDialect) => {
  if (!touchesOperator(tokens, i)) return false;
  const before = tokens[i - 1] as SqlToken;
  const token = tokens[i] as SqlToken;
  if (dialect === 'clickhouse') {
    return token.text === '>' && (before.text === '-' || before.text === '<=');
  }
  if (dialect === 'sqlite') {
    return (
      (token.text === '>' && (before.text === '-' || before.text === '>')) ||
      (token.text === '<' && before.text === '<')
    );
  }
  if (token.text !== '+' && token.text !== '-') return true;
  if (touchesOperator(tokens, i + 1)) return true;
  let run = '';
  for (let k = i - 1; k >= 0; k--) {
    run = (tokens[k] as SqlToken).text + run;
    if (!touchesOperator(tokens, k)) break;
  }
  return /[~!@#%^&|?]/.test(run);
};

/**
 * What the space between two tokens means, where it matters: operator joins, a `.`, a string
 * prefix, or two strings (joined only across a line break); null where whitespace is free.
 */
const glueAt = (tokens: SqlToken[], text: string, i: number, dialect: FormatDialect) => {
  const before = tokens[i - 1];
  const token = tokens[i] as SqlToken;
  if (before === undefined) return null;
  const gap = text.slice(before.end, token.start);
  const touch = gap === '' ? 'touch' : 'apart';
  if (isOperatorSymbol(before) && isOperatorSymbol(token)) {
    return operatorJoin(tokens, i, dialect) ? 'operator' : null;
  }
  if (before.text === '.' || token.text === '.' || token.text.startsWith('.')) return touch;
  if (before.kind === 'string' && token.kind === 'string') {
    return gap.includes('\n') ? 'line' : touch;
  }
  if (before.kind === 'word' && token.kind === 'string') return touch;
  if (/^u$/i.test(before.text) && token.text === '&') return touch;
  if (before.text === '&' && (token.kind === 'string' || token.kind === 'quoted')) return touch;
  return null;
};

/** Whether two texts hold the same code: their code tokens, and their comments up to spaces. */
export function sameSqlTokens(before: string, after: string, dialect: FormatDialect): boolean {
  const a = lexSql(before, dialect);
  const b = lexSql(after, dialect);
  if (a.length !== b.length) return false;
  const comment = (token: SqlToken) => token.text.replace(/\s+/g, ' ').trim();
  return a.every((token, i) => {
    const other = b[i] as SqlToken;
    if (token.kind !== other.kind) return false;
    if (glueAt(a, before, i, dialect) !== glueAt(b, after, i, dialect)) return false;
    return token.kind === 'comment' ? comment(token) === comment(other) : token.text === other.text;
  });
}

/** The deepest bracket nesting of `text`. */
function depthOf(text: string, dialect: FormatDialect): number {
  let depth = 0;
  let deepest = 0;
  for (const token of lexSql(text, dialect)) {
    if (token.kind === 'open') deepest = Math.max(deepest, ++depth);
    else if (token.kind === 'close') depth = Math.max(0, depth - 1);
  }
  return deepest;
}

/** Pack SELECT list items onto as few lines as fit `width`; whitespace only. */
export function compactSelectLists(formatted: string, width = 80): string {
  const lines = formatted.split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    out.push(line);
    if (!/^select(\s+distinct)?$/i.test(line)) continue;
    let j = i + 1;
    while (j < lines.length && /^ {2}\S/.test(lines[j] as string)) j++;
    const items = lines.slice(i + 1, j);
    // A multi-line item (a CASE, a subquery) keeps the formatter's layout.
    if (items.length < 2 || (j < lines.length && /^ {3}/.test(lines[j] as string))) continue;
    let current = '';
    for (const item of items) {
      const text = item.trim();
      if (current !== '' && current.length + 1 + text.length <= width) current += ` ${text}`;
      else {
        if (current !== '') out.push(current);
        current = `  ${text}`;
      }
    }
    out.push(current);
    i = j - 1;
  }
  return out.join('\n');
}

/** A new draft's text formatted, or unchanged when it cannot be; `compact` for Browse. */
export async function formatOnOpen(
  text: string,
  providerId: string,
  options: { compact?: boolean } = {}
): Promise<string> {
  if (providerId !== 'postgresql' && providerId !== 'clickhouse' && providerId !== 'sqlite') {
    return text;
  }
  try {
    const formatted = await formatSql(text, providerId);
    if (!options.compact) return formatted;
    const compact = compactSelectLists(formatted);
    return sameSqlTokens(text, compact, providerId) ? compact : formatted;
  } catch {
    return text;
  }
}

/** `text` formatted for `dialect`; throws `FormatSqlError`. */
export async function formatSql(text: string, dialect: FormatDialect): Promise<string> {
  if (text.length > FORMAT_SQL_MAX) {
    throw new FormatSqlError('too-long', 'The text is too long to format.');
  }
  const body = text.trim();
  if (body === '') return text;
  if (depthOf(body, dialect) > FORMAT_SQL_MAX_DEPTH) {
    throw new FormatSqlError('too-deep', 'The text is nested too deep to format.');
  }
  const lead = text.slice(0, text.length - text.trimStart().length);
  const tail = text.slice(text.trimEnd().length);
  const library = await formatter();
  let formatted: string;
  try {
    // Every option is set, so a new default of the package does not change the output.
    formatted = library.formatDialect(body, {
      dialect:
        dialect === 'clickhouse'
          ? library.clickhouse
          : dialect === 'sqlite'
            ? library.sqlite
            : library.postgresql,
      tabWidth: 2,
      useTabs: false,
      keywordCase: 'preserve',
      identifierCase: 'preserve',
      dataTypeCase: 'preserve',
      functionCase: 'preserve',
      indentStyle: 'standard',
      logicalOperatorNewline: 'before',
      expressionWidth: 80,
      linesBetweenQueries: 1,
      denseOperators: false,
      newlineBeforeSemicolon: false
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new FormatSqlError('parse', (message.split('\n')[0] ?? '').slice(0, 200));
  }
  if (!sameSqlTokens(body, formatted, dialect)) {
    throw new FormatSqlError(
      'changed',
      'The formatter would change the code, so nothing was changed.'
    );
  }
  const result = `${lead}${formatted}${tail}`;
  // A formatted text over a run's source limit could be saved but never run.
  if (new TextEncoder().encode(result).length > SQL_SOURCE_BYTES) {
    throw new FormatSqlError('too-long', 'The formatted text is too long to run.');
  }
  return result;
}
