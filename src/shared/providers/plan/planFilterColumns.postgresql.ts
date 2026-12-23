/**
 * The columns of a PostgreSQL condition for an offered index. Pure. Only `column op value` terms
 * joined by AND give columns; anything else gives none.
 */

/** The columns of a condition: the columns of equality terms, then those of range terms. */
export interface FilterColumns {
  equality: string[];
  range: string[];
  /** Columns read through `::text`, served only for a text or varchar column. */
  cast?: string[];
}

/** An identifier as PostgreSQL prints it: plain, or in double quotes. */
const IDENT = `(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)`;

/** A column, with an optional qualifier: `status`, `o.status`, `"Order Total"`. */
const COLUMN = new RegExp(`^(?:${IDENT}\\.)?(${IDENT})$`);

/**
 * A `::text` cast column: free for varchar, but no index for another type, so the term is marked.
 */
const TEXT_CAST_COLUMN = new RegExp(`^\\(((?:${IDENT}\\.)?${IDENT})\\)::text$`);

/** The operators of a term, the two-character ones first. */
const TERM = /^(.+?)\s(=|<>|!=|<=|>=|<|>)\s(.+)$/s;

const RANGE_OPS = new Set(['<', '<=', '>', '>=']);

/** The same operator with its sides swapped: `5 < x` is `x > 5`. */
const SWAPPED: Record<string, string> = { '<': '>', '<=': '>=', '>': '<', '>=': '<=', '=': '=' };

/** A cast at the end of a value: `::text`, `::timestamp with time zone`, `::text[]`. */
const TRAILING_CAST = /::[A-Za-z_"][\w ."]*(?:\[\])?$/;

/** The text inside one pair of outer parentheses, when that pair holds the whole text. */
function stripOuter(text: string): string {
  let out = text.trim();
  while (out.startsWith('(') && closingOf(out, 0) === out.length - 1) out = out.slice(1, -1).trim();
  return out;
}

/** The place of the parenthesis that closes the one at `open`, or -1. Quotes hold no parentheses. */
function closingOf(text: string, open: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < text.length; i++) {
    const char = text[i] as string;
    if (quote !== null) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"') quote = char;
    else if (char === '(' || char === '[') depth++;
    else if (char === ')' || char === ']') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Top-level AND terms, or null when OR joins them. */
function topLevelTerms(text: string): string[] | null {
  const terms: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i] as string;
    if (quote !== null) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"') quote = char;
    else if (char === '(' || char === '[') depth++;
    else if (char === ')' || char === ']') depth--;
    else if (depth === 0 && text.startsWith(' OR ', i)) return null;
    else if (depth === 0 && text.startsWith(' AND ', i)) {
      terms.push(text.slice(start, i));
      start = i + ' AND '.length;
    }
  }
  terms.push(text.slice(start));
  return terms.map(stripOuter);
}

/** The qualifier of a column, `o` of `o.status`; undefined for a column with none. */
const QUALIFIED = new RegExp(`^(${IDENT})\\.${IDENT}$`);

/** The node's own column a side names, or undefined. */
function columnOf(side: string, alias: string | undefined): string | undefined {
  const text = castInner(side) ?? side.trim();
  const qualifier = QUALIFIED.exec(text)?.[1];
  if (qualifier !== undefined && qualifier !== alias) return undefined;
  return COLUMN.exec(text)?.[1];
}

/** The column inside a `::text` cast, `o.status` of `((o.status)::text)`, or undefined. */
const castInner = (side: string): string | undefined => TEXT_CAST_COLUMN.exec(side.trim())?.[1];

/** A constant, or another relation's column a join gives each loop (needs `alias`). */
function isLoopValue(side: string, alias: string | undefined): boolean {
  if (isConstant(side)) return true;
  const qualifier = QUALIFIED.exec(side.trim())?.[1];
  return alias !== undefined && qualifier !== undefined && qualifier !== alias;
}

/** A constant: a quoted text, a number, a parameter or a boolean, with casts. */
function isConstant(side: string): boolean {
  let text = stripOuter(side);
  while (TRAILING_CAST.test(text)) text = stripOuter(text.replace(TRAILING_CAST, ''));
  return (
    /^'(?:[^']|'')*'$/.test(text) ||
    /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(text) ||
    /^\$\d+$/.test(text) ||
    /^(?:true|false)$/.test(text)
  );
}

/** One term as a column and its kind, or null for a term that is not simple. */
function termOf(
  term: string,
  alias: string | undefined
): { column: string; kind: 'equality' | 'range'; cast?: true } | null {
  const parsed = plainTermOf(term, alias);
  if (!parsed) return null;
  // The side that names the column: a cast there marks the term.
  const sides = [/^(.+)\sIS NULL$/.exec(term)?.[1], ...(TERM.exec(term)?.slice(1, 4) ?? [])];
  const cast = sides.some((side) => {
    const inner = side === undefined ? undefined : castInner(side);
    return inner !== undefined && COLUMN.exec(inner)?.[1] === parsed.column;
  });
  return cast ? { ...parsed, cast: true } : parsed;
}

/** One term as a column and its kind, without the cast mark. */
function plainTermOf(
  term: string,
  alias: string | undefined
): { column: string; kind: 'equality' | 'range' } | null {
  const isNull = /^(.+)\sIS NULL$/.exec(term);
  if (isNull) {
    const column = columnOf(isNull[1] as string, alias);
    return column ? { column, kind: 'equality' } : null;
  }
  // `status = ANY ('{paid,shipped}'::text[])`: an IN list, which an index serves as equality.
  const any = /^(.+?)\s=\sANY\s?\((.+)\)$/s.exec(term);
  if (any) {
    const column = columnOf(any[1] as string, alias);
    return column && isConstant(any[2] as string) ? { column, kind: 'equality' } : null;
  }
  const match = TERM.exec(term);
  if (!match) return null;
  const [, left, op, right] = match as unknown as [string, string, string, string];
  const leftColumn = columnOf(left, alias);
  const rightColumn = columnOf(right, alias);
  let column: string | undefined;
  let operator = op;
  if (leftColumn && isLoopValue(right, alias)) column = leftColumn;
  else if (rightColumn && isLoopValue(left, alias)) {
    column = rightColumn;
    operator = SWAPPED[op] ?? op;
  }
  if (column === undefined) return null;
  if (operator === '=') return { column, kind: 'equality' };
  return RANGE_OPS.has(operator) ? { column, kind: 'range' } : null;
}

/** Columns of simple AND terms, each once, or null. An equality column is not a range column. */
export function filterColumnsOf(text: string, alias?: string): FilterColumns | null {
  const terms = topLevelTerms(stripOuter(text));
  if (terms === null || terms.length === 0) return null;
  const equality: string[] = [];
  const range: string[] = [];
  const cast: string[] = [];
  for (const term of terms) {
    const parsed = termOf(term, alias);
    if (parsed === null) return null;
    const into = parsed.kind === 'equality' ? equality : range;
    if (!into.includes(parsed.column)) into.push(parsed.column);
    if (parsed.cast && !cast.includes(parsed.column)) cast.push(parsed.column);
  }
  return {
    equality,
    range: range.filter((column) => !equality.includes(column)),
    ...(cast.length > 0 ? { cast } : {})
  };
}

/** A note naming the type a `::text`-cast column's index serves. */
export function castNote(filter: FilterColumns | null, columns: readonly string[] | null) {
  const cast = (filter?.cast ?? []).filter((column) => columns?.includes(column));
  if (cast.length === 0) return undefined;
  const names = cast.join(' and ');
  const what = cast.length === 1 ? 'is a text or varchar column' : 'are text or varchar columns';
  return `Holds when ${names} ${what}. For another type the index needs the expression.`;
}

/** Two conditions' columns together, the first one's columns first. */
export function joinFilterColumns(first: FilterColumns, second: FilterColumns): FilterColumns {
  const equality = [...new Set([...first.equality, ...second.equality])];
  const range = [...new Set([...first.range, ...second.range])].filter(
    (column) => !equality.includes(column)
  );
  const cast = [...new Set([...(first.cast ?? []), ...(second.cast ?? [])])];
  return { equality, range, ...(cast.length > 0 ? { cast } : {}) };
}

/**
 * Equality columns, then one range column: a B-tree serves columns after the first range poorly.
 */
export function indexColumnsOf(columns: FilterColumns): string[] {
  const [range] = columns.range;
  return range === undefined ? columns.equality : [...columns.equality, range];
}

/** A sort key of plain columns: `created_at DESC`, `o.id`, with `NULLS FIRST` or `NULLS LAST`. */
const SORT_KEY = new RegExp(
  `^(?:${IDENT}\\.)?(${IDENT})((?:\\s(?:ASC|DESC))?(?:\\sNULLS\\s(?:FIRST|LAST))?)$`
);

/** Sort keys as index columns, or null for an expression key. */
export function sortKeyColumnsOf(keys: readonly string[]): string[] | null {
  const columns: string[] = [];
  for (const key of keys) {
    const match = SORT_KEY.exec(key.trim());
    if (!match) return null;
    columns.push(`${match[1]}${match[2] ?? ''}`);
  }
  return columns.length > 0 ? columns : null;
}

/** Reserved words, which need quoting like names with capitals or other characters. */
const RESERVED = new Set(
  (
    'all analyse analyze and any array as asc asymmetric authorization binary both case cast ' +
    'check collate collation column concurrently constraint create cross current_catalog ' +
    'current_date current_role current_schema current_time current_timestamp current_user ' +
    'default deferrable desc distinct do else end except false fetch for foreign freeze from ' +
    'full grant group having ilike in initially inner intersect into is isnull join lateral ' +
    'leading left like limit localtime localtimestamp natural not notnull null offset on only ' +
    'or order outer overlaps placing primary references returning right select session_user ' +
    'similar some symmetric system_user table tablesample then to trailing true union unique ' +
    'user using variadic verbose when where window with'
  ).split(' ')
);

/** A name as PostgreSQL reads it back: plain when it can be, else in double quotes. */
export function postgresqlName(name: string): string {
  return /^[a-z_][a-z0-9_$]*$/.test(name) && !RESERVED.has(name)
    ? name
    : `"${name.replaceAll('"', '""')}"`;
}
