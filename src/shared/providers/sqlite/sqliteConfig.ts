/**
 * The SQLite profile configuration that `connections.provider_config` holds.
 * A file has no host, user, password, TLS
 * or SSH, so the configuration is the file's absolute path and the run settings. The renderer never
 * sends the path: a save sends a dialog grant, and the sidecar redeems it. The strict
 * schema is `sqliteConfigSchema` (`sidecar/providers/sqlite/sqliteConfigSchema.ts`).
 */

/** The version this build writes into `connections.provider_config_version`. */
export const SQLITE_CONFIG_VERSION = 1;

export interface SqliteConfig {
  version: typeof SQLITE_CONFIG_VERSION;
  /** The file's absolute path, from the grant of the save that set it. */
  path: string;
  /** The time a statement may run; the host process is killed at the deadline. */
  queryTimeoutMs: number;
  resultCap: number;
  /** A read-only profile opens the file read-only, so SQLite refuses every write. */
  accessMode: 'read-only' | 'read-write';
  /** Run on open: absent is on; only an explicit off is stored. */
  autoRunOnOpen?: boolean;
  /** Stage grid edits in a draft (absent is on); off writes each edit when it is saved. */
  stageEdits?: boolean;
}

/** A SQLite configuration as the renderer sends it: everything but the path. */
export type SqliteConfigInput = Omit<SqliteConfig, 'path'>;

/** Whether a SQL profile's configuration is a file's: it has a path and no host. Pure. */
export function isFileConfig(config: object): config is SqliteConfig {
  return 'path' in config && !('host' in config);
}
