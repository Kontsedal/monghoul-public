/**
 * The SETTINGS clauses of a ClickHouse statement, at any depth: each
 * `name = value` pair, so a read may set what the policy allows. A clause starts at `SETTINGS
 * name =`, as the server's parser reads it; `WHERE settings = 1` names a column. A shape this
 * reader does not know, such as a quoted name or a query parameter as the value, is `unreadable`,
 * and the statement is refused rather than sent.
 */
import { type ClickhouseSqlToken, keywordOf } from './clickhouseTokens';

export interface ClickhouseSettingsClauses {
  /** The setting names, in the order of the text. */
  names: string[];
  /** A clause has a pair this reader cannot read. */
  unreadable: boolean;
}

const isSymbol = (token: ClickhouseSqlToken | undefined, text: string) =>
  token?.kind === 'symbol' && token.text === text;

/** Whether `SETTINGS` at `i` starts a clause: `SETTINGS name =`, with a plain or quoted name. */
export function settingsClauseAt(tokens: readonly ClickhouseSqlToken[], i: number): boolean {
  const name = tokens[i + 1];
  return (
    keywordOf(tokens[i]) === 'SETTINGS' &&
    (name?.kind === 'word' || name?.kind === 'quoted') &&
    isSymbol(tokens[i + 2], '=')
  );
}

/** The index after the value that starts at `at`, or -1 when it is not a value this reads. */
function afterValue(tokens: readonly ClickhouseSqlToken[], at: number): number {
  let i = at;
  if (isSymbol(tokens[i], '-') || isSymbol(tokens[i], '+')) {
    i += 1;
    return tokens[i]?.kind === 'number' ? i + 1 : -1;
  }
  const token = tokens[i];
  if (!token) return -1;
  if (token.kind === 'number' || token.kind === 'string' || token.kind === 'word') return i + 1;
  // The lexer reads a map's braces as symbols, and brackets as `open` and `close`.
  const opens = (t: ClickhouseSqlToken) => t.kind === 'open' || isSymbol(t, '{');
  const closes = (t: ClickhouseSqlToken) => t.kind === 'close' || isSymbol(t, '}');
  if (!opens(token)) return -1;
  // A bracketed literal: an array, a tuple or a map, with its brackets balanced.
  let depth = 0;
  for (; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.kind === 'parameter') return -1;
    if (opens(t)) depth += 1;
    if (closes(t)) depth -= 1;
    if (depth === 0) return i + 1;
  }
  return -1;
}

/**
 * The clause ends after a value: at a comma (the next pair), or where the statement or its
 * bracket ends, or at the next clause. Anything else, such as a call or a dotted name, is a
 * value this reader does not know, and the clause is unreadable.
 */
const END_WORDS = new Set(['FORMAT', 'UNION', 'EXCEPT', 'INTERSECT', 'INTO', 'SETTINGS']);
function endsClause(token: ClickhouseSqlToken | undefined): boolean {
  if (!token || token.kind === 'close' || token.kind === 'semicolon') return true;
  return END_WORDS.has(keywordOf(token) ?? '');
}

/** Every SETTINGS clause of the statement's tokens. */
export function readSettingsClauses(
  tokens: readonly ClickhouseSqlToken[]
): ClickhouseSettingsClauses {
  const names: string[] = [];
  let unreadable = false;
  for (let i = 0; i < tokens.length; i++) {
    if (!settingsClauseAt(tokens, i)) continue;
    let at = i + 1;
    for (;;) {
      const name = tokens[at];
      if (name?.kind !== 'word' || !isSymbol(tokens[at + 1], '=')) {
        unreadable = true;
        break;
      }
      const next = afterValue(tokens, at + 2);
      if (next < 0) {
        unreadable = true;
        break;
      }
      names.push(name.text);
      if (isSymbol(tokens[next], ',')) {
        at = next + 1;
        continue;
      }
      if (!endsClause(tokens[next])) unreadable = true;
      break;
    }
  }
  return { names, unreadable };
}
