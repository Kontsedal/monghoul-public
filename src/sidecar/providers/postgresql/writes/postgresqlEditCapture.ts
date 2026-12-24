/**
 * The edit capture of a SQL read: in the read's REPEATABLE READ transaction, read the catalog facts
 * and each row's version, so an apply finds exactly the row the user saw. It runs in a savepoint
 * under a 2 s budget and rolls back; any failure is a refusal, never an error. Every column must
 * name the same table by OID and attribute number.
 */
import { createHash } from 'node:crypto';
import { quoteIdentifier } from '@shared/providers/postgresql/postgresqlDescription';
import type {
  PgColumnEditRefusal,
  PgEditColumn,
  PgInsertDescriptor,
  PgInsertField,
  PgResultEditRefusal
} from '@shared/providers/postgresql/postgresqlEdit';
import type { SqlCell, SqlColumn } from '@shared/providers/sql/sqlResult';
import pg from 'pg';

/** The capture's whole budget. */
const EDIT_CAPTURE_BUDGET_MS = 2000;
/** Rows per VALUES join. */
const EDIT_CAPTURE_BATCH = 100;

/** The built-in types with an exact text codec, by OID. */
const CODEC_OIDS = new Set([
  16, // bool
  20, // int8
  21, // int2
  23, // int4
  1700, // numeric
  700, // float4
  701, // float8
  25, // text
  1043, // varchar
  1042, // bpchar
  19, // name
  2950, // uuid
  1082, // date
  1083, // time
  1266, // timetz
  1114, // timestamp
  1184, // timestamptz
  1186, // interval
  114, // json
  3802, // jsonb
  17 // bytea
]);

/** The key types a parameterized lookup cannot compare exactly: json (no `=`), bytea, the floats. */
const KEY_EXCLUDED_OIDS = new Set([114, 3802, 17, 700, 701]);

/** The OID of the `pg_catalog` schema, the same on every server. */
const PG_CATALOG_OID = 11;

/** A key type with an exact codec. Extension string types such as `citext` have none. */
export function hasKeyCodec(
  typeOid: number,
  typtype: string,
  typcategory: string,
  typnamespace: number
): boolean {
  if (CODEC_OIDS.has(typeOid)) return true;
  if (typtype === 'e') return true;
  return typtype === 'b' && typcategory === 'S' && typnamespace === PG_CATALOG_OID;
}

/**
 * Editable as text: a key codec's type, or an array, domain, range or composite, which the type's
 * own input function parses after a cast. An extension base type is refused.
 */
export function hasEditCodec(
  typeOid: number,
  typtype: string,
  typcategory: string,
  typnamespace: number
): boolean {
  if (hasKeyCodec(typeOid, typtype, typcategory, typnamespace)) return true;
  if (typtype === 'c' || typtype === 'd' || typtype === 'r' || typtype === 'm') return true;
  return typcategory === 'A';
}

interface RelationRow {
  oid: string;
  schema: string;
  name: string;
  relkind: string;
  relpersistence: string;
  has_rules: boolean;
  rls: boolean;
  force_rls: boolean;
  is_partition: boolean;
  inherits: boolean;
  system: boolean;
  can_select: boolean;
  can_insert: boolean;
  can_update: boolean;
  can_delete: boolean;
}

interface AttributeRow {
  attnum: number;
  name: string;
  type: string;
  /**
   * The bound value's cast: `text` or `varbit` for string types, so a short type does not silently
   * truncate; the assignment checks the length. Other types cast to their full type.
   */
  cast_type: string;
  type_oid: number;
  typtype: string;
  typcategory: string;
  typnamespace: number;
  not_null: boolean;
  has_default: boolean;
  default_expr: string | null;
  identity: string;
  generated: string;
  can_insert: boolean;
  can_update: boolean;
  /**
   * An enum's labels in sort order, also of a domain over an enum; null for any other type.
   */
  enum_labels: string[] | null;
  /**
   * A domain's base type, through a domain over a domain, with the typmod of the last domain; null
   * for a column that is not a domain. The editor picks its input by it.
   */
  base_type: string | null;
}

/**
 * The most labels an enum sends to the editor. A larger enum sends none, and its cell
 * takes typed text, as any text cell does; the server checks the label either way.
 */
const ENUM_LABELS_MAX = 500;

/**
 * Enum labels and a domain's base type, for the editor's input; the server still checks the domain.
 */
const typeFactsOf = (attribute: AttributeRow): { enumLabels?: string[]; baseType?: string } => ({
  ...(attribute.enum_labels && attribute.enum_labels.length <= ENUM_LABELS_MAX
    ? { enumLabels: attribute.enum_labels }
    : {}),
  ...(attribute.base_type === null ? {} : { baseType: attribute.base_type })
});

interface KeyRow {
  attnums: number[];
  deferrable: boolean;
}

const RELATION_SQL = `SELECT c.oid::text AS oid, n.nspname AS schema, c.relname AS name,
  c.relkind::text AS relkind, c.relpersistence::text AS relpersistence,
  c.relhasrules AS has_rules, c.relrowsecurity AS rls, c.relforcerowsecurity AS force_rls,
  c.relispartition AS is_partition,
  EXISTS (SELECT 1 FROM pg_catalog.pg_inherits i WHERE i.inhrelid = c.oid OR i.inhparent = c.oid)
    AS inherits,
  (n.nspname = 'information_schema' OR n.nspname OPERATOR(pg_catalog.~~) 'pg\\_%') AS system,
  pg_catalog.has_table_privilege(c.oid, 'SELECT') AS can_select,
  pg_catalog.has_table_privilege(c.oid, 'INSERT') AS can_insert,
  pg_catalog.has_table_privilege(c.oid, 'UPDATE') AS can_update,
  pg_catalog.has_table_privilege(c.oid, 'DELETE') AS can_delete
FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE c.oid = $1::pg_catalog.oid`;

const ATTRIBUTES_SQL = `SELECT a.attnum::int AS attnum, a.attname AS name,
  pg_catalog.format_type(a.atttypid, a.atttypmod) AS type,
  CASE
    WHEN t.typcategory = 'S' THEN 'text'
    WHEN t.typcategory = 'V' THEN 'varbit'
    WHEN t.typcategory = 'A' AND et.typcategory = 'S' THEN 'text[]'
    WHEN t.typcategory = 'A' AND et.typcategory = 'V' THEN 'varbit[]'
    ELSE pg_catalog.format_type(a.atttypid, a.atttypmod)
  END AS cast_type, a.atttypid::int AS type_oid,
  t.typtype::text AS typtype, t.typcategory::text AS typcategory,
  t.typnamespace::pg_catalog.int8 AS typnamespace,
  a.attnotnull AS not_null, a.atthasdef AS has_default,
  pg_catalog.pg_get_expr(d.adbin, d.adrelid) AS default_expr,
  a.attidentity::text AS identity, a.attgenerated::text AS generated,
  pg_catalog.has_column_privilege(a.attrelid, a.attnum, 'INSERT') AS can_insert,
  pg_catalog.has_column_privilege(a.attrelid, a.attnum, 'UPDATE') AS can_update,
  CASE WHEN coalesce(bt.typtype, t.typtype) = 'e' THEN ARRAY(SELECT e.enumlabel::text
    FROM pg_catalog.pg_enum e WHERE e.enumtypid = coalesce(base.oid, a.atttypid)
    ORDER BY e.enumsortorder) END AS enum_labels,
  base.type AS base_type
FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
LEFT JOIN pg_catalog.pg_type et ON et.oid = t.typelem AND t.typcategory = 'A'
LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
LEFT JOIN LATERAL (
  WITH RECURSIVE chain(oid, typmod, depth) AS (
    SELECT t.typbasetype, t.typtypmod, 1 WHERE t.typtype = 'd'
    UNION ALL
    SELECT d.typbasetype, d.typtypmod, chain.depth + 1
    FROM chain JOIN pg_catalog.pg_type d ON d.oid = chain.oid WHERE d.typtype = 'd'
  )
  SELECT chain.oid, pg_catalog.format_type(chain.oid, chain.typmod) AS type
  FROM chain ORDER BY chain.depth DESC LIMIT 1
) base ON true
LEFT JOIN pg_catalog.pg_type bt ON bt.oid = base.oid
WHERE a.attrelid = $1::pg_catalog.oid AND a.attnum > 0 AND NOT a.attisdropped
ORDER BY a.attnum`;

const KEY_SQL = `SELECT con.conkey::int[] AS attnums, con.condeferrable AS deferrable
FROM pg_catalog.pg_constraint con
WHERE con.conrelid = $1::pg_catalog.oid AND con.contype = 'p'`;

/** A table attribute as the statements and the codecs need it. */
export interface EditAttribute {
  attnum: number;
  name: string;
  /**
   * `format_type` on the path `pg_catalog, pg_temp`: the cast of a bound value. A built-in
   * name is bare, so the apply pins the same path.
   */
  type: string;
  /** The full `format_type`, so a `char(n)` key keeps its trailing blanks. */
  keyType: string;
  typeOid: number;
  /** `pg_type.typtype`: `e` for an enum. */
  typtype: string;
  typcategory: string;
  typnamespace: number;
}

/** One loaded row's version, as the apply's predicate needs it. */
interface CapturedRow {
  /** The row's key values, in key order, as exact text. */
  key: string[];
  tableoid: string;
  xmin: string;
  ctid: string;
}

/** What a capture keeps in the sidecar's snapshot store; never sent to the client. */
export interface EditCapture {
  relation: { oid: string; schema: string; name: string };
  fingerprint: string;
  /** The key's attribute numbers, in key order. */
  keyAttnums: number[];
  columns: PgEditColumn[];
  insert: PgInsertDescriptor;
  canDelete: boolean;
  /** One entry per result row, in row order. */
  rows: CapturedRow[];
  /** Every attribute of the table, for the statements, the codecs and the fingerprint check. */
  attributes: EditAttribute[];
}

export type EditCaptureOutcome =
  { ok: true; capture: EditCapture } | { ok: false; refusal: PgResultEditRefusal };

const refused = (refusal: PgResultEditRefusal): EditCaptureOutcome => ({ ok: false, refusal });

/** The table's catalog facts as one stable digest. */
export function editFingerprint(
  relation: RelationRow,
  attributes: readonly AttributeRow[],
  key: KeyRow
): string {
  const facts = [
    relation.oid,
    relation.schema,
    relation.name,
    relation.relkind,
    relation.relpersistence,
    relation.has_rules,
    relation.rls,
    relation.force_rls,
    relation.is_partition,
    relation.inherits,
    relation.can_select,
    relation.can_insert,
    relation.can_update,
    relation.can_delete,
    attributes.map((a) => [
      a.attnum,
      a.name,
      a.type,
      a.not_null,
      a.has_default,
      a.default_expr,
      a.identity,
      a.generated,
      a.can_insert,
      a.can_update
    ]),
    key.attnums,
    key.deferrable
  ];
  return createHash('sha256').update(JSON.stringify(facts)).digest('hex');
}

/**
 * The driver's own parsers for the capture's catalog queries: a read's client keeps every value as
 * the server's text (`identityTypes`), and a boolean `f` would read as true.
 */
const PARSED = { getTypeParser: pg.types.getTypeParser } as pg.CustomTypesConfig;

/** One catalog query with the driver's parsers. */
function parsedQuery<R extends pg.QueryResultRow>(
  client: pg.Client,
  text: string,
  values: unknown[]
): Promise<pg.QueryResult<R>> {
  return client.query<R>({ text, values, types: PARSED });
}

/**
 * The table's catalog facts, read on `client`; null when the relation is gone. `beforeQuery` runs
 * before each query: the capture sets the time left there.
 */
export async function readEditCatalog(
  client: pg.Client,
  relationOid: string,
  beforeQuery: () => Promise<void> = async () => {}
) {
  await beforeQuery();
  const relation = (await parsedQuery<RelationRow>(client, RELATION_SQL, [relationOid])).rows[0];
  if (!relation) return null;
  await beforeQuery();
  const attributes = (await parsedQuery<AttributeRow>(client, ATTRIBUTES_SQL, [relationOid])).rows;
  await beforeQuery();
  const keyRow = (await parsedQuery<KeyRow>(client, KEY_SQL, [relationOid])).rows[0];
  const key: KeyRow = keyRow ?? { attnums: [], deferrable: false };
  return { relation, attributes, key, fingerprint: editFingerprint(relation, attributes, key) };
}

const codecOf = (attribute: AttributeRow) =>
  hasEditCodec(
    attribute.type_oid,
    attribute.typtype,
    attribute.typcategory,
    attribute.typnamespace
  );

const keyCodecOf = (attribute: AttributeRow) =>
  hasKeyCodec(attribute.type_oid, attribute.typtype, attribute.typcategory, attribute.typnamespace);

/** Why a column of an editable result may not be edited, or null. */
function columnRefusal(
  attribute: AttributeRow,
  key: ReadonlySet<number>
): PgColumnEditRefusal | null {
  if (key.has(attribute.attnum)) return 'key';
  if (attribute.identity !== '') return 'identity';
  if (attribute.generated !== '') return 'generated';
  if (!codecOf(attribute)) return 'type';
  if (!attribute.can_update) return 'no-update-privilege';
  return null;
}

/** The Add row form: every column an INSERT may name. */
export function insertDescriptor(
  relation: RelationRow,
  attributes: readonly AttributeRow[],
  columnOf: ReadonlyMap<number, string>
): PgInsertDescriptor {
  const fields: PgInsertField[] = [];
  let missing = false;
  for (const attribute of attributes) {
    // The server sets an identity or a generated column: an INSERT never names one.
    if (attribute.identity !== '' || attribute.generated !== '') continue;
    const required = attribute.not_null && !attribute.has_default;
    const writable = attribute.can_insert && codecOf(attribute);
    if (!writable) {
      if (required) missing = true;
      continue;
    }
    fields.push({
      fieldId: `a${attribute.attnum}`,
      name: attribute.name,
      attnum: attribute.attnum,
      type: attribute.type,
      required,
      hasDefault: attribute.has_default,
      columnId: columnOf.get(attribute.attnum) ?? null,
      ...typeFactsOf(attribute)
    });
  }
  const anyInsert = relation.can_insert || attributes.some((attribute) => attribute.can_insert);
  return {
    fields,
    refusal: !anyInsert ? 'no-insert-privilege' : missing ? 'required-column' : null
  };
}

/** The exact text of a key cell, or null for NULL and a cut value. */
const keyText = (cell: SqlCell | undefined): string | null =>
  typeof cell === 'string' ? cell : null;

/**
 * The version of each loaded row: one VALUES join a batch, `ONLY` the table, every key column
 * compared with its catalog type, exactly one match per row.
 */
async function captureRows(
  client: pg.Client,
  relation: { schema: string; name: string },
  key: readonly { name: string; type: string }[],
  keys: readonly string[][],
  beforeQuery: () => Promise<void>
): Promise<CapturedRow[] | null> {
  const table = `${quoteIdentifier(relation.schema)}.${quoteIdentifier(relation.name)}`;
  const out: CapturedRow[] = [];
  for (let start = 0; start < keys.length; start += EDIT_CAPTURE_BATCH) {
    await beforeQuery();
    const batch = keys.slice(start, start + EDIT_CAPTURE_BATCH);
    const values: string[] = [];
    const tuples = batch.map((row, i) => {
      values.push(String(i));
      const parts = [`$${values.length}::pg_catalog.int4`];
      row.forEach((text, k) => {
        values.push(text);
        parts.push(`$${values.length}::${key[k]!.type}`);
      });
      return `(${parts.join(', ')})`;
    });
    const names = key.map((_column, k) => `k${k}`);
    const on = key
      .map((column, k) => `t.${quoteIdentifier(column.name)} OPERATOR(pg_catalog.=) v.k${k}`)
      .join(' AND ');
    const text = `SELECT v.i, t.tableoid::text AS tableoid, t.xmin::text AS xmin, t.ctid::text AS ctid
FROM (VALUES ${tuples.join(', ')}) AS v(i, ${names.join(', ')})
JOIN ONLY ${table} t ON ${on}`;
    const answer = await parsedQuery<{ i: number; tableoid: string; xmin: string; ctid: string }>(
      client,
      text,
      values
    );
    const found = new Map<number, CapturedRow>();
    for (const row of answer.rows) {
      // Exactly one match per key: a second one means the key does not identify the row.
      if (found.has(row.i)) return null;
      found.set(row.i, {
        key: batch[row.i]!,
        tableoid: row.tableoid,
        xmin: row.xmin,
        ctid: row.ctid
      });
    }
    for (let i = 0; i < batch.length; i++) {
      const row = found.get(i);
      if (!row) return null;
      out.push(row);
    }
  }
  return out;
}

/** Thrown inside the capture when its budget is used: the result stays a read. */
class CaptureBudgetUsed extends Error {}

/** Capture the edit facts of a read's rows, never past the read's deadline. */
export async function captureEdit(
  client: pg.Client,
  columns: readonly SqlColumn[],
  rows: readonly SqlCell[][],
  options: { now?: () => number; deadlineAt?: number } = {}
): Promise<EditCaptureOutcome> {
  const now = options.now ?? Date.now;
  const deadline = Math.min(now() + EDIT_CAPTURE_BUDGET_MS, options.deadlineAt ?? Infinity);
  /** Gives the next query the time left, or ends the capture when none is left. */
  const beforeQuery = async () => {
    const left = Math.floor(deadline - now());
    if (left < 1) throw new CaptureBudgetUsed();
    await client.query("SELECT pg_catalog.set_config('statement_timeout', $1, true)", [
      String(left)
    ]);
  };
  // Every column comes from one table, once each.
  const relationOids = new Set(columns.map((column) => column.source?.relationOid ?? null));
  if (relationOids.has(null) || relationOids.size !== 1) return refused('columns');
  const attnums = columns.map((column) => column.source!.attributeNumber);
  if (new Set(attnums).size !== attnums.length) return refused('columns');
  const relationOid = [...relationOids][0] as string;

  await client.query('SAVEPOINT monghoul_edit');
  try {
    // `pg_temp` last: a temporary type or table can never stand in for a catalog name.
    await client.query("SELECT pg_catalog.set_config('search_path', 'pg_catalog, pg_temp', true)");
    const catalog = await readEditCatalog(client, relationOid, beforeQuery);
    if (!catalog) return refused('capture');
    const { relation, attributes, key } = catalog;
    if (relation.system || !['r', 'p'].includes(relation.relkind)) return refused('relation-kind');
    if (relation.relkind === 'p' || relation.is_partition || relation.inherits) {
      return refused('inheritance');
    }
    if (relation.has_rules) return refused('rules');
    // `xmin`, `ctid` and `tableoid` need SELECT on the whole table, not on columns.
    if (!relation.can_select) return refused('no-select-privilege');
    if (key.attnums.length === 0 || key.deferrable) return refused('no-key');
    const byAttnum = new Map(attributes.map((attribute) => [attribute.attnum, attribute]));
    const keyColumns = key.attnums.map((attnum) => byAttnum.get(attnum));
    if (keyColumns.some((attribute) => attribute === undefined)) return refused('no-key');
    const indexOf = new Map(attnums.map((attnum, i) => [attnum, i]));
    for (const attribute of keyColumns as AttributeRow[]) {
      if (!indexOf.has(attribute.attnum)) return refused('key-columns');
      if (KEY_EXCLUDED_OIDS.has(attribute.type_oid) || !keyCodecOf(attribute)) {
        return refused('key-columns');
      }
    }
    const keys: string[][] = [];
    for (const row of rows) {
      const texts = key.attnums.map((attnum) => keyText(row[indexOf.get(attnum)!]));
      if (texts.some((text) => text === null)) return refused('key-columns');
      keys.push(texts as string[]);
    }
    const keySet = new Set(key.attnums);
    const editColumns: PgEditColumn[] = [];
    for (const [i, column] of columns.entries()) {
      const attribute = byAttnum.get(attnums[i]!);
      if (!attribute) return refused('columns');
      editColumns.push({
        columnId: column.id,
        name: attribute.name,
        attnum: attribute.attnum,
        type: attribute.type,
        refusal: columnRefusal(attribute, keySet),
        hasDefault: attribute.has_default,
        ...typeFactsOf(attribute)
      });
    }
    const captured = await captureRows(
      client,
      relation,
      (keyColumns as AttributeRow[]).map((attribute) => ({
        name: attribute.name,
        type: attribute.type
      })),
      keys,
      beforeQuery
    );
    if (!captured || now() > deadline) return refused('capture');
    return {
      ok: true,
      capture: {
        relation: { oid: relation.oid, schema: relation.schema, name: relation.name },
        fingerprint: catalog.fingerprint,
        keyAttnums: key.attnums,
        columns: editColumns,
        insert: insertDescriptor(
          relation,
          attributes,
          new Map(columns.map((column, i) => [attnums[i]!, column.id]))
        ),
        canDelete: relation.can_delete,
        rows: captured,
        attributes: attributes.map((attribute) => ({
          attnum: attribute.attnum,
          name: attribute.name,
          type: attribute.cast_type,
          keyType: attribute.type,
          typeOid: attribute.type_oid,
          typtype: attribute.typtype,
          typcategory: attribute.typcategory,
          typnamespace: attribute.typnamespace
        }))
      }
    };
  } catch {
    return refused('capture');
  } finally {
    // The read's session goes back to the state its statement left; the read rolls back anyway.
    await client.query('ROLLBACK TO SAVEPOINT monghoul_edit').catch(() => {});
  }
}
