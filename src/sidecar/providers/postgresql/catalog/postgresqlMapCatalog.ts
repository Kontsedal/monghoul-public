/**
 * The catalog reads of a PostgreSQL Database Map: three bounded queries inside `readOnly`'s
 * transaction for the relations and columns, the foreign keys and the indexes, reading no user row.
 * A relation is a box when the role may read it and it is not a partition (a partitioned table is
 * one box, its partitions counted; a partition's inherited key is its parent's line). System
 * schemas stay out. A result's links also read each column's source (`readResultSources`) and the
 * one row a reference names (`readMapRow`), values bound as parameters.
 */
import { quoteIdentifier } from '@shared/providers/postgresql/postgresqlDescription';
import type pg from 'pg';
import {
  type CatalogRelation,
  MAP_CAPS,
  type MapCatalog
} from '../../../databaseMap/sql/postgresqlMap';
import {
  type LineCheck,
  type LineCheckCounts,
  type MapRelation,
  type RowColumn,
  RowReadDeniedError
} from '../../../databaseMap/sql/postgresqlMapRow';
import { identityTypes } from '../client/postgresqlDriver';
import { categoryOf } from '../contract/postgresqlResult';

const NOT_SYSTEM = (alias: string) =>
  `${alias}.nspname <> 'information_schema' AND ${alias}.nspname NOT LIKE 'pg\\_%'`;

const RELATIONS_SQL = `SELECT n.nspname::text AS schema, c.relname::text AS name,
  c.relkind::text AS relkind, c.reltuples::float8::text AS estimate,
  (SELECT count(*) FROM pg_catalog.pg_inherits i
     JOIN pg_catalog.pg_class pc ON pc.oid = i.inhrelid
     WHERE i.inhparent = c.oid AND pc.relispartition)::text AS partitions,
  (SELECT coalesce(json_agg(json_build_array(a.attname::text,
       pg_catalog.format_type(a.atttypid, a.atttypmod), a.attnotnull) ORDER BY a.attnum), '[]')::text
     FROM pg_catalog.pg_attribute a
     WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped) AS columns
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p', 'v', 'm') AND NOT c.relispartition AND ${NOT_SYSTEM('n')}
  AND has_schema_privilege(n.oid, 'USAGE')
  AND (has_table_privilege(c.oid, 'SELECT') OR has_any_column_privilege(c.oid, 'SELECT'))
ORDER BY n.nspname, c.relname
LIMIT $1`;

const ordered = (key: string, rel: string) => `(SELECT coalesce(json_agg(json_build_array(
       a.attname::text, pg_catalog.format_type(a.atttypid, a.atttypmod)) ORDER BY k.ord), '[]')::text
     FROM unnest(${key}) WITH ORDINALITY AS k(attnum, ord)
     JOIN pg_catalog.pg_attribute a ON a.attrelid = ${rel} AND a.attnum = k.attnum)`;

const FOREIGN_KEYS_SQL = `SELECT con.conname::text AS name,
  sn.nspname::text AS schema, sc.relname::text AS "table",
  tn.nspname::text AS target_schema, tc.relname::text AS target_table,
  ${ordered('con.conkey', 'con.conrelid')} AS columns,
  ${ordered('con.confkey', 'con.confrelid')} AS target_columns
FROM pg_catalog.pg_constraint con
JOIN pg_catalog.pg_class sc ON sc.oid = con.conrelid
JOIN pg_catalog.pg_namespace sn ON sn.oid = sc.relnamespace
JOIN pg_catalog.pg_class tc ON tc.oid = con.confrelid
JOIN pg_catalog.pg_namespace tn ON tn.oid = tc.relnamespace
WHERE con.contype = 'f' AND con.conparentid = 0 AND ${NOT_SYSTEM('sn')}
ORDER BY sn.nspname, sc.relname, con.conname
LIMIT $1`;

const INDEXES_SQL = `SELECT n.nspname::text AS schema, c.relname::text AS "table",
  ic.relname::text AS name, i.indisprimary::text AS "primary", i.indisunique::text AS "unique",
  (i.indpred IS NOT NULL OR 0 = ANY (i.indkey::int2[]))::text AS partial,
  (SELECT coalesce(json_agg(a.attname::text ORDER BY k.ord), '[]')::text
     FROM unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
     JOIN pg_catalog.pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
     WHERE k.ord <= i.indnkeyatts) AS columns
FROM pg_catalog.pg_index i
JOIN pg_catalog.pg_class c ON c.oid = i.indrelid
JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p', 'm') AND NOT c.relispartition AND ${NOT_SYSTEM('n')}
ORDER BY n.nspname, c.relname, ic.relname
LIMIT $1`;

type Row = Record<string, string | null>;

const KINDS: Record<string, CatalogRelation['kind']> = {
  r: 'table',
  p: 'partitioned-table',
  v: 'view',
  m: 'materialized-view'
};

const json = <T>(text: string | null | undefined): T => JSON.parse(text ?? '[]') as T;

async function bounded(client: pg.Client, sql: string, cap: number): Promise<[Row[], boolean]> {
  const { rows } = await client.query<Row>({ text: sql, values: [cap + 1] });
  return rows.length > cap ? [rows.slice(0, cap), true] : [rows, false];
}

/** The three reads, in the caller's metadata transaction. */
export async function readMapCatalog(
  client: pg.Client,
  caps: { relations: number; foreignKeys: number; indexes: number } = MAP_CAPS
): Promise<MapCatalog> {
  const [relationRows, relationsCut] = await bounded(client, RELATIONS_SQL, caps.relations);
  const [keyRows, keysCut] = await bounded(client, FOREIGN_KEYS_SQL, caps.foreignKeys);
  const [indexRows, indexesCut] = await bounded(client, INDEXES_SQL, caps.indexes);
  const pairs = (text: string | null | undefined) =>
    json<[string, string][]>(text).map(([name, type]) => ({ name, type }));
  return {
    relations: relationRows.map((row) => {
      const estimate = Number(row['estimate']);
      return {
        schema: row['schema'] ?? '',
        name: row['name'] ?? '',
        kind: KINDS[row['relkind'] ?? ''] ?? 'table',
        // PostgreSQL 14 and later write -1 for a table never analyzed.
        estimate: Number.isFinite(estimate) && estimate >= 0 ? estimate : null,
        partitions: Number(row['partitions'] ?? 0),
        columns: json<[string, string, boolean][]>(row['columns']).map(([name, type, notNull]) => ({
          name,
          type,
          notNull
        }))
      };
    }),
    foreignKeys: keyRows.map((row) => ({
      name: row['name'] ?? '',
      schema: row['schema'] ?? '',
      table: row['table'] ?? '',
      targetSchema: row['target_schema'] ?? '',
      targetTable: row['target_table'] ?? '',
      columns: pairs(row['columns']),
      targetColumns: pairs(row['target_columns'])
    })),
    indexes: indexRows.map((row) => ({
      schema: row['schema'] ?? '',
      table: row['table'] ?? '',
      name: row['name'] ?? '',
      primary: row['primary'] === 'true',
      unique: row['unique'] === 'true',
      partial: row['partial'] === 'true',
      columns: json<string[]>(row['columns'])
    })),
    capped: [
      ...(relationsCut ? (['relations'] as const) : []),
      ...(keysCut ? (['foreignKeys'] as const) : []),
      ...(indexesCut ? (['indexes'] as const) : [])
    ]
  };
}

/** PostgreSQL's `insufficient_privilege`. */
const INSUFFICIENT_PRIVILEGE = '42501';

const RESULT_SOURCES_SQL = `SELECT s.oid::text AS oid, s.att::text AS att, n.nspname::text AS schema,
  c.relname::text AS name, a.attname::text AS "column"
FROM unnest($1::oid[], $2::int2[]) AS s(oid, att)
JOIN pg_catalog.pg_class c ON c.oid = s.oid
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum = s.att AND NOT a.attisdropped`;

/** A result column's table column, by the OID and number the server sent. */
export interface ResultSource {
  relationOid: string;
  attributeNumber: number;
  schema: string;
  name: string;
  column: string;
}

/** The table and column of each pair; a pair the database no longer has is left out. */
export async function readResultSources(
  client: pg.Client,
  pairs: readonly { relationOid: string; attributeNumber: number }[]
): Promise<ResultSource[]> {
  if (pairs.length === 0) return [];
  const { rows } = await client.query<Row>({
    text: RESULT_SOURCES_SQL,
    values: [pairs.map((pair) => pair.relationOid), pairs.map((pair) => pair.attributeNumber)]
  });
  return rows.map((row) => ({
    relationOid: row['oid'] ?? '',
    attributeNumber: Number(row['att']),
    schema: row['schema'] ?? '',
    name: row['name'] ?? '',
    column: row['column'] ?? ''
  }));
}

/**
 * The first row of a relation whose columns equal the values: `SELECT *` with one bound parameter
 * for each column, so the server reads each value as its column's type. Every value stays the
 * server's text.
 */
export async function readMapRow(
  client: pg.Client,
  read: { relation: MapRelation; columns: readonly string[]; values: readonly string[] }
): Promise<{ columns: RowColumn[]; row: (string | null)[] | null }> {
  const where = read.columns
    .map((column, i) => `${quoteIdentifier(column)} = $${i + 1}`)
    .join(' AND ');
  let result: pg.QueryArrayResult<(string | null)[]>;
  try {
    result = await client.query<(string | null)[]>({
      text: `SELECT * FROM ${quoteIdentifier(read.relation.schema)}.${quoteIdentifier(
        read.relation.name
      )} WHERE ${where} LIMIT 1`,
      values: [...read.values],
      rowMode: 'array',
      types: identityTypes
    });
  } catch (error) {
    // `insufficient_privilege` here is the table's, not the connect's (`connectRefusal`).
    if ((error as { code?: unknown } | null)?.code === INSUFFICIENT_PRIVILEGE) {
      throw new RowReadDeniedError();
    }
    throw error;
  }
  return {
    columns: result.fields.map((field) => ({
      name: field.name,
      category: categoryOf(field.dataTypeID)
    })),
    row: result.rows[0] ?? null
  };
}

/**
 * One line's check: one statement, the identifiers quoted and no value in its text. It reads at
 * most `rows` rows of the source, takes at most `values` distinct values of the column from them,
 * and looks each one up in the target's key. The caller's metadata transaction is read-only and
 * has the statement limit.
 */
export async function checkLine(
  client: pg.Client,
  line: LineCheck,
  limits: { rows: number; values: number }
): Promise<LineCheckCounts> {
  const q = quoteIdentifier;
  const source = `${q(line.source.schema)}.${q(line.source.name)}`;
  const target = `${q(line.target.schema)}.${q(line.target.name)}`;
  const on = line.sameFamily
    ? `t.${q(line.targetColumn)} = d.v`
    : `t.${q(line.targetColumn)}::text = d.v::text`;
  const text = `WITH r AS MATERIALIZED (SELECT s.${q(line.column)} AS v FROM ${source} s LIMIT $1),
d AS (SELECT DISTINCT v FROM r WHERE v IS NOT NULL LIMIT $2)
SELECT (SELECT count(*) FROM r)::text AS sampled,
  (SELECT count(v) FROM r)::text AS present,
  (SELECT count(*) FROM d)::text AS tested,
  (SELECT count(*) FROM d WHERE EXISTS (SELECT 1 FROM ${target} t WHERE ${on}))::text AS matched`;
  let rows: Row[];
  try {
    ({ rows } = await client.query<Row>({ text, values: [limits.rows, limits.values] }));
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === INSUFFICIENT_PRIVILEGE) {
      throw new RowReadDeniedError();
    }
    throw error;
  }
  const row = rows[0] ?? {};
  return {
    sampled: Number(row['sampled'] ?? 0),
    present: Number(row['present'] ?? 0),
    tested: Number(row['tested'] ?? 0),
    matched: Number(row['matched'] ?? 0)
  };
}
