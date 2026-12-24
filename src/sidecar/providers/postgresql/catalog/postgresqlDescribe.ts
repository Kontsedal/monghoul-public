/**
 * The PostgreSQL catalog's descriptions. `describeResource` reads one object's metadata inside
 * `readOnly`'s transaction (`search_path` is `pg_catalog`, nothing can write), resolving it by
 * exact schema, name and kind (a routine also by input types). Only system catalogs and `pg_get_*`
 * functions: no user routine, sequence value or view refresh. A definition is capped at 1 MiB with
 * a mark, other server text at `PG_DESCRIPTION_TEXT_CAP` (`capText`); a refused definition is an
 * unavailable section, read under a savepoint.
 */
import type {
  PostgresqlColumn,
  PostgresqlConstraint,
  PostgresqlDefinition,
  PostgresqlForeignKey,
  PostgresqlIndex,
  PostgresqlObjectLocator,
  PostgresqlRelationDescription,
  PostgresqlResourceDescription,
  PostgresqlRoutineDescription,
  PostgresqlSequenceDescription,
  PostgresqlTypeDescription
} from '@shared/providers/postgresql/postgresqlDescription';
import {
  browseQuery,
  PG_DEFINITION_CAP_BYTES,
  PG_DESCRIPTION_TEXT_CAP,
  PG_DESCRIPTION_TEXT_MARK,
  PG_ENUM_LABELS_MAX
} from '@shared/providers/postgresql/postgresqlDescription';
import type {
  PostgresqlLocator,
  PostgresqlRelationKind
} from '@shared/providers/postgresql/postgresqlLocator';
import type { PostgresqlRelationLocator } from '@shared/providers/providerTab';
import type pg from 'pg';
import { CatalogParentError } from '../../providerUnavailable';
import { schemaAccess } from './postgresqlCatalogSql';

type Locator<K extends PostgresqlLocator['kind']> = PostgresqlObjectLocator<K>;

/**
 * A text the server writes, read to one character over the cap.
 * `capText` then cuts it with a mark, so a text of exactly the cap stays whole.
 */
const bounded = (expression: string) => `left(${expression}, ${PG_DESCRIPTION_TEXT_CAP + 1})`;

export const RELKINDS: Record<string, string[]> = {
  table: ['r', 'p'],
  view: ['v'],
  'materialized-view': ['m'],
  'foreign-table': ['f']
};

const RELATION_SQL = `SELECT c.oid::text AS oid, c.relkind::text AS relkind,
  c.relpersistence::text AS persistence, c.relispopulated::text AS populated,
  (SELECT json_build_array(pn.nspname, pc.relname)::text
     FROM pg_catalog.pg_inherits i
     JOIN pg_catalog.pg_class pc ON pc.oid = i.inhparent
     JOIN pg_catalog.pg_namespace pn ON pn.oid = pc.relnamespace
     WHERE i.inhrelid = c.oid AND c.relispartition) AS partition_of,
  (SELECT coalesce(json_agg(json_build_array(pn.nspname, pc.relname) ORDER BY i.inhseqno), '[]')::text
     FROM pg_catalog.pg_inherits i
     JOIN pg_catalog.pg_class pc ON pc.oid = i.inhparent
     JOIN pg_catalog.pg_namespace pn ON pn.oid = pc.relnamespace
     WHERE i.inhrelid = c.oid AND NOT c.relispartition) AS inherits,
  CASE WHEN c.relkind IN ('r', 'p', 'f') THEN has_table_privilege(c.oid, 'DELETE')::text END
    AS can_delete,
  (has_table_privilege(c.oid, 'SELECT') OR has_any_column_privilege(c.oid, 'SELECT'))::text
    AS readable,
  ${bounded("obj_description(c.oid, 'pg_class')")} AS comment,
  CASE WHEN c.relkind IN ('r', 'm', 'p') AND c.reltuples >= 0
    THEN c.reltuples::float8::text END AS est_rows
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind = ANY($3::"char"[])`;

/**
 * A relation's sizes. The size functions lock the relation, so they read on
 * their own (`sizesOf`): a table that another session holds gives no size, not a failed describe.
 */
const SIZES_SQL = `SELECT
  CASE WHEN c.relkind IN ('r', 'm') THEN pg_catalog.pg_total_relation_size(c.oid)::text
    WHEN c.relkind = 'p' THEN (SELECT sum(pg_catalog.pg_total_relation_size(pt.relid))::text
      FROM pg_catalog.pg_partition_tree(c.oid) pt WHERE pt.isleaf) END AS total_bytes,
  CASE WHEN c.relkind IN ('r', 'm') THEN pg_catalog.pg_indexes_size(c.oid)::text END
    AS index_bytes
FROM pg_catalog.pg_class c WHERE c.oid = $1::oid`;

const COLUMNS_SQL = `SELECT a.attname::text AS name, a.attnum::text AS position,
  format_type(a.atttypid, a.atttypmod) AS type, (NOT a.attnotnull)::text AS nullable,
  ${bounded('pg_get_expr(d.adbin, d.adrelid)')} AS expression, a.attidentity::text AS identity,
  a.attgenerated::text AS generated,
  has_column_privilege(a.attrelid, a.attnum, 'SELECT')::text AS can_select,
  has_column_privilege(a.attrelid, a.attnum, 'INSERT')::text AS can_insert,
  has_column_privilege(a.attrelid, a.attnum, 'UPDATE')::text AS can_update,
  (SELECT json_agg(e.enumlabel::text ORDER BY e.enumsortorder) FROM pg_catalog.pg_enum e
    WHERE e.enumtypid = coalesce(nullif(t.typbasetype, 0), a.atttypid))::text AS enum_labels,
  ${bounded('col_description(a.attrelid, a.attnum)')} AS comment
FROM pg_catalog.pg_attribute a
JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
WHERE a.attrelid = $1::oid AND a.attnum > 0 AND NOT a.attisdropped
ORDER BY a.attnum`;

const INDEXES_SQL = `SELECT ic.relname::text AS name,
  ${bounded('pg_get_indexdef(i.indexrelid)')} AS definition,
  i.indisunique::text AS is_unique, i.indisprimary::text AS is_primary,
  i.indisvalid::text AS valid, i.indisready::text AS ready,
  (i.indpred IS NOT NULL)::text AS partial, i.indnkeyatts::text AS key_count,
  (NOT i.indimmediate)::text AS deferrable, i.indnullsnotdistinct::text AS nulls_not_distinct,
  (SELECT coalesce(json_agg(CASE WHEN k.attnum = 0 THEN NULL ELSE a.attname::text END
       ORDER BY k.ord), '[]')::text
     FROM unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
     LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum)
    AS columns
FROM pg_catalog.pg_index i
JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid
WHERE i.indrelid = $1::oid
ORDER BY ic.relname`;

const CONSTRAINTS_SQL = `SELECT con.conname::text AS name, con.contype::text AS type,
  ${bounded('pg_get_constraintdef(con.oid)')} AS definition, con.condeferrable::text AS deferrable,
  con.condeferred::text AS deferred, con.convalidated::text AS validated,
  (SELECT coalesce(json_agg(a.attname::text ORDER BY k.ord), '[]')::text
     FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
     JOIN pg_catalog.pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum)
    AS columns,
  rn.nspname::text AS ref_schema, rc.relname::text AS ref_name,
  (SELECT coalesce(json_agg(a.attname::text ORDER BY k.ord), '[]')::text
     FROM unnest(con.confkey) WITH ORDINALITY AS k(attnum, ord)
     JOIN pg_catalog.pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum)
    AS ref_columns
FROM pg_catalog.pg_constraint con
LEFT JOIN pg_catalog.pg_class rc ON rc.oid = con.confrelid
LEFT JOIN pg_catalog.pg_namespace rn ON rn.oid = rc.relnamespace
WHERE con.conrelid = $1::oid
  -- A foreign key to a partitioned table has a row per partition of the target, each with the
  -- key as its parent on the same table: only the key itself counts.
  AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint pc
    WHERE pc.oid = con.conparentid AND pc.conrelid = con.conrelid)
ORDER BY con.conname`;

/**
 * A definition with no more than the cap's characters, and whether the server's text was longer.
 * `over` counts characters, as `left` does. `octet_length` would count bytes in the server
 * encoding, where a character can take more bytes than in UTF-8, and read a whole text as cut.
 */
const DEFINITION_SQL = (call: string) => `SELECT left(s.d, ${PG_DEFINITION_CAP_BYTES}) AS text,
  (length(s.d) > ${PG_DEFINITION_CAP_BYTES})::text AS over
FROM (SELECT ${call} AS d) s`;

const SEQUENCE_SQL = `SELECT format_type(s.seqtypid, NULL) AS data_type, s.seqstart::text AS start,
  s.seqincrement::text AS increment, s.seqmin::text AS min, s.seqmax::text AS max,
  s.seqcache::text AS cache, s.seqcycle::text AS cycle,
  CASE WHEN c.relkind = 'S' THEN has_sequence_privilege(c.oid, 'USAGE,SELECT,UPDATE') END::text
    AS usable
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
JOIN pg_catalog.pg_sequence s ON s.seqrelid = c.oid
WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind = 'S'`;

const ROUTINES_SQL = `SELECT p.oid::text AS oid,
  (SELECT coalesce(json_agg(json_build_array(tn.nspname::text, t.typname::text) ORDER BY a.ord),
       '[]')::text
     FROM unnest(p.proargtypes::oid[]) WITH ORDINALITY AS a(typ, ord)
     JOIN pg_catalog.pg_type t ON t.oid = a.typ
     JOIN pg_catalog.pg_namespace tn ON tn.oid = t.typnamespace) AS input_types,
  ${bounded('pg_get_function_identity_arguments(p.oid)')} AS signature,
  ${bounded('pg_get_function_arguments(p.oid)')} AS arguments,
  CASE WHEN p.prokind = 'f' THEN ${bounded('pg_get_function_result(p.oid)')} END AS result,
  l.lanname::text AS language, p.provolatile::text AS volatility,
  p.prosecdef::text AS security_definer, p.proisstrict::text AS strict,
  has_function_privilege(p.oid, 'EXECUTE')::text AS can_execute
FROM pg_catalog.pg_proc p
JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
JOIN pg_catalog.pg_language l ON l.oid = p.prolang
WHERE n.nspname = $1 AND p.proname = $2 AND p.prokind = $3::"char"`;

const TYPE_SQL = `SELECT t.oid::text AS oid, t.typtype::text AS typtype,
  format_type(t.typbasetype, t.typtypmod) AS base_type,
  ${bounded('t.typdefault')} AS type_default,
  t.typnotnull::text AS not_null, t.typrelid::text AS relid,
  has_type_privilege(t.oid, 'USAGE')::text AS usable
FROM pg_catalog.pg_type t
JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
LEFT JOIN pg_catalog.pg_class c ON c.oid = t.typrelid
WHERE n.nspname = $1 AND t.typname = $2
  AND (t.typtype IN ('e', 'd') OR (t.typtype = 'c' AND c.relkind = 'c'))`;

const ENUM_SQL = `SELECT e.enumlabel::text AS label FROM pg_catalog.pg_enum e
WHERE e.enumtypid = $1::oid ORDER BY e.enumsortorder`;

const DOMAIN_CONSTRAINTS_SQL = `SELECT con.conname::text AS name,
  ${bounded('pg_get_constraintdef(con.oid)')} AS definition
FROM pg_catalog.pg_constraint con WHERE con.contypid = $1::oid ORDER BY con.conname`;

const FIELDS_SQL = `SELECT a.attname::text AS name, format_type(a.atttypid, a.atttypmod) AS type
FROM pg_catalog.pg_attribute a
WHERE a.attrelid = $1::oid AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`;

const RELATION_OF_OID_SQL = `SELECT n.nspname::text AS schema, c.relname::text AS name,
  c.relkind::text AS relkind
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE c.oid = $1::oid`;

const KIND_OF_RELKIND: Record<string, PostgresqlRelationKind> = {
  r: 'table',
  p: 'table',
  v: 'view',
  m: 'materialized-view',
  f: 'foreign-table'
};

type Row = Record<string, string | null>;

const rows = async (client: pg.Client, text: string, values: unknown[]) =>
  (await client.query<Row>({ text, values })).rows;

const flag = (value: string | null | undefined) => value === 'true';

/** A number the catalog answers as text, or null. */
const numberOrNull = (value: string | null | undefined): number | null =>
  value === null || value === undefined ? null : Number(value);

const pairs = (json: string | null | undefined) => JSON.parse(json ?? '[]') as [string, string][];
const names = (json: string | null | undefined) => JSON.parse(json ?? '[]') as (string | null)[];

/** `text` cut to the cap on a character boundary; `over` when the server's text was longer. */
export function capDefinition(text: string, over: boolean): PostgresqlDefinition {
  if (Buffer.byteLength(text, 'utf8') <= PG_DEFINITION_CAP_BYTES) {
    return { state: 'available', text, truncated: over };
  }
  // Each code point of the cut text keeps its whole UTF-8 sequence.
  let bytes = 0;
  let end = 0;
  for (const char of text) {
    const size = Buffer.byteLength(char, 'utf8');
    if (bytes + size > PG_DEFINITION_CAP_BYTES) break;
    bytes += size;
    end += char.length;
  }
  return { state: 'available', text: text.slice(0, end), truncated: true };
}

/** `text` cut at `PG_DESCRIPTION_TEXT_CAP` characters, with a mark when it was longer. */
export function capText(text: string): string;
export function capText(text: string | null): string | null;
export function capText(text: string | null): string | null {
  // No more UTF-16 units than the cap means no more characters than the cap.
  if (text === null || text.length <= PG_DESCRIPTION_TEXT_CAP) return text;
  let count = 0;
  let end = 0;
  for (const char of text) {
    if (count === PG_DESCRIPTION_TEXT_CAP) break;
    count += 1;
    end += char.length;
  }
  return end === text.length ? text : `${text.slice(0, end)}${PG_DESCRIPTION_TEXT_MARK}`;
}

/**
 * The sizes under a savepoint with a short lock wait. The savepoint is rolled back
 * even when the read works, so the lock timeout does not outlive it. A lock that does not come
 * gives null sizes.
 */
async function sizesOf(
  client: pg.Client,
  oid: string
): Promise<{ totalBytes: number | null; indexBytes: number | null }> {
  await client.query('SAVEPOINT describe_sizes');
  try {
    await client.query("SET LOCAL lock_timeout = '500ms'");
    const [row] = await rows(client, SIZES_SQL, [oid]);
    return {
      totalBytes: numberOrNull(row?.['total_bytes']),
      indexBytes: numberOrNull(row?.['index_bytes'])
    };
  } catch {
    return { totalBytes: null, indexBytes: null };
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT describe_sizes');
    await client.query('RELEASE SAVEPOINT describe_sizes');
  }
}

/**
 * One definition under a savepoint: a refusal gives an unavailable section, and the transaction
 * goes on for the other sections.
 */
export async function definitionOf(
  client: pg.Client,
  call: string,
  oid: string
): Promise<PostgresqlDefinition> {
  await client.query('SAVEPOINT describe_definition');
  try {
    const [row] = await rows(client, DEFINITION_SQL(call), [oid]);
    await client.query('RELEASE SAVEPOINT describe_definition');
    if (!row || row['text'] === null) {
      return { state: 'unavailable', reason: 'The server gave no definition.' };
    }
    return capDefinition(row['text'] ?? '', flag(row['over']));
  } catch (error) {
    await client.query('ROLLBACK TO SAVEPOINT describe_definition');
    return {
      state: 'unavailable',
      reason: error instanceof Error ? error.message : 'The server refused the definition.'
    };
  }
}

/**
 * The relation of a result column's table OID in this database, or
 * `null` when no table, view or materialized or foreign table has it now.
 */
export async function relationOfOid(
  client: pg.Client,
  database: string,
  relationOid: string
): Promise<PostgresqlRelationLocator | null> {
  const [row] = await rows(client, RELATION_OF_OID_SQL, [relationOid]);
  const kind = KIND_OF_RELKIND[row?.['relkind'] ?? ''];
  if (!row || !kind || row['schema'] == null || row['name'] == null) return null;
  return {
    version: 1,
    providerId: 'postgresql',
    kind,
    database,
    schema: row['schema'],
    name: row['name']
  };
}

const missing = () => new CatalogParentError('missing', 'object');
const denied = () => new CatalogParentError('denied', 'object');

/** One object's description, after a check that the role can use its schema. */
export async function describeResource(
  client: pg.Client,
  locator: Exclude<PostgresqlLocator, { kind: 'database' | 'schema' }>,
  observedAt: number
): Promise<PostgresqlResourceDescription> {
  const access = await schemaAccess(client, locator.schema);
  if (access !== 'usable') throw new CatalogParentError(access, 'schema');
  // A switch does not narrow the locator's shared member, so each branch names its kind.
  switch (locator.kind) {
    case 'sequence':
      return describeSequence(client, locator as Locator<'sequence'>, observedAt);
    case 'function':
    case 'procedure':
      return describeRoutine(client, locator as Locator<'function' | 'procedure'>, observedAt);
    case 'type':
      return describeType(client, locator as Locator<'type'>, observedAt);
    default:
      return describeRelation(
        client,
        locator as Locator<'table' | 'view' | 'materialized-view' | 'foreign-table'>,
        observedAt
      );
  }
}

async function describeRelation(
  client: pg.Client,
  locator: Locator<'table' | 'view' | 'materialized-view' | 'foreign-table'>,
  observedAt: number
): Promise<PostgresqlRelationDescription> {
  const [relation] = await rows(client, RELATION_SQL, [
    locator.schema,
    locator.name,
    RELKINDS[locator.kind] ?? []
  ]);
  if (!relation) throw missing();
  if (!flag(relation['readable'])) throw denied();
  const oid = relation['oid'] ?? '0';
  const columns: PostgresqlColumn[] = (await rows(client, COLUMNS_SQL, [oid])).map((row) => {
    const generated =
      row['generated'] === 's' ? 'stored' : row['generated'] === 'v' ? 'virtual' : null;
    // An enum's labels, or one domain over an enum; a large enum gives none.
    const labels = row['enum_labels'] ? (JSON.parse(row['enum_labels']) as string[]) : null;
    return {
      name: row['name'] ?? '',
      position: Number(row['position']),
      type: row['type'] ?? '',
      nullable: flag(row['nullable']),
      // A generated column's expression is not a default.
      default: generated ? null : capText(row['expression'] ?? null),
      identity: row['identity'] === 'a' ? 'always' : row['identity'] === 'd' ? 'by-default' : null,
      generated,
      privileges: {
        select: flag(row['can_select']),
        insert: flag(row['can_insert']),
        update: flag(row['can_update'])
      },
      ...(labels && labels.length <= PG_ENUM_LABELS_MAX ? { enumLabels: labels } : {}),
      // COMMENT ON COLUMN, for the SQL editor's hover.
      ...(row['comment'] ? { comment: capText(row['comment']) } : {})
    };
  });
  const indexes: PostgresqlIndex[] = (await rows(client, INDEXES_SQL, [oid])).map((row) => {
    const entries = names(row['columns']);
    const keyCount = Number(row['key_count']);
    return {
      name: row['name'] ?? '',
      definition: capText(row['definition'] ?? ''),
      unique: flag(row['is_unique']),
      primary: flag(row['is_primary']),
      valid: flag(row['valid']),
      ready: flag(row['ready']),
      partial: flag(row['partial']),
      deferrable: flag(row['deferrable']),
      nullsNotDistinct: flag(row['nulls_not_distinct']),
      keyColumns: entries.slice(0, keyCount),
      includeColumns: entries.slice(keyCount).filter((name): name is string => name !== null)
    };
  });
  const constraintRows = await rows(client, CONSTRAINTS_SQL, [oid]);
  const constraints: PostgresqlConstraint[] = constraintRows.map((row) => ({
    name: row['name'] ?? '',
    type: CONSTRAINT_TYPES[row['type'] ?? ''] ?? 'check',
    definition: capText(row['definition'] ?? ''),
    deferrable: flag(row['deferrable']),
    initiallyDeferred: flag(row['deferred']),
    validated: flag(row['validated'])
  }));
  const foreignKeys: PostgresqlForeignKey[] = constraintRows
    .filter((row) => row['type'] === 'f')
    .map((row) => ({
      name: row['name'] ?? '',
      columns: names(row['columns']) as string[],
      references: {
        schema: row['ref_schema'] ?? '',
        name: row['ref_name'] ?? '',
        columns: names(row['ref_columns']) as string[]
      },
      deferrable: flag(row['deferrable'])
    }));
  const pkRow = constraintRows.find((row) => row['type'] === 'p');
  const primaryKey = pkRow
    ? {
        name: pkRow['name'] ?? '',
        columns: names(pkRow['columns']) as string[],
        deferrable: flag(pkRow['deferrable'])
      }
    : null;
  const nullableColumns = new Set(columns.filter((c) => c.nullable).map((c) => c.name));
  const uniqueKeys = indexes
    .filter(
      (index) =>
        index.unique &&
        !index.primary &&
        index.valid &&
        index.ready &&
        !index.partial &&
        index.keyColumns.every((column) => column !== null)
    )
    .map((index) => {
      const keyColumns = index.keyColumns as string[];
      return {
        name: index.name,
        columns: keyColumns,
        nullable: keyColumns.some((column) => nullableColumns.has(column)),
        nullsNotDistinct: index.nullsNotDistinct,
        deferrable: index.deferrable
      };
    });
  const isView = locator.kind === 'view' || locator.kind === 'materialized-view';
  const partitionOf = relation['partition_of'] ? pairs(`[${relation['partition_of']}]`)[0] : null;
  return {
    providerId: 'postgresql',
    locator,
    kind: locator.kind,
    observedAt,
    persistence:
      relation['persistence'] === 'u'
        ? 'unlogged'
        : relation['persistence'] === 't'
          ? 'temporary'
          : 'permanent',
    partitioned: relation['relkind'] === 'p',
    partitionOf: partitionOf ? { schema: partitionOf[0], name: partitionOf[1] } : null,
    inherits: pairs(relation['inherits']).map(([schema, name]) => ({ schema, name })),
    ...(relation['comment'] ? { comment: capText(relation['comment']) } : {}),
    // The catalog's estimate and the size: no scan of the table.
    stats: { estimatedRows: numberOrNull(relation['est_rows']), ...(await sizesOf(client, oid)) },
    columns,
    canDelete: relation['can_delete'] === null ? null : flag(relation['can_delete']),
    primaryKey,
    uniqueKeys,
    indexes,
    constraints,
    foreignKeys,
    definition: isView ? await definitionOf(client, 'pg_get_viewdef($1::oid, true)', oid) : null,
    populated: locator.kind === 'materialized-view' ? flag(relation['populated']) : null,
    browse:
      locator.kind === 'materialized-view' && !flag(relation['populated'])
        ? {
            state: 'unavailable',
            reason: 'The materialized view has no data until it is refreshed.'
          }
        : browseQuery(locator.schema, locator.name, columns, primaryKey?.columns ?? null)
  };
}

const CONSTRAINT_TYPES: Record<string, PostgresqlConstraint['type']> = {
  p: 'primary-key',
  u: 'unique',
  f: 'foreign-key',
  c: 'check',
  x: 'exclusion',
  n: 'not-null',
  t: 'trigger'
};

async function describeSequence(
  client: pg.Client,
  locator: Locator<'sequence'>,
  observedAt: number
): Promise<PostgresqlSequenceDescription> {
  const [row] = await rows(client, SEQUENCE_SQL, [locator.schema, locator.name]);
  if (!row) throw missing();
  if (!flag(row['usable'])) throw denied();
  return {
    providerId: 'postgresql',
    locator,
    kind: 'sequence',
    observedAt,
    dataType: row['data_type'] ?? '',
    start: row['start'] ?? '',
    increment: row['increment'] ?? '',
    min: row['min'] ?? '',
    max: row['max'] ?? '',
    cache: row['cache'] ?? '',
    cycle: flag(row['cycle'])
  };
}

const VOLATILITY: Record<string, PostgresqlRoutineDescription['volatility']> = {
  i: 'immutable',
  s: 'stable',
  v: 'volatile'
};

async function describeRoutine(
  client: pg.Client,
  locator: Locator<'function' | 'procedure'>,
  observedAt: number
): Promise<PostgresqlRoutineDescription> {
  const candidates = await rows(client, ROUTINES_SQL, [
    locator.schema,
    locator.name,
    locator.kind === 'function' ? 'f' : 'p'
  ]);
  // The overload whose input types equal the locator's, in order.
  const wanted = JSON.stringify(locator.inputTypes.map((t) => [t.schema, t.name]));
  const row = candidates.find(
    (candidate) => JSON.stringify(pairs(candidate['input_types'])) === wanted
  );
  if (!row) throw missing();
  if (!flag(row['can_execute'])) throw denied();
  return {
    providerId: 'postgresql',
    locator,
    kind: locator.kind,
    observedAt,
    signature: capText(row['signature'] ?? ''),
    arguments: capText(row['arguments'] ?? ''),
    result: capText(row['result'] ?? null),
    language: row['language'] ?? '',
    volatility: VOLATILITY[row['volatility'] ?? ''] ?? 'volatile',
    securityDefiner: flag(row['security_definer']),
    strict: flag(row['strict']),
    definition: await definitionOf(client, 'pg_get_functiondef($1::oid)', row['oid'] ?? '0')
  };
}

async function describeType(
  client: pg.Client,
  locator: Locator<'type'>,
  observedAt: number
): Promise<PostgresqlTypeDescription> {
  const [row] = await rows(client, TYPE_SQL, [locator.schema, locator.name]);
  if (!row) throw missing();
  if (!flag(row['usable'])) throw denied();
  const oid = row['oid'] ?? '0';
  const base = { providerId: 'postgresql' as const, locator, kind: 'type' as const, observedAt };
  if (row['typtype'] === 'e') {
    const labels = (await rows(client, ENUM_SQL, [oid])).map((r) => r['label'] ?? '');
    return { ...base, typeKind: 'enum', labels };
  }
  if (row['typtype'] === 'd') {
    const constraints = (await rows(client, DOMAIN_CONSTRAINTS_SQL, [oid])).map((r) => ({
      name: r['name'] ?? '',
      definition: capText(r['definition'] ?? '')
    }));
    return {
      ...base,
      typeKind: 'domain',
      baseType: row['base_type'] ?? '',
      default: capText(row['type_default'] ?? null),
      notNull: flag(row['not_null']),
      constraints
    };
  }
  const fields = (await rows(client, FIELDS_SQL, [row['relid'] ?? '0'])).map((r) => ({
    name: r['name'] ?? '',
    type: r['type'] ?? ''
  }));
  return { ...base, typeKind: 'composite', fields };
}
