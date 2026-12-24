/**
 * The PostgreSQL catalog's SQL.
 *
 * Every statement is fixed text with bound parameters: a schema name, a native kind array that
 * the server builds from the validated kinds, the page boundary and the limit. Each one reads in
 * the order of the name's UTF-8 bytes, then the kind, then the OID, and starts after the
 * boundary, so the listing's order is the same in every source and a merge of sources keeps it
 * (keyset paging). `convert_to(name, 'UTF8')` gives the byte order of `COLLATE "C"` on a UTF-8
 * database, and the same order on a database of another encoding.
 * No statement counts rows, calls a user routine or reads a sequence's value.
 */
import type pg from 'pg';
import type { CatalogBoundary } from '../../catalog/catalogTokens';

/**
 * A row the listing merges: the order fields, and the fields its item needs. The metadata client
 * reads every value as text, so each statement casts what it returns to text: a boolean is `true`
 * or `false`, and the input types are JSON text.
 */
export interface CatalogRow {
  oid: string;
  name: string;
  /** The catalog kind (`table`, `function`, ...), or `database` and `schema` for those levels. */
  kind: string;
  /** `relkind` for a relation, `typtype` for a type. */
  native?: string;
  estimatedRows?: string | null;
  canSelectTable?: string;
  signature?: string;
  /** JSON text: `[[schema, name], ...]` in `proargtypes` order. */
  inputTypes?: string;
}

/**
 * The boundary as SQL text: after `(name, kind, oid)` in C order. `$b` is the first of the three
 * boundary parameters; a NULL name means the first page.
 */
const after = (b: number) => `($${b}::text IS NULL
    OR convert_to(s.name, 'UTF8') > convert_to($${b}::text, 'UTF8')
    OR (s.name = $${b}::text AND (s.kind COLLATE "C" > $${b + 1}::text COLLATE "C"
      OR (s.kind = $${b + 1}::text AND s.oid > $${b + 2}::oid))))`;

const ORDER = `ORDER BY convert_to(s.name, 'UTF8'), s.kind COLLATE "C", s.oid`;

const boundaryParams = (boundary: CatalogBoundary | null) =>
  boundary ? [boundary.name, boundary.kind, boundary.oid] : [null, null, null];

/**
 * The schema a schema listing names, and whether the role has USAGE on it: no
 * row means it does not exist. A listing of a missing or a denied schema is refused, not empty.
 */
export const SCHEMA_ACCESS_SQL = `SELECT pg_catalog.has_schema_privilege(n.oid, 'USAGE')::text AS usable
FROM pg_catalog.pg_namespace n
WHERE n.nspname = $1`;

/** The databases the role may connect to, on the profile's database. */
export const DATABASES_SQL = `SELECT s.oid::text AS oid, s.name, s.kind
FROM (
  SELECT d.oid, d.datname::text AS name, 'database'::text AS kind
  FROM pg_catalog.pg_database d
  WHERE d.datallowconn AND NOT d.datistemplate
    AND pg_catalog.has_database_privilege(d.oid, 'CONNECT')
) s
WHERE ${after(1)}
${ORDER}
LIMIT $4`;

/** The schemas the role has USAGE on; `information_schema` and `pg_` names only with `$1`. */
const SCHEMAS_SQL = `SELECT s.oid::text AS oid, s.name, s.kind
FROM (
  SELECT n.oid, n.nspname::text AS name, 'schema'::text AS kind
  FROM pg_catalog.pg_namespace n
  WHERE pg_catalog.has_schema_privilege(n.oid, 'USAGE')
    AND ($1::boolean OR NOT (n.nspname = 'information_schema' OR left(n.nspname, 3) = 'pg_'))
) s
WHERE ${after(2)}
${ORDER}
LIMIT $5`;

/** Tables, views, materialized views and foreign tables the role can read some of. */
export const RELATIONS_SQL = `SELECT s.oid::text AS oid, s.name, s.kind, s.native,
  s.estimated_rows AS "estimatedRows", s.can_select_table AS "canSelectTable"
FROM (
  SELECT c.oid, c.relname::text AS name,
    CASE c.relkind WHEN 'r' THEN 'table' WHEN 'p' THEN 'table' WHEN 'v' THEN 'view'
      WHEN 'm' THEN 'materialized-view' ELSE 'foreign-table' END AS kind,
    c.relkind::text AS native,
    CASE WHEN c.relkind IN ('r', 'm') AND c.reltuples >= 0 THEN c.reltuples::text END
      AS estimated_rows,
    pg_catalog.has_table_privilege(c.oid, 'SELECT')::text AS can_select_table
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = $1
    AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
    AND c.relkind = ANY($2::"char"[])
    AND (pg_catalog.has_table_privilege(c.oid, 'SELECT')
      OR pg_catalog.has_any_column_privilege(c.oid, 'SELECT'))
) s
WHERE ${after(3)}
${ORDER}
LIMIT $6`;

/** Sequences the role has USAGE, SELECT or UPDATE on, in a schema it has USAGE on. */
export const SEQUENCES_SQL = `SELECT s.oid::text AS oid, s.name, s.kind
FROM (
  SELECT c.oid, c.relname::text AS name, 'sequence'::text AS kind
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = $1
    AND c.relkind = 'S'
    AND pg_catalog.has_schema_privilege(n.oid, 'USAGE')
    -- The CASE keeps the check off other relations: the planner may test it before relkind,
    -- and the function raises an error for a relation that is not a sequence.
    AND CASE WHEN c.relkind = 'S'
      THEN pg_catalog.has_sequence_privilege(c.oid, 'USAGE,SELECT,UPDATE') ELSE false END
) s
WHERE ${after(2)}
${ORDER}
LIMIT $5`;

/**
 * Functions and procedures the role may execute. The input types come from `proargtypes` in
 * order, by namespace and name. It holds no OUT parameter, of a procedure either.
 * Aggregates and window functions are left out.
 */
export const ROUTINES_SQL = `SELECT s.oid::text AS oid, s.name, s.kind, s.signature,
  s.input_types AS "inputTypes"
FROM (
  SELECT p.oid, p.proname::text AS name,
    CASE p.prokind WHEN 'f' THEN 'function' ELSE 'procedure' END AS kind,
    pg_catalog.pg_get_function_identity_arguments(p.oid) AS signature,
    (SELECT COALESCE(json_agg(json_build_array(tn.nspname::text, t.typname::text)
        ORDER BY a.ord), '[]'::json)::text
      FROM unnest(p.proargtypes::oid[]) WITH ORDINALITY AS a(typ, ord)
      JOIN pg_catalog.pg_type t ON t.oid = a.typ
      JOIN pg_catalog.pg_namespace tn ON tn.oid = t.typnamespace) AS input_types
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = $1
    AND p.prokind = ANY($2::"char"[])
    AND pg_catalog.has_schema_privilege(n.oid, 'USAGE')
    AND pg_catalog.has_function_privilege(p.oid, 'EXECUTE')
) s
WHERE ${after(3)}
${ORDER}
LIMIT $6`;

/** Enum, domain and standalone composite types the role has USAGE on. */
export const TYPES_SQL = `SELECT s.oid::text AS oid, s.name, s.kind, s.native
FROM (
  SELECT t.oid, t.typname::text AS name, 'type'::text AS kind, t.typtype::text AS native
  FROM pg_catalog.pg_type t
  JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
  LEFT JOIN pg_catalog.pg_class c ON c.oid = t.typrelid
  WHERE n.nspname = $1
    AND pg_catalog.has_schema_privilege(n.oid, 'USAGE')
    AND pg_catalog.has_type_privilege(t.oid, 'USAGE')
    AND (t.typtype IN ('e', 'd') OR (t.typtype = 'c' AND c.relkind = 'c'))
) s
WHERE ${after(2)}
${ORDER}
LIMIT $5`;

/** The relation kinds and their `relkind` letters. */
const RELKINDS: Record<string, string[]> = {
  table: ['r', 'p'],
  view: ['v'],
  'materialized-view': ['m'],
  'foreign-table': ['f']
};

/** One source of a schema listing: the kinds it reads and how it reads them. */
export interface CatalogSource {
  kinds: readonly string[];
  read(
    client: pg.Client,
    schema: string,
    boundary: CatalogBoundary | null,
    limit: number
  ): Promise<CatalogRow[]>;
}

const rowsOf = async (client: pg.Client, text: string, values: unknown[]) =>
  (await client.query<CatalogRow>({ text, values })).rows;

/** The sources of a schema listing, one per catalog family that a requested kind needs. */
export function schemaSources(kinds: readonly string[]): CatalogSource[] {
  const sources: CatalogSource[] = [];
  const relationKinds = kinds.filter((kind) => kind in RELKINDS);
  if (relationKinds.length > 0) {
    const relkinds = relationKinds.flatMap((kind) => RELKINDS[kind] ?? []);
    sources.push({
      kinds: relationKinds,
      read: (client, schema, boundary, limit) =>
        rowsOf(client, RELATIONS_SQL, [schema, relkinds, ...boundaryParams(boundary), limit])
    });
  }
  if (kinds.includes('sequence')) {
    sources.push({
      kinds: ['sequence'],
      read: (client, schema, boundary, limit) =>
        rowsOf(client, SEQUENCES_SQL, [schema, ...boundaryParams(boundary), limit])
    });
  }
  const routineKinds = kinds.filter((kind) => kind === 'function' || kind === 'procedure');
  if (routineKinds.length > 0) {
    const prokinds = routineKinds.map((kind) => (kind === 'function' ? 'f' : 'p'));
    sources.push({
      kinds: routineKinds,
      read: (client, schema, boundary, limit) =>
        rowsOf(client, ROUTINES_SQL, [schema, prokinds, ...boundaryParams(boundary), limit])
    });
  }
  if (kinds.includes('type')) {
    sources.push({
      kinds: ['type'],
      read: (client, schema, boundary, limit) =>
        rowsOf(client, TYPES_SQL, [schema, ...boundaryParams(boundary), limit])
    });
  }
  return sources;
}

export const readDatabases = (client: pg.Client, boundary: CatalogBoundary | null, limit: number) =>
  rowsOf(client, DATABASES_SQL, [...boundaryParams(boundary), limit]);

export const readSchemas = (
  client: pg.Client,
  showSystem: boolean,
  boundary: CatalogBoundary | null,
  limit: number
) => rowsOf(client, SCHEMAS_SQL, [showSystem, ...boundaryParams(boundary), limit]);

/**
 * The listing's order in JavaScript: the name's UTF-8 bytes (PostgreSQL's C collation on a UTF-8
 * database), then the kind, then the OID as a number.
 */
export function compareRows(a: CatalogBoundary, b: CatalogBoundary): number {
  const byName = Buffer.compare(Buffer.from(a.name, 'utf8'), Buffer.from(b.name, 'utf8'));
  if (byName !== 0) return byName;
  if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
  return Number(a.oid) - Number(b.oid);
}

/** `usable` for an existing schema, `denied` without USAGE, `missing` for no such schema. */
export async function schemaAccess(
  client: pg.Client,
  schema: string
): Promise<'usable' | 'denied' | 'missing'> {
  const { rows } = await client.query<{ usable: string }>({
    text: SCHEMA_ACCESS_SQL,
    values: [schema]
  });
  const row = rows[0];
  if (!row) return 'missing';
  return row.usable === 'true' ? 'usable' : 'denied';
}
