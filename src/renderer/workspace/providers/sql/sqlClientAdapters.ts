/**
 * The client's parts of each SQL engine: what the provider-query tab asks by the result's or the
 * tab's engine instead of testing a provider ID. PostgreSQL's plan is a `QUERY PLAN` JSON result
 * that MongoDB's Explain view draws. An engine with no `planShape` here has no plan view.
 *
 * The plan readers are not here: they load with the first result of a plan's shape
 * (`sqlPlanReaders.ts`), so the boot does not read the plan models.
 */

import {
  CLICKHOUSE_EXPLAIN_KINDS,
  clickhouseExplainKindOf,
  isClickhouseExplainShape
} from '@shared/providers/clickhouse/clickhouseExplain';
import { CH_MUTATION_LIMITS } from '@shared/providers/clickhouse/clickhouseLimits';
import { PG_MUTATION_LIMITS } from '@shared/providers/postgresql/postgresqlEdit';
import {
  EXPLAIN_ESTIMATE,
  isPostgresqlPlanShape,
  postgresqlExplainPrefix
} from '@shared/providers/postgresql/postgresqlExplain';
import type { SqlExplainRequest } from '@shared/providers/sql/sqlExplain';
import type { SqlColumn, SqlResult } from '@shared/providers/sql/sqlResult';
import { isSqlitePlanShape, SQLITE_EXPLAIN_PREFIX } from '@shared/providers/sqlite/sqliteExplain';
import {
  type ColumnLookOf,
  clickhouseColumnLook,
  neutralColumnLook,
  PLAIN_LOOK,
  postgresqlColumnLook,
  type SqlColumnLook
} from './sqlColumnLook';

/**
 * How an engine applies a grid batch: the review and the outcome say these facts, and the
 * draft keeps the engine's rules.
 */
export interface SqlGridEdits {
  /**
   * The batch runs in one transaction (PostgreSQL). ClickHouse has no transactions: each stage
   * commits on its own, so a batch can end in part.
   */
  readonly transaction: boolean;
  /** The most changes one review takes: PostgreSQL 100, ClickHouse 50. */
  readonly changes: number;
  /** An update may set DEFAULT. ClickHouse and SQLite take DEFAULT only in a new row. */
  readonly updateDefault: boolean;
  /**
   * What the true and false choice writes: the words of a `boolean` or `Bool` type (PostgreSQL,
   * ClickHouse), or 1 and 0 in a column whose declared type has BOOL in it (SQLite, which has no
   * boolean). `providerQuery.editValue.ts` reads it.
   */
  readonly booleans: 'words' | 'bits';
}

export interface SqlClientAdapter {
  /**
   * The result has the shape of the engine's plan. The plan's reader (`sqlPlanReaders.ts`) loads
   * for such a result and then reads it; a result of another shape is no plan.
   */
  readonly planShape?: (result: SqlResult) => boolean;
  /**
   * The catalog the draft reads for its target picker, its completion and its
   * Browse relation: PostgreSQL's databases, schemas and relations, or
   * ClickHouse's databases and their tables. An engine with none lists no targets and completes
   * only keywords.
   */
  readonly catalog?: 'postgresql' | 'clickhouse' | 'sqlite';
  /** The engine has a schema level under a database: the toolbar shows the schema picker. */
  readonly schemas?: boolean;
  /** How the engine applies a grid batch; absent for an engine with no grid edits. */
  readonly gridEdits?: SqlGridEdits;
  /** A column's token color and instant format beyond its category. */
  readonly columnLook?: (column: SqlColumn) => SqlColumnLook;
  /**
   * The text Explain put before a statement for its request: the client rebuilds
   * the executed text from the run's answer, for Show executed. PostgreSQL's prefix follows the
   * request's options; ClickHouse and SQLite have one prefix each.
   */
  readonly explainPrefix?: (request: SqlExplainRequest | undefined) => string;
  /**
   * The engine's writes take no query parameter: the sidecar refuses one
   * at once, so the strip asks for no value of a write.
   */
  readonly writesTakeNoValues?: boolean;
  /** The engine runs a script, every statement of the text in order. */
  readonly scripts?: boolean;
  /** A tab can hold a Manual-commit transaction. */
  readonly sessions?: boolean;
  /**
   * The engine's Explain menu: PostgreSQL's mode and options, ClickHouse's kinds. Absent:
   * Explain has no menu (SQLite).
   */
  readonly explainOptions?: 'postgresql' | 'clickhouse';
}

/** Explain's title when the request runs a read to measure it. */
export const EXPLAIN_RUNS_TITLE =
  'Show the plan. A read runs to measure its rows and times. A data change does not run.';

/** Explain's title when the request runs nothing. */
export const EXPLAIN_TITLE = 'Show the plan of the statement without running it';

/** Where a run's statement sat and what its Explain asked for: a run's answer or its placement. */
export interface ExplainPlace {
  prefixUtf16: number;
  explain?: SqlExplainRequest;
}

/**
 * What a rerun of a result sends for its Explain: none, or Explain with the
 * request the run named, so the rerun asks the same plan. A run that named none (an older result)
 * sends Explain alone, and the connection's choice applies.
 */
export function explainRequestOf(place: ExplainPlace): {
  explain?: true;
  explainRequest?: SqlExplainRequest;
} {
  if (place.prefixUtf16 <= 0) return {};
  return place.explain ? { explain: true, explainRequest: place.explain } : { explain: true };
}

const POSTGRESQL_GRID_EDITS: SqlGridEdits = {
  transaction: true,
  changes: PG_MUTATION_LIMITS.changes,
  updateDefault: true,
  booleans: 'words'
};

const ADAPTERS: Readonly<Record<string, SqlClientAdapter>> = {
  postgresql: {
    planShape: isPostgresqlPlanShape,
    catalog: 'postgresql',
    schemas: true,
    columnLook: postgresqlColumnLook,
    explainPrefix: (request) => postgresqlExplainPrefix(request ?? EXPLAIN_ESTIMATE),
    scripts: true,
    sessions: true,
    explainOptions: 'postgresql',
    gridEdits: POSTGRESQL_GRID_EDITS
  },
  clickhouse: {
    // The JSON plan of a Plan, or the tree of an Analyze.
    planShape: isClickhouseExplainShape,
    catalog: 'clickhouse',
    gridEdits: {
      transaction: false,
      changes: CH_MUTATION_LIMITS.changes,
      updateDefault: false,
      booleans: 'words'
    },
    columnLook: clickhouseColumnLook,
    // The kind's prefix; a request no kind names keeps the Plan's.
    explainPrefix: (request) =>
      (clickhouseExplainKindOf(request) ?? CLICKHOUSE_EXPLAIN_KINDS[0])?.prefix ?? '',
    explainOptions: 'clickhouse',
    writesTakeNoValues: true,
    scripts: true
  },
  sqlite: {
    planShape: isSqlitePlanShape,
    catalog: 'sqlite',
    explainPrefix: () => SQLITE_EXPLAIN_PREFIX,
    scripts: true,
    // One transaction a batch, as PostgreSQL's; SQLite has no DEFAULT in an UPDATE, and
    // no boolean type: a BOOL column takes 1 and 0.
    gridEdits: {
      transaction: true,
      changes: PG_MUTATION_LIMITS.changes,
      updateDefault: false,
      booleans: 'bits'
    }
  }
};

/** The client parts of an engine, or undefined for one this build has none of. */
export function sqlClientAdapterOf(providerId: string | undefined): SqlClientAdapter | undefined {
  return providerId === undefined ? undefined : ADAPTERS[providerId];
}

/** The grid batch rules of `providerId`'s engine; PostgreSQL's for an engine with none. */
export function sqlGridEditsOf(providerId: string | undefined): SqlGridEdits {
  return sqlClientAdapterOf(providerId)?.gridEdits ?? POSTGRESQL_GRID_EDITS;
}

/** One `ColumnLookOf` an engine, kept, so a memo on it holds. */
const LOOKS = new Map<string | undefined, ColumnLookOf>();

/** The grid's column look of `providerId`; the neutral look for an engine with none, or none. */
export function columnLookOf(providerId: string | undefined): ColumnLookOf {
  let look = LOOKS.get(providerId);
  if (!look) {
    const own = sqlClientAdapterOf(providerId)?.columnLook;
    look = own ? (column) => own(column) : neutralColumnLook;
    LOOKS.set(providerId, look);
  }
  return look;
}

/** A column's look in a result of `providerId`; the plain look for an engine with none. */
export function sqlColumnLookOf(providerId: string | undefined, column: SqlColumn): SqlColumnLook {
  return sqlClientAdapterOf(providerId)?.columnLook?.(column) ?? PLAIN_LOOK;
}

/** The Explain prefix of a run's statement, from its request; '' for a plain run. */
export function explainPrefixOf(providerId: string | undefined, place: ExplainPlace): string {
  if (place.prefixUtf16 <= 0) return '';
  return sqlClientAdapterOf(providerId)?.explainPrefix?.(place.explain) ?? '';
}
