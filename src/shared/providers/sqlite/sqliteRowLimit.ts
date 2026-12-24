/**
 * The statement with its own row caps taken out, for Export's All rows of a SQLite draft,
 * as `withoutRowLimit` does for PostgreSQL and ClickHouse: the LIMIT clause at
 * bracket depth 0, with its OFFSET or its `, n`. A cap inside brackets (a subquery, a CTE, a
 * window's frame) stays. SQLite's own lexer reads the text, so `[name]`, backticks and `$name`
 * are read as SQLite reads them. Pure.
 */
import { lexSqlite } from './sqliteTokens';

/** The words at bracket depth 0 that end a LIMIT clause. */
const ENDS = new Set(['UNION', 'INTERSECT', 'EXCEPT', 'WINDOW', 'LIMIT']);

export function withoutSqliteRowLimit(text: string): string {
  const lexed = lexSqlite(text);
  // A text SQLite cannot read stays as it is: the plan refuses it with its own message.
  if (!lexed.ok) return text;
  const tokens = lexed.tokens;
  const depthOf: number[] = [];
  let depth = 0;
  for (const token of tokens) {
    if (token.kind === 'symbol' && token.text === ')') depth = Math.max(0, depth - 1);
    depthOf.push(depth);
    if (token.kind === 'symbol' && token.text === '(') depth++;
  }
  const wordAt = (i: number) => {
    const token = tokens[i];
    return token?.kind === 'word' && depthOf[i] === 0 ? token.text.toUpperCase() : null;
  };
  const cuts: Array<[number, number]> = [];
  let i = 0;
  while (i < tokens.length) {
    if (wordAt(i) !== 'LIMIT') {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < tokens.length) {
      const next = wordAt(j);
      if (next !== null && ENDS.has(next)) break;
      if (tokens[j]?.kind === 'semicolon') break;
      j++;
    }
    cuts.push([(tokens[i] as { start: number }).start, (tokens[j - 1] as { end: number }).end]);
    i = j;
  }
  let out = text;
  for (const [start, end] of cuts.reverse()) out = out.slice(0, start) + out.slice(end);
  return out;
}
