/**
 * PostgreSQL's facts of a Generate Data run: what generation reads beside the
 * import's `describe`. The writer runs `readGenerationFacts` on a metadata client, so every read
 * is in one read-only transaction with `search_path` pinned to `pg_catalog, pg_temp`.
 *
 * - The types: each attribute's `format_type` with the hints the text does not hold: an enum's
 *   labels (up to 500, as the grid's editor), a domain's base type, an array element's own hints.
 * - The unique key sets: every unique index with no expression (the primary key's and a unique
 *   constraint's included). A partial unique index counts too: stricter, and it always holds.
 * - The foreign keys (`contype = 'f'`): the columns in key order, the parent and its columns, and
 *   up to `sampleRows` parent key rows with no NULL, as the server's text. A parent the user may not
 *   read (SELECT on its key columns, USAGE on its schema) is not read and carries the privilege
 *   text; generation then writes NULL into a nullable key, or the review refuses.
 * - The CHECK count (`contype = 'c'`), which the review shows.
 * - The maximum of each unique number, date and timestamp column that the user may read: a count
 *   up starts past it. A timestamp's maximum is ISO text in UTC.
 */
import { quoteIdentifier } from '@shared/providers/postgresql/postgresqlDescription';
import {
  parentPrivilegeText,
  type SqlGenerateForeignKey,
  type SqlGenerationFacts
} from '@shared/providers/sql/sqlGenerate';
import {
  NUMBER_KINDS,
  type PgTypeHints,
  parsePostgresqlType,
  type SqlValueType
} from '@shared/providers/sql/sqlGenerateTypes';
import { IMPORT_TABLE_GONE_TEXT } from '@shared/providers/sql/sqlTableImport';
import pg from 'pg';

/** The most enum labels a type sends, as the grid's editor; a larger enum sends none. */
const ENUM_LABELS_MAX = 500;

export interface GenerateTypeRow {
  name: string;
  type: string;
  typtype: string;
  typcategory: string;
  base_type: string | null;
  enum_labels: string[] | null;
  element_typtype: string | null;
  element_typcategory: string | null;
  element_base_type: string | null;
  element_enum_labels: string[] | null;
  /** The user may read the column (its maximum). */
  can_select: boolean;
}

export interface GenerateForeignKeyRow {
  name: string;
  columns: string[];
  parent_oid: string;
  parent_schema: string;
  parent_name: string;
  parent_columns: string[];
  /** SELECT on the parent's key columns and USAGE on its schema. */
  can_select: boolean;
}

const labelsOf = (labels: string[] | null) =>
  labels && labels.length <= ENUM_LABELS_MAX ? { enumLabels: labels } : {};

/** The hints of one attribute's type, its array element's included. */
function hintsOf(row: GenerateTypeRow): PgTypeHints {
  const element: PgTypeHints | undefined =
    row.element_typtype === null
      ? undefined
      : {
          typtype: row.element_typtype,
          ...(row.element_typcategory === null ? {} : { typcategory: row.element_typcategory }),
          ...(row.element_base_type === null ? {} : { baseType: row.element_base_type }),
          ...labelsOf(row.element_enum_labels)
        };
  return {
    typtype: row.typtype,
    typcategory: row.typcategory,
    ...(row.base_type === null ? {} : { baseType: row.base_type }),
    ...labelsOf(row.enum_labels),
    ...(element ? { element } : {})
  };
}

/** Each attribute's parsed type. */
export function typesOfRows(rows: readonly GenerateTypeRow[]): Record<string, SqlValueType> {
  return Object.fromEntries(
    rows.map((row) => [row.name, parsePostgresqlType(row.type, hintsOf(row))])
  );
}

/** The foreign keys with their samples; a parent the user may not read carries the text. */
export function foreignKeysOfRows(
  rows: readonly GenerateForeignKeyRow[],
  samples: ReadonlyMap<string, (string | null)[][]>
): SqlGenerateForeignKey[] {
  return rows.map((row) => {
    const parent = { schema: row.parent_schema, name: row.parent_name };
    return {
      name: row.name,
      columns: row.columns,
      parent,
      parentColumns: row.parent_columns,
      sample: row.can_select ? (samples.get(row.name) ?? []) : [],
      refusal: row.can_select ? null : parentPrivilegeText(parent)
    };
  });
}

/** The kinds a count up or a date step reads the maximum of. */
const STEPPED_KINDS = new Set([...NUMBER_KINDS, 'date', 'timestamp']);

/**
 * The text of a column's maximum, as the generator reads it: a number as text (money through
 * numeric, which drops its sign and commas), a date as `YYYY-MM-DD`, a timestamp as ISO in UTC.
 * Null for a kind that has no maximum.
 */
export function maximumExpression(name: string, type: SqlValueType): string | null {
  if (!STEPPED_KINDS.has(type.kind)) return null;
  const column = quoteIdentifier(name);
  if (type.kind === 'money')
    return `pg_catalog.max(${column})::pg_catalog.numeric::pg_catalog.text`;
  if (type.kind === 'timestamp') {
    const utc = type.zone
      ? `pg_catalog.max(${column}) AT TIME ZONE 'UTC'`
      : `pg_catalog.max(${column})`;
    return `pg_catalog.to_char(${utc}, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
  }
  return `pg_catalog.max(${column})::pg_catalog.text`;
}

const TYPES_SQL = `SELECT a.attname AS name, pg_catalog.format_type(a.atttypid, a.atttypmod) AS type,
  t.typtype::text AS typtype, t.typcategory::text AS typcategory,
  CASE WHEN t.typtype = 'd' THEN pg_catalog.format_type(t.typbasetype, t.typtypmod) END AS base_type,
  CASE WHEN t.typtype = 'e' THEN ARRAY(SELECT e.enumlabel::text FROM pg_catalog.pg_enum e
    WHERE e.enumtypid = t.oid ORDER BY e.enumsortorder) END AS enum_labels,
  et.typtype::text AS element_typtype, et.typcategory::text AS element_typcategory,
  CASE WHEN et.typtype = 'd' THEN pg_catalog.format_type(et.typbasetype, et.typtypmod)
    END AS element_base_type,
  CASE WHEN et.typtype = 'e' THEN ARRAY(SELECT e.enumlabel::text FROM pg_catalog.pg_enum e
    WHERE e.enumtypid = et.oid ORDER BY e.enumsortorder) END AS element_enum_labels,
  pg_catalog.has_column_privilege(a.attrelid, a.attnum, 'SELECT') AS can_select
FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
LEFT JOIN pg_catalog.pg_type et ON et.oid = t.typelem AND t.typcategory = 'A'
WHERE a.attrelid = $1::pg_catalog.oid AND a.attnum > 0 AND NOT a.attisdropped
ORDER BY a.attnum`;

/** The key columns of every unique index with no expression, in key order. */
const UNIQUE_SQL = `SELECT ARRAY(SELECT a.attname::text
    FROM pg_catalog.unnest(i.indkey::pg_catalog.int2[]) WITH ORDINALITY k(attnum, ord)
    JOIN pg_catalog.pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
    WHERE k.ord <= i.indnkeyatts ORDER BY k.ord) AS columns
FROM pg_catalog.pg_index i
WHERE i.indrelid = $1::pg_catalog.oid AND i.indisunique AND i.indexprs IS NULL
ORDER BY i.indexrelid`;

const FOREIGN_KEYS_SQL = `SELECT con.conname::text AS name,
  ARRAY(SELECT a.attname::text FROM pg_catalog.unnest(con.conkey) WITH ORDINALITY k(attnum, ord)
    JOIN pg_catalog.pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
    ORDER BY k.ord) AS columns,
  pc.oid::text AS parent_oid, pn.nspname::text AS parent_schema, pc.relname::text AS parent_name,
  ARRAY(SELECT a.attname::text FROM pg_catalog.unnest(con.confkey) WITH ORDINALITY k(attnum, ord)
    JOIN pg_catalog.pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum
    ORDER BY k.ord) AS parent_columns,
  pg_catalog.has_schema_privilege(pn.oid, 'USAGE') AND (SELECT pg_catalog.bool_and(
    pg_catalog.has_column_privilege(con.confrelid, k.attnum, 'SELECT'))
    FROM pg_catalog.unnest(con.confkey) k(attnum)) AS can_select
FROM pg_catalog.pg_constraint con
JOIN pg_catalog.pg_class pc ON pc.oid = con.confrelid
JOIN pg_catalog.pg_namespace pn ON pn.oid = pc.relnamespace
WHERE con.conrelid = $1::pg_catalog.oid AND con.contype = 'f'
ORDER BY con.conname`;

const CHECK_COUNT_SQL = `SELECT pg_catalog.count(*)::int AS count FROM pg_catalog.pg_constraint
WHERE conrelid = $1::pg_catalog.oid AND contype = 'c'`;

/**
 * The driver's own parsers for these catalog queries: the metadata client keeps every value as the
 * server's text, and a boolean `f` would read as true (as `readEditCatalog` does).
 */
const PARSED = { getTypeParser: pg.types.getTypeParser } as pg.CustomTypesConfig;

function parsedQuery<R extends pg.QueryResultRow>(
  client: pg.Client,
  text: string,
  values: unknown[]
): Promise<pg.QueryResult<R>> {
  return client.query<R>({ text, values, types: PARSED });
}

const tableOf = (schema: string, name: string) =>
  `${quoteIdentifier(schema)}.${quoteIdentifier(name)}`;

/** Up to `limit` key rows of a parent with no NULL, each value as the server's text. */
async function parentSample(
  client: pg.Client,
  key: GenerateForeignKeyRow,
  limit: number
): Promise<(string | null)[][]> {
  if (limit <= 0) return [];
  const columns = key.parent_columns.map(quoteIdentifier);
  const sql = `SELECT ${columns.map((c) => `${c}::pg_catalog.text`).join(', ')}
FROM ${tableOf(key.parent_schema, key.parent_name)}
WHERE ${columns.map((c) => `${c} IS NOT NULL`).join(' AND ')}
LIMIT ${Math.trunc(limit)}`;
  const result = await client.query<(string | null)[]>({ text: sql, rowMode: 'array' });
  return result.rows.map((row) => row.map((value) => (value === null ? null : String(value))));
}

/** The generation facts of `relation`, read on `client`. */
export async function readGenerationFacts(
  client: pg.Client,
  relation: { oid: string; schema: string; name: string },
  options: { sampleRows: number }
): Promise<SqlGenerationFacts> {
  const typeRows = (await parsedQuery<GenerateTypeRow>(client, TYPES_SQL, [relation.oid])).rows;
  if (typeRows.length === 0) throw new Error(IMPORT_TABLE_GONE_TEXT);
  const types = typesOfRows(typeRows);
  const uniqueKeys = (
    await parsedQuery<{ columns: string[] }>(client, UNIQUE_SQL, [relation.oid])
  ).rows.map((row) => row.columns);
  const keyRows = (
    await parsedQuery<GenerateForeignKeyRow>(client, FOREIGN_KEYS_SQL, [relation.oid])
  ).rows;
  const samples = new Map<string, (string | null)[][]>();
  for (const key of keyRows) {
    if (key.can_select) samples.set(key.name, await parentSample(client, key, options.sampleRows));
  }
  const checkCount =
    (await parsedQuery<{ count: number }>(client, CHECK_COUNT_SQL, [relation.oid])).rows[0]
      ?.count ?? 0;
  const readable = new Set(typeRows.filter((row) => row.can_select).map((row) => row.name));
  const stepped = [...new Set(uniqueKeys.flat())].flatMap((name) => {
    const type = types[name];
    const expression = type && readable.has(name) ? maximumExpression(name, type) : null;
    return expression === null ? [] : [{ name, expression }];
  });
  const maxima: Record<string, string | null> = {};
  if (stepped.length > 0) {
    // Each max() of an indexed column is an index read; one statement reads them all.
    const sql = `SELECT ${stepped.map((s) => s.expression).join(', ')} FROM ${tableOf(relation.schema, relation.name)}`;
    const row = (await client.query<(string | null)[]>({ text: sql, rowMode: 'array' })).rows[0];
    stepped.forEach((s, at) => {
      const value = row?.[at];
      maxima[s.name] = value === null || value === undefined ? null : String(value);
    });
  }
  return {
    types,
    uniqueKeys,
    foreignKeys: foreignKeysOfRows(keyRows, samples),
    checkCount,
    maxima
  };
}
