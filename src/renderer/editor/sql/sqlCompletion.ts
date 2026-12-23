/**
 * The SQL completion of a SQL draft, with ClickHouse's words and quoting. Pure: the controller
 * builds the
 * entries from what it already holds (the cached listings and the Browse relation's description),
 * and the editor ranks and cuts them per word. Nothing here reads the server, so a keystroke never
 * opens a connection.
 */
import { quoteClickhouseIdentifier } from '@shared/providers/clickhouse/clickhouseQuote';
import { quoteIdentifier } from '@shared/providers/postgresql/postgresqlDescription';

/**
 * What an entry names. Its default rank (`RANK`): a join and a column first, then a value, the
 * query's own names (an alias or a CTE), functions, relations, schemas, keywords last. An entry's
 * own `rank` wins over it.
 */
export type SqlCompletionKind =
  | 'column'
  | 'alias'
  | 'cte'
  | 'relation'
  | 'schema'
  | 'keyword'
  /** A function call, with its signature. */
  | 'function'
  /** A value, such as `true` or an enum's label. */
  | 'value'
  /** A relation with its ON text, inserted as a snippet. */
  | 'join';

export interface SqlCompletionEntry {
  /** The name as the catalog gives it, or the keyword. */
  label: string;
  /** What goes into the text: the keyword, or the name quoted when it must be. */
  insertText: string;
  kind: SqlCompletionKind;
  /** The relation's kind, a column's type: shown beside the label. */
  detail?: string;
  /** A column's relation (its alias when it has one) and its marks: `orders · PK`. */
  description?: string;
  /** The text the typed word is matched against, when it is not the label (`o.id` matches `id`). */
  filterText?: string;
  /** The rank of this entry, lower first; it wins over its kind's. */
  rank?: number;
  /** Monaco inserts `insertText` as a snippet: `${1:o}` marks a place to type. */
  snippet?: true;
  /** The long text of the details pane. */
  doc?: string;
}

/** A relation the draft names: `[schema.]name` (ClickHouse: `[database.]name`). */
export interface SqlRelationRef {
  schema?: string;
  name: string;
}

/** A column of a named relation, as its description gives it. */
export interface SqlColumnFacts {
  name: string;
  type: string;
  primaryKey?: boolean;
  foreignKey?: boolean;
  notNull?: boolean;
  /** An enum column's labels in their order: the values a string may hold. */
  values?: readonly string[];
  /** The default expression, as the server writes it. */
  default?: string;
  /** An INSERT may leave the column out: a default, or an identity by default. */
  hasDefault?: true;
  /** The role may not insert or update the column. */
  canInsert?: false;
  canUpdate?: false;
  /**
   * The role may insert or update the column but not read it (PostgreSQL): only INSERT's column
   * list and SET's targets offer it.
   */
  canSelect?: false;
  identity?: 'always' | 'by-default';
  /** A computed column (PostgreSQL GENERATED, ClickHouse MATERIALIZED or ALIAS): no INSERT. */
  generated?: true;
  /** ClickHouse: the column is in the sorting or the partition key. */
  tableKey?: true;
  comment?: string;
}

/**
 * A link from a relation to another one: a foreign key, or a line of the Database Map.
 * `columns` are this relation's, `otherColumns` the other's, in the same order.
 */
export interface SqlLink {
  columns: readonly string[];
  other: { schema: string; name: string };
  otherColumns: readonly string[];
  /** A foreign key; a map line the user confirmed; a map line the map only guesses (ClickHouse). */
  kind: 'foreign-key' | 'confirmed' | 'likely';
  /** The key's name, when two links join the same pair. */
  name?: string;
}

/** The entries of a draft, and whether a catalog page behind them holds more rows. */
export interface SqlCompletionSource {
  entries: readonly SqlCompletionEntry[];
  /** A listing has more rows than the cache gave: the list says that more exist. */
  incomplete: boolean;
  /** The character that quotes a name: PostgreSQL's `"` when absent, ClickHouse's backtick. */
  quote?: '"' | '`';
  /**
   * The columns of a relation the draft names, from its description, or undefined while it is not
   * loaded. A keystroke only reads memory.
   */
  columnsOf?(relation: SqlRelationRef): readonly SqlColumnFacts[] | undefined;
  /**
   * The columns a write names: `columnsOf`'s, with the ones the role may write but not read
   * (`canSelect: false`). Absent where every column the role writes is readable.
   */
  writeColumnsOf?(relation: SqlRelationRef): readonly SqlColumnFacts[] | undefined;
  /** The relations of a schema (ClickHouse: of a database), or undefined while not loaded. */
  relationsIn?(schema: string): readonly { name: string; detail?: string }[] | undefined;
  /** Load the columns of these relations and the relations of these schemas, once each. */
  load?(relations: readonly SqlRelationRef[], schemas?: readonly string[]): void;
  /**
   * The links of a loaded relation, both ways: its foreign keys, the keys of other loaded relations
   * to it, and the lines of a saved Database Map. Undefined while it is not loaded.
   */
  linksOf?(relation: SqlRelationRef): readonly SqlLink[] | undefined;
  /** The relation with its schema filled as the draft reads a name with none. */
  resolve?(relation: SqlRelationRef): { schema: string; name: string } | undefined;
  /** The comment of a loaded relation, for the hover; undefined when it has none. */
  commentOf?(relation: SqlRelationRef): string | undefined;
}

/** The most entries one completion list shows. */
export const SQL_COMPLETION_LIMIT = 100;

/**
 * PostgreSQL's reserved key words (the documentation's "SQL Key Words" appendix, the words
 * marked reserved, and those reserved but allowed as a function or type name): such a name is
 * quoted when it is inserted.
 */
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

/**
 * The keywords the list offers, upper case, as a user types them in a read. Functions (COUNT,
 * COALESCE, CURRENT_DATE) are entries of their own (`sqlFunctions.ts`).
 */
const SQL_KEYWORDS: readonly string[] = (
  'SELECT FROM WHERE AND OR NOT IN IS NULL AS ON JOIN INNER LEFT RIGHT FULL OUTER CROSS ' +
  'NATURAL USING GROUP BY ORDER HAVING LIMIT OFFSET FETCH FIRST NEXT ROWS ONLY DISTINCT ALL ' +
  'UNION INTERSECT EXCEPT WITH RECURSIVE CASE WHEN THEN ELSE END CAST LIKE ILIKE SIMILAR ' +
  'BETWEEN EXISTS ANY SOME ASC DESC NULLS LAST TRUE FALSE LATERAL WINDOW OVER PARTITION ' +
  'FILTER WITHIN VALUES TABLE EXPLAIN SHOW COLLATE INTERVAL DATE TIME TIMESTAMP ARRAY ROW'
).split(' ');

/**
 * A name as SQL text: bare when PostgreSQL folds nothing in it and it is no reserved word, and
 * quoted otherwise (mixed case, a space, a quote, a leading digit, a reserved word).
 */
export function sqlIdentifier(name: string): string {
  return /^[a-z_][a-z0-9_$]*$/.test(name) && !RESERVED.has(name) ? name : quoteIdentifier(name);
}

/** The keyword entries, built once. */
export const KEYWORD_ENTRIES: readonly SqlCompletionEntry[] = SQL_KEYWORDS.map((word) => ({
  label: word,
  insertText: word,
  kind: 'keyword'
}));

/**
 * ClickHouse's words in a read: its own clauses (PREWHERE, FINAL, SAMPLE, ARRAY JOIN, LIMIT
 * BY, WITH TOTALS, WITH FILL, GLOBAL IN, ASOF) and the common SQL ones. A read's own SETTINGS,
 * FORMAT and INTO OUTFILE are left out, because the app refuses them.
 */
export const CLICKHOUSE_KEYWORDS: readonly string[] = [
  ...(
    'SELECT FROM WHERE PREWHERE AND OR NOT IN GLOBAL IS NULL AS ON JOIN INNER LEFT RIGHT FULL ' +
    'OUTER CROSS ANY ALL ASOF SEMI ANTI USING GROUP BY ORDER HAVING LIMIT OFFSET DISTINCT FINAL ' +
    'SAMPLE UNION INTERSECT EXCEPT WITH CASE WHEN THEN ELSE END CAST LIKE ILIKE BETWEEN EXISTS ' +
    'ASC DESC NULLS FIRST LAST TRUE FALSE OVER PARTITION WINDOW QUALIFY INTERVAL ROLLUP CUBE ' +
    'EXPLAIN SHOW DESCRIBE'
  ).split(' '),
  'ARRAY JOIN',
  'LEFT ARRAY JOIN',
  'LIMIT BY',
  'WITH TOTALS',
  'WITH FILL',
  'GLOBAL IN',
  'ORDER BY',
  'GROUP BY'
];

export const CLICKHOUSE_KEYWORD_ENTRIES: readonly SqlCompletionEntry[] = CLICKHOUSE_KEYWORDS.map(
  (word) => ({ label: word, insertText: word, kind: 'keyword' })
);

/** ClickHouse's words that a bare name must not be: such a name goes in backticks. */
const CLICKHOUSE_RESERVED = new Set(
  CLICKHOUSE_KEYWORDS.filter((word) => /^[A-Z]+$/.test(word)).map((word) => word.toLowerCase())
);

/**
 * A ClickHouse name as SQL text: bare when it is a plain name (ClickHouse keeps its case) and no
 * keyword, and in backticks otherwise, as Browse writes it.
 */
export function clickhouseIdentifier(name: string): string {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !CLICKHOUSE_RESERVED.has(name.toLowerCase())
    ? name
    : quoteClickhouseIdentifier(name);
}

/** Entries for catalog names of one kind, each inserted as the engine's `identifier` gives it. */
export function nameEntries(
  kind: Exclude<SqlCompletionKind, 'keyword'>,
  names: readonly { name: string; detail?: string }[],
  identifier: (name: string) => string = sqlIdentifier
): SqlCompletionEntry[] {
  return names.map(({ name, detail }) => ({
    label: name,
    insertText: identifier(name),
    kind,
    ...(detail ? { detail } : {})
  }));
}

/** The last entry of a list that leaves names out. */
export const MORE_NAMES_LABEL = 'More names are not loaded';

/**
 * The span a completion replaces, as 1-based columns of its line, and whether the user typed an
 * opening quote before the word. Monaco's word holds no `"`, and the `sql`
 * language closes a typed quote at once, so `"Ord|"` takes the quote before the word and the
 * one after it into the span; the entry then goes in quoted, and keywords stay out.
 */
export function completionSpan(
  line: string,
  word: { startColumn: number; endColumn: number },
  quote: '"' | '`' = '"'
): { startColumn: number; endColumn: number; quoted: boolean } {
  const quoted = word.startColumn > 1 && line[word.startColumn - 2] === quote;
  if (!quoted) return { ...word, quoted };
  const closing = line[word.endColumn - 1] === quote;
  return {
    startColumn: word.startColumn - 1,
    endColumn: closing ? word.endColumn + 1 : word.endColumn,
    quoted
  };
}

/** A name inside quotes, whatever it is: the user asked for a quoted identifier. */
export function quotedEntry(entry: SqlCompletionEntry, quote: '"' | '`' = '"'): SqlCompletionEntry {
  const quoted = (name: string) =>
    quote === '`' ? quoteClickhouseIdentifier(name) : quoteIdentifier(name);
  // A shared column, `o.id` matched by `id`: each part quoted, never one name `"o.id"`.
  const column = entry.filterText;
  if (column !== undefined && entry.label.endsWith(`.${column}`)) {
    const owner = entry.label.slice(0, entry.label.length - column.length - 1);
    return { ...entry, insertText: `${quoted(owner)}.${quoted(column)}` };
  }
  return { ...entry, insertText: quoted(entry.label) };
}

const RANK: Record<SqlCompletionKind, number> = {
  join: 0,
  column: 0,
  value: 1,
  alias: 2,
  cte: 2,
  function: 3,
  relation: 4,
  schema: 5,
  keyword: 6
};

/** The kinds whose entries keep the order they come in: the scope's and the keys' order. */
const KEEPS_ORDER = new Set<SqlCompletionKind>(['column', 'join']);

/** An entry's rank: its own, else its kind's. */
const rankOf = (entry: SqlCompletionEntry): number => entry.rank ?? RANK[entry.kind];

/**
 * The list for the word before the caret: the entries whose label starts with it, case
 * insensitive, then those that only contain it; within each, columns, relations, schemas,
 * keywords, then by label. At most `SQL_COMPLETION_LIMIT`; `incomplete` when the cut or the
 * source left entries out.
 */
export function completionList(
  source: SqlCompletionSource,
  word: string,
  /** Columns and joins keep the order they come in (the caret's block first, each table's order). */
  ordered = false
): { entries: SqlCompletionEntry[]; incomplete: boolean } {
  const needle = word.toLowerCase();
  const scored: Array<{ entry: SqlCompletionEntry; prefix: boolean }> = [];
  for (const entry of source.entries) {
    const label = (entry.filterText ?? entry.label).toLowerCase();
    if (needle === '' || label.startsWith(needle)) scored.push({ entry, prefix: true });
    else if (label.includes(needle)) scored.push({ entry, prefix: false });
  }
  scored.sort(
    (a, b) =>
      Number(b.prefix) - Number(a.prefix) ||
      rankOf(a.entry) - rankOf(b.entry) ||
      (ordered && KEEPS_ORDER.has(a.entry.kind) ? 0 : a.entry.label.localeCompare(b.entry.label))
  );
  return {
    entries: scored.slice(0, SQL_COMPLETION_LIMIT).map((item) => item.entry),
    incomplete: source.incomplete || scored.length > SQL_COMPLETION_LIMIT
  };
}
