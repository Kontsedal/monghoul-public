/**
 * Why startup stopped before it changed the store, or why a stage
 * failed and left the store as it was before that stage.
 *
 * The message names tables, columns, stages, versions and file names only: never a row value, a
 * URI or a secret. The sidecar prints the code, the message and the backup on its
 * `STARTUP_FAILED` line, and exits non-zero.
 */

export type StoreStopCode =
  /** The ledger holds a stage this binary does not know, or a known stage at another place. */
  | 'STORE_UNKNOWN_STAGE'
  /**
   * A table or column v2 cannot upgrade: a missing table, another type, a ledger in the v1 file, a
   * column only v2 creates.
   */
  | 'STORE_SHAPE_CONFLICT'
  /** A trigger or a view, which a rebuild would break or drop. */
  | 'STORE_UNKNOWN_OBJECT'
  /** A file that is not SQLite, or an empty main file with a non-empty write-ahead log. */
  | 'STORE_NOT_SQLITE'
  /** The copy of the v1 store failed or did not pass `quick_check`. */
  | 'STORE_COPY_FAILED'
  /** The backup before the first pending stage could not be written; no stage ran. */
  | 'STORE_BACKUP_FAILED'
  /** A stage failed and rolled back; the earlier stages stay recorded. */
  | 'STORE_STAGE_FAILED'
  /** The transaction that creates a fresh store failed; no store file was left. */
  | 'STORE_FRESH_FAILED';

export class StoreStartupError extends Error {
  readonly code: StoreStopCode;
  /** The backup to restore, relative to the data folder; null when none returns to this store. */
  readonly backupFile: string | null;
  /** The version that wrote what this binary cannot read, when the ledger names one. */
  readonly appVersion: string | null;

  constructor(
    code: StoreStopCode,
    message: string,
    backupFile: string | null = null,
    appVersion: string | null = null,
    cause?: unknown
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'StoreStartupError';
    this.code = code;
    this.backupFile = backupFile;
    this.appVersion = appVersion;
  }
}
