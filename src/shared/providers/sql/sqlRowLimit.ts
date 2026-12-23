import { lexSql, type SqlDialect } from './sqlTokens';

/** The clauses that cap the rows of a statement. */
const CAPS = new Set(['LIMIT', 'OFFSET', 'FETCH']);
/** The words at bracket depth 0 that end a cap clause. */
const ENDS = new Set([
  'LIMIT',
  'OFFSET',
  'FETCH',
  'FOR',
  'SETTINGS',
  'FORMAT',
  'INTO',
  'UNION',
  'INTERSECT',
  'EXCEPT',
  'WINDOW'
]);

/**
 * The statement with its own row caps taken out, for Export's All rows: the LIMIT, OFFSET
 * and FETCH clauses at bracket depth 0. A cap inside brackets (a subquery, a CTE) stays, and so
 * does ClickHouse's `LIMIT n BY expr`, which picks rows a group and caps nothing.
 */
export function withoutRowLimit(text: string, dialect: SqlDialect): string {
  const tokens = lexSql(text, dialect).filter((token) => token.kind !== 'comment');
  const depthOf: number[] = [];
  let depth = 0;
  for (const token of tokens) {
    if (token.kind === 'close') depth = Math.max(0, depth - 1);
    depthOf.push(depth);
    if (token.kind === 'open') depth++;
  }
  const wordAt = (i: number) => {
    const token = tokens[i];
    return token?.kind === 'word' && depthOf[i] === 0 ? token.value.toUpperCase() : null;
  };
  const cuts: Array<[number, number]> = [];
  let i = 0;
  while (i < tokens.length) {
    const word = wordAt(i);
    if (word === null || !CAPS.has(word)) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < tokens.length) {
      const next = wordAt(j);
      if (next !== null && ENDS.has(next)) break;
      const token = tokens[j];
      if (depthOf[j] === 0 && token?.kind === 'symbol' && token.text === ';') break;
      j++;
    }
    const groupLimit =
      dialect === 'clickhouse' &&
      word === 'LIMIT' &&
      tokens.slice(i + 1, j).some((_, k) => wordAt(i + 1 + k) === 'BY');
    if (!groupLimit) {
      cuts.push([(tokens[i] as { start: number }).start, (tokens[j - 1] as { end: number }).end]);
    }
    i = j;
  }
  let out = text;
  for (const [start, end] of cuts.reverse()) out = out.slice(0, start) + out.slice(end);
  return out;
}
