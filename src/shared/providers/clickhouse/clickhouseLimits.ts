/**
 * The ClickHouse limits and defaults. The
 * result cap and the byte bounds are every SQL engine's (`../sql/sqlLimits.ts`).
 */

/** The HTTP interface's ports: 8123 plain, 8443 with TLS. The port follows TLS until typed. */
export const CH_PORT = { min: 1, max: 65_535, http: 8123, https: 8443 } as const;

/** The database and the user a new profile names until the user edits them. */
export const CH_DEFAULT_DATABASE = 'default';
export const CH_DEFAULT_USER = 'default';

export const CH_CONNECT_TIMEOUT_MS = { min: 1_000, max: 120_000, default: 10_000 } as const;

/** The query timeout, sent as `max_execution_time`; the client deadline is 2 s past it. */
export const CH_QUERY_TIMEOUT_MS = { min: 1_000, max: 600_000, default: 30_000 } as const;
export const CH_CLIENT_DEADLINE_EXTRA_MS = 2_000;

/** Requests of one profile in flight; more wait in the lease queue with Stop. */
export const CH_PROFILE_REQUESTS = 4;

/** The objects of one catalog page. */
export const CH_CATALOG_PAGE = { default: 200, max: 500 } as const;

/** The databases a new profile's tree hides: never the profile's own database. */
export const CH_SYSTEM_DATABASES = ['system', 'INFORMATION_SCHEMA', 'information_schema'] as const;

/**
 * The limits of a grid edit batch: fewer changes than PostgreSQL's
 * 100, because one mutation rewrites every data part that holds a changed row.
 */
export const CH_MUTATION_LIMITS = {
  changes: 50,
  batchBytes: 4 * 1024 * 1024,
  cellBytes: 1024 * 1024
} as const;
