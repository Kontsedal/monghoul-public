/**
 * The SQL native request of every SQL engine. The server builds it. Its shape is PostgreSQL's,
 * with the provider as its tag: `schema` is editor context, not a security limit, and NULL means
 * the session's default (an engine with no schema level, such as ClickHouse, always sends NULL);
 * `parameters` holds the draft's bound values: a run sends those its statement uses, and the text
 * keeps its placeholders. Each engine's strict schema is in `sidecar/providers/`
 * (`postgresqlRequestSchema.ts`, `sql/run/sqlRequestSchema.ts`).
 */

/**
 * The SQL engines. A `test-` ID is a test provider's (`tests/helpers/`): no production registry
 * holds one, and the type keeps it apart from `mongodb`.
 */
export type SqlProviderId = 'postgresql' | 'clickhouse' | 'sqlite' | `test-${string}`;

export interface SqlRequest {
  version: 1;
  providerId: SqlProviderId;
  kind: 'sql';
  database: string;
  schema: string | null;
  text: string;
  parameters: SqlParameter[];
}

/**
 * A bound value of a request. An entry that is absent means "not entered", so
 * `text: null` is SQL NULL and `''` the empty string.
 */
export interface SqlParameter {
  /**
   * PostgreSQL: "1" and "2" for `$1` and `$2`. ClickHouse: the name of `{name:Type}`. Absent or
   * null: positional, entry `i` is PostgreSQL's `$i+1`.
   */
  name?: string | null;
  /** Kept as stored and never sent: the `pg` driver binds no type, the server infers it. */
  typeOid: number | null;
  /** The value as text; null is SQL NULL. */
  text: string | null;
}

/**
 * The first SQL engine: a stored row that names no SQL engine is its, and a call that names none
 * (the editor's analysis) asks it.
 */
export const DEFAULT_SQL_PROVIDER_ID: SqlProviderId = 'postgresql';

/** The test SQL providers a test registered: none in a production process. */
const testProviders = new Set<string>();

/**
 * Registers a test SQL provider (`test-` and a lowercase name). Only a test calls it, so a
 * production store's `test-` row decodes as no SQL engine.
 */
export function registerTestSqlProvider(providerId: string): void {
  if (!/^test-[a-z0-9-]+$/.test(providerId)) {
    throw new Error(`A test SQL provider ID is test- and a lowercase name: ${providerId}`);
  }
  testProviders.add(providerId);
}

/** Whether a provider ID names a test SQL provider a test registered. */
export function isTestSqlProviderId(providerId: string | undefined): boolean {
  return providerId !== undefined && testProviders.has(providerId);
}

/** Whether a provider ID names a SQL engine (a registered test provider included). */
export function isSqlProviderId(providerId: string | undefined): providerId is SqlProviderId {
  return (
    providerId === 'postgresql' ||
    providerId === 'clickhouse' ||
    providerId === 'sqlite' ||
    isTestSqlProviderId(providerId)
  );
}
