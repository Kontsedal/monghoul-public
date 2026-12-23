/**
 * The catalog facts of a relation's CREATE text, read on the metadata client
 * inside its read-only transaction, as `describeResource` reads (so `search_path` is `pg_catalog`
 * and every name the server prints is qualified). The text is `buildPostgresqlDdl`'s, cut at the
 * definition cap. The lookup and its refusals are describe's: a schema the role cannot use, a
 * relation that is gone, a relation the role cannot read.
 */
import {
  buildPostgresqlDdl,
  type PostgresqlDdlFacts
} from '@shared/providers/postgresql/postgresqlDdl';
import type { PostgresqlObjectLocator } from '@shared/providers/postgresql/postgresqlDescription';
import type pg from 'pg';
import { CatalogParentError } from '../../providerUnavailable';
import { schemaAccess } from './postgresqlCatalogSql';
import { capDefinition, definitionOf, RELKINDS } from './postgresqlDescribe';

type Row = Record<string, string | null>;
export type RelationLocator = PostgresqlObjectLocator<
  'table' | 'view' | 'materialized-view' | 'foreign-table'
>;

/** The CREATE text of a relation, and whether it was cut. */
export interface PostgresqlRelationDdl {
  text: string;
  truncated: boolean;
}

const HEADER_SQL = `SELECT c.oid::text AS oid, c.relpersistence::text AS persistence,
  (has_table_privilege(c.oid, 'SELECT') OR has_any_column_privilege(c.oid, 'SELECT'))::text
    AS readable,
  CASE WHEN c.relkind = 'p' THEN pg_get_partkeydef(c.oid) END AS partition_key,
  CASE WHEN c.relispartition THEN pg_get_expr(c.relpartbound, c.oid) END AS partition_bound,
  array_to_string(c.reloptions, ', ') AS options,
  (SELECT quote_ident(pn.nspname) || '.' || quote_ident(pc.relname)
     FROM pg_inherits i JOIN pg_class pc ON pc.oid = i.inhparent
     JOIN pg_namespace pn ON pn.oid = pc.relnamespace
    WHERE i.inhrelid = c.oid AND c.relispartition) AS partition_parent,
  (SELECT coalesce(json_agg(quote_ident(pn.nspname) || '.' || quote_ident(pc.relname)
       ORDER BY i.inhseqno), '[]')::text
     FROM pg_inherits i JOIN pg_class pc ON pc.oid = i.inhparent
     JOIN pg_namespace pn ON pn.oid = pc.relnamespace
    WHERE i.inhrelid = c.oid AND NOT c.relispartition) AS inherits,
  quote_literal(obj_description(c.oid, 'pg_class')) AS comment,
  fs.srvname::text AS foreign_server,
  (SELECT string_agg(format('%I %L', o.option_name, o.option_value), ', ')
     FROM pg_options_to_table(ft.ftoptions) o) AS foreign_options,
  CASE WHEN c.relkind = 'm' THEN c.relispopulated::text END AS populated
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_foreign_table ft ON ft.ftrelid = c.oid
LEFT JOIN pg_foreign_server fs ON fs.oid = ft.ftserver
WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind = ANY($3::"char"[])`;

const COLUMNS_SQL = `SELECT a.attname::text AS name, format_type(a.atttypid, a.atttypmod) AS type,
  a.attnotnull::text AS not_null, a.attislocal::text AS is_local,
  a.attidentity::text AS identity, a.attgenerated::text AS generated,
  pg_get_expr(d.adbin, d.adrelid) AS expression,
  CASE WHEN a.attcollation <> t.typcollation AND a.attcollation <> 0 THEN
    (SELECT quote_ident(cn.nspname) || '.' || quote_ident(co.collname)
       FROM pg_collation co JOIN pg_namespace cn ON cn.oid = co.collnamespace
      WHERE co.oid = a.attcollation) END AS collation,
  quote_literal(col_description(a.attrelid, a.attnum)) AS comment
FROM pg_attribute a
JOIN pg_type t ON t.oid = a.atttypid
LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
WHERE a.attrelid = $1::oid AND a.attnum > 0 AND NOT a.attisdropped
ORDER BY a.attnum`;

const CONSTRAINTS_SQL = `SELECT con.conname::text AS name, pg_get_constraintdef(con.oid) AS definition,
  con.convalidated::text AS validated
FROM pg_constraint con
WHERE con.conrelid = $1::oid AND con.conislocal AND con.contype IN ('p', 'u', 'f', 'c', 'x')
ORDER BY CASE con.contype WHEN 'p' THEN 0 WHEN 'u' THEN 1 WHEN 'c' THEN 2 WHEN 'x' THEN 3 ELSE 4 END,
  con.conname`;

const INDEXES_SQL = `SELECT ic.relname::text AS name, pg_get_indexdef(i.indexrelid) AS definition,
  (NOT i.indisvalid)::text AS invalid,
  quote_literal(obj_description(i.indexrelid, 'pg_class')) AS comment
FROM pg_index i JOIN pg_class ic ON ic.oid = i.indexrelid
WHERE i.indrelid = $1::oid
  AND NOT EXISTS (SELECT 1 FROM pg_constraint k
    WHERE k.conindid = i.indexrelid AND k.conrelid = i.indrelid AND k.contype IN ('p', 'u', 'x'))
  AND NOT EXISTS (SELECT 1 FROM pg_inherits h WHERE h.inhrelid = i.indexrelid)
ORDER BY ic.relname`;

const rows = async (client: pg.Client, text: string, values: unknown[]) =>
  (await client.query<Row>({ text, values })).rows;

const flag = (value: string | null | undefined) => value === 'true';

/** The CREATE text of a table, a view, a materialized view or a foreign table. */
export async function readRelationDdl(
  client: pg.Client,
  locator: RelationLocator
): Promise<PostgresqlRelationDdl> {
  const access = await schemaAccess(client, locator.schema);
  if (access !== 'usable') throw new CatalogParentError(access, 'schema');
  const [head] = await rows(client, HEADER_SQL, [
    locator.schema,
    locator.name,
    RELKINDS[locator.kind] ?? []
  ]);
  if (!head) throw new CatalogParentError('missing', 'object');
  if (!flag(head['readable'])) throw new CatalogParentError('denied', 'object');
  const oid = head['oid'] ?? '0';
  const isView = locator.kind === 'view' || locator.kind === 'materialized-view';
  const definition = isView
    ? await definitionOf(client, 'pg_get_viewdef($1::oid, true)', oid)
    : null;
  // No body, no CREATE text: the copy says why.
  if (definition?.state === 'unavailable') {
    throw new Error(`The view's definition is unavailable: ${definition.reason}`);
  }
  const facts: PostgresqlDdlFacts = {
    kind: locator.kind,
    schema: locator.schema,
    name: locator.name,
    persistence:
      head['persistence'] === 'u'
        ? 'unlogged'
        : head['persistence'] === 't'
          ? 'temporary'
          : 'permanent',
    partitionKey: head['partition_key'] ?? null,
    partitionOf:
      head['partition_parent'] && head['partition_bound']
        ? { parent: head['partition_parent'], bound: head['partition_bound'] }
        : null,
    inherits: JSON.parse(head['inherits'] ?? '[]') as string[],
    options: head['options'] || null,
    columns: (await rows(client, COLUMNS_SQL, [oid])).map((row) => ({
      name: row['name'] ?? '',
      type: row['type'] ?? '',
      notNull: flag(row['not_null']),
      local: flag(row['is_local']),
      identity: row['identity'] === 'a' ? 'always' : row['identity'] === 'd' ? 'by-default' : null,
      generated: row['generated'] === 's' ? 'stored' : row['generated'] === 'v' ? 'virtual' : null,
      expression: row['expression'] ?? null,
      collation: row['collation'] ?? null,
      comment: row['comment'] ?? null
    })),
    constraints: isView
      ? []
      : (await rows(client, CONSTRAINTS_SQL, [oid])).map((row) => ({
          name: row['name'] ?? '',
          definition: row['definition'] ?? '',
          validated: flag(row['validated'])
        })),
    indexes: (await rows(client, INDEXES_SQL, [oid])).map((row) => ({
      name: row['name'] ?? '',
      definition: row['definition'] ?? '',
      invalid: flag(row['invalid']),
      comment: row['comment'] ?? null
    })),
    comment: head['comment'] ?? null,
    definition: definition?.state === 'available' ? definition.text : null,
    populated: head['populated'] === null ? null : flag(head['populated']),
    foreign: head['foreign_server']
      ? { server: head['foreign_server'], options: head['foreign_options'] ?? null }
      : null
  };
  // A view's body cut at the cap makes the text cut too.
  const cut = definition?.state === 'available' && definition.truncated;
  const capped = capDefinition(buildPostgresqlDdl(facts), cut);
  // `capDefinition` gives an available text with its cut mark.
  return capped.state === 'available'
    ? { text: capped.text, truncated: capped.truncated }
    : { text: '', truncated: true };
}
