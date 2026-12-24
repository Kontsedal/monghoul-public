/**
 * The PostgreSQL limits and lifecycle defaults: the one constants module. The Zod schemas, the
 * form's bounds, the tests and the executor read these values; none keeps its own copy. They do not
 * change any MongoDB limit. The result cap and the byte bounds every SQL engine shares are in
 * `../sql/sqlLimits.ts`.
 */

/** A server port. */
export const PG_PORT = { min: 1, max: 65_535, default: 5432 } as const;

/** The database a new profile names until the user edits it. */
export const PG_DEFAULT_DATABASE = 'postgres';

export const PG_CONNECT_TIMEOUT_MS = { min: 1_000, max: 120_000, default: 10_000 } as const;

/** The query timeout, in milliseconds. This release has no unlimited choice. */
export const PG_QUERY_TIMEOUT_MS = { min: 1_000, max: 600_000, default: 30_000 } as const;

/** The rows of one cursor read. */
export const PG_CURSOR_BATCH_ROWS = 64;

/** User query leases of one profile, across its databases; more calls wait in order. */
export const PG_PROFILE_QUERY_LEASES = 4;
/** User query leases of the app. */
export const PG_GLOBAL_QUERY_LEASES = 16;
/** Queued requests of one profile, and of the app; more fail with `PROVIDER_BUSY`. */
export const PG_QUEUE = { perProfile: 32, global: 128 } as const;

/** The clients of one database pool, and their idle times in milliseconds. */
export const PG_POOL = {
  maxClients: 4,
  clientIdleMs: 30_000,
  contextIdleMs: 5 * 60_000,
  controlClientIdleMs: 60_000
} as const;

/** How long cached catalog metadata stays fresh, in milliseconds. */
export const PG_METADATA_CACHE_MS = 60_000;
/** The resources of one catalog page. */
export const PG_CATALOG_PAGE = { default: 200, max: 500 } as const;

/** Request and SQL cancellation and cleanup, then the data client is discarded. */
export const PG_CANCEL_GRACE_MS = 2_000;
/** A control command's connect and command deadline. */
export const PG_CONTROL_DEADLINE_MS = 2_000;
