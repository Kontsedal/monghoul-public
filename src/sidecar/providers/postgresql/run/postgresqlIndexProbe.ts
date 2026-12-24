/**
 * The INVALID indexes a failed or stopped CONCURRENTLY command can leave: CREATE INDEX
 * CONCURRENTLY leaves its index, DROP INDEX CONCURRENTLY can leave the one it dropped, and
 * REINDEX ... CONCURRENTLY leaves `_ccnew` copies. After such a run the runner
 * lists the INVALID indexes of the table the statement names, on the run's own connection and
 * search path, and the result names them with the DROP INDEX CONCURRENTLY that removes each.
 */
import { quoteIdentifier } from '@shared/providers/postgresql/postgresqlDescription';
import type pg from 'pg';
import type { AstNode, PostgresStatement } from '../statements/postgresqlParser';

type Body = AstNode;

/**
 * What the probe looks up: the table (quoted) with its TOAST table, an index (quoted) whose table
 * it finds, or a schema (its plain name) for REINDEX SCHEMA CONCURRENTLY.
 */
export interface IndexProbe {
  table: string | null;
  index: string | null;
  schema?: string | null;
}

/** The longest the probe may take: it runs after a failure, inside the stop's grace. */
const PROBE_MS = 2000;

/** The quoted, schema-qualified name of a RangeVar. */
const rangeVarName = (rangeVar: Body): string | null =>
  typeof rangeVar?.relname === 'string'
    ? `${rangeVar.schemaname ? `${quoteIdentifier(rangeVar.schemaname)}.` : ''}${quoteIdentifier(rangeVar.relname)}`
    : null;

/**
 * The probe of a statement that can leave an INVALID index when it fails or stops, or null: the
 * CONCURRENTLY forms of CREATE INDEX, DROP INDEX and REINDEX, read from the statement, never from
 * its text.
 */
export function indexProbeOf(statement: PostgresStatement): IndexProbe | null {
  const body: Body = (statement.stmt as Body)[statement.node] ?? {};
  if (!body.concurrent && statement.node !== 'ReindexStmt') return null;
  switch (statement.node) {
    case 'IndexStmt': {
      const table = rangeVarName(body.relation);
      const index =
        typeof body.idxname === 'string'
          ? `${body.relation?.schemaname ? `${quoteIdentifier(body.relation.schemaname)}.` : ''}${quoteIdentifier(body.idxname)}`
          : null;
      return { table, index };
    }
    case 'DropStmt': {
      const items: Body[] = body.objects?.[0]?.List?.items ?? [];
      const parts = items
        .map((item) => item?.String?.sval)
        .filter((part) => typeof part === 'string');
      return parts.length > 0 ? { table: null, index: parts.map(quoteIdentifier).join('.') } : null;
    }
    case 'ReindexStmt': {
      const concurrent = (body.params ?? []).some(
        (param: Body) => param?.DefElem?.defname === 'concurrently'
      );
      if (!concurrent) return null;
      if (body.kind === 'REINDEX_OBJECT_SCHEMA') {
        return {
          table: null,
          index: null,
          schema: typeof body.name === 'string' ? body.name : null
        };
      }
      return body.kind === 'REINDEX_OBJECT_INDEX'
        ? { table: null, index: rangeVarName(body.relation) }
        : { table: rangeVarName(body.relation), index: null };
    }
    default:
      return null;
  }
}

/**
 * The INVALID indexes of the probe's table, quoted and qualified; null when the probe failed or
 * took too long. It never throws.
 */
export async function invalidIndexes(
  client: pg.Client,
  probe: IndexProbe
): Promise<string[] | null> {
  const query = client
    .query<{ name: string }>(
      `SELECT pg_catalog.format('%I.%I', n.nspname, c.relname) AS name
         FROM pg_catalog.pg_index i
         JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE NOT i.indisvalid
          AND (i.indrelid IN (
                 SELECT pg_catalog.to_regclass($1)
                 UNION
                 -- REINDEX CONCURRENTLY rebuilds the TOAST table's indexes too.
                 SELECT t.reltoastrelid FROM pg_catalog.pg_class t WHERE t.oid = pg_catalog.to_regclass($1)
                 UNION
                 SELECT x.indrelid FROM pg_catalog.pg_index x WHERE x.indexrelid = pg_catalog.to_regclass($2))
               OR n.nspname = $3)
        ORDER BY 1
        LIMIT 10`,
      [probe.table, probe.index, probe.schema ?? null]
    )
    .then(
      (answer) => answer.rows.map((row) => row.name),
      () => null
    );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), PROBE_MS);
    timer.unref?.();
  });
  try {
    return await Promise.race([query, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** What the result says of the INVALID indexes the probe found, or null when it found none. */
export function invalidIndexText(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  const drops = names.map((name) => `DROP INDEX CONCURRENTLY IF EXISTS ${name};`).join(' ');
  return `INVALID ${names.length === 1 ? 'index' : 'indexes'} ${names.join(', ')} ${names.length === 1 ? 'remains' : 'remain'}. To remove ${names.length === 1 ? 'it' : 'them'}, run: ${drops}`;
}
