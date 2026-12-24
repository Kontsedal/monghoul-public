/**
 * The SQLite limits and defaults. The result cap and the byte bounds are every SQL engine's (`../sql/sqlLimits.ts`).
 */

/** The query timeout: the host process is killed at the deadline, and it is the busy timeout. */
export const SQLITE_QUERY_TIMEOUT_MS = { min: 1_000, max: 600_000, default: 30_000 } as const;

/** Host processes of one profile; more runs wait in the admission queue with Stop. */
export const SQLITE_PROFILE_HOSTS = 4;

/** The objects one listing of a file shows; a file with more lists this many. */
export const SQLITE_CATALOG_OBJECTS_MAX = 20_000;

/** An idle host process ends after this time. */
export const SQLITE_HOST_IDLE_MS = 60_000;

/** The file types the Open and New file dialogs offer. */
export const SQLITE_FILE_EXTENSIONS = ['db', 'sqlite', 'sqlite3', 'db3'] as const;
