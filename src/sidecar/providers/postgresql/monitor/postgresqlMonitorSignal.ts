/**
 * Cancel and Terminate of a PostgreSQL session from the Cluster Monitor.
 *
 * The signal names its session by the pid and the `backend_start` the Live list showed, so a pid
 * that a new session took since then does not match. The match and the signal are one statement.
 * A session of the monitor itself, and the reading backend, never match.
 *
 * The caller judges the profile first: a read-only profile refuses before any statement, and a
 * write-protected one refuses without the user's confirm (`bypassWriteProtection`), as MongoDB's
 * `killOp` does. The server reads the session's own database for that refusal, so the renderer
 * cannot name another one.
 *
 * `true` from `pg_cancel_backend` or `pg_terminate_backend` means the signal was sent, not that
 * the statement or the session ended; the next sample shows that. No operation row and no log row
 * record a signal; the app log names the pid and the outcome, never the query text.
 */
import { SECTION_ROLLBACK_SQL, SECTION_SAVEPOINT_SQL } from './postgresqlMonitorSql';

/** The part of a metadata client the signal uses. */
export interface SignalClient {
  query(sql: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

/** What the renderer sends: the session as the Live list showed it, and the action. */
export interface SessionSignalInput {
  pid: number;
  /** `backend_start` of the session, as an ISO time with milliseconds. */
  backendStart: string;
  action: 'cancel' | 'terminate';
}

/**
 * The outcome of one signal. `requested`: PostgreSQL sent it. `ended`: no client session has that
 * pid and start any more. `own`: the session is the monitor's. `protected`: the profile is
 * write-protected and the user did not confirm; `database` is the session's own. `denied`: the
 * role may not signal the session (SQLSTATE 42501).
 */
export type SessionSignalOutcome =
  | { kind: 'requested' }
  | { kind: 'ended' }
  | { kind: 'own' }
  | { kind: 'protected'; database: string }
  | { kind: 'denied' };

/**
 * The backend of the pid, as the role sees it: its database, whether the role may read it, whether
 * it is the client session the Live list showed (the same start), and whether it is the monitor's
 * own. `$3` is the monitor's marker (`monitorApplicationName`). `backend_start` compares at
 * milliseconds, the precision of the time the Live list sent.
 */
export const SIGNAL_TARGET_SQL = `SELECT a.datname AS database,
  a.backend_type IS NULL AS hidden,
  (a.backend_type = 'client backend'
    AND pg_catalog.date_trunc('milliseconds', a.backend_start) = $2::timestamptz) AS matches,
  (a.application_name = $3::text OR a.pid = pg_catalog.pg_backend_pid()) AS own
FROM pg_catalog.pg_stat_activity a
WHERE a.pid = $1::integer`;

/** A boolean column, as `pg` gives it with the text types of a metadata client. */
function truthy(value: unknown): boolean {
  return value === true || value === 't';
}

/** The match and the signal in one statement: no row is a session that ended. */
function signalSql(fn: 'pg_cancel_backend' | 'pg_terminate_backend'): string {
  return `SELECT pg_catalog.${fn}(a.pid) AS signalled
FROM pg_catalog.pg_stat_activity a
WHERE a.pid = $1::integer
  AND pg_catalog.date_trunc('milliseconds', a.backend_start) = $2::timestamptz
  AND a.backend_type = 'client backend'
  AND a.application_name IS DISTINCT FROM $3::text
  AND a.pid <> pg_catalog.pg_backend_pid()`;
}

/** Drops the transaction's cached activity, so the next read of `pg_stat_activity` is fresh. */
export const CLEAR_ACTIVITY_SNAPSHOT_SQL = 'SELECT pg_catalog.pg_stat_clear_snapshot()';

export const CANCEL_SESSION_SQL = signalSql('pg_cancel_backend');
export const TERMINATE_SESSION_SQL = signalSql('pg_terminate_backend');

/**
 * One signal on a metadata client, after the session limits. `writeProtected` is the profile's
 * protection, and `bypass` the user's confirm of it.
 */
export async function signalSession(
  client: SignalClient,
  input: SessionSignalInput,
  marker: string,
  writeProtected: boolean,
  bypass: boolean
): Promise<SessionSignalOutcome> {
  const params = [input.pid, input.backendStart, marker];
  const target = (await client.query(SIGNAL_TARGET_SQL, params)).rows[0] as
    | { database?: unknown; hidden?: unknown; matches?: unknown; own?: unknown }
    | undefined;
  if (!target) return { kind: 'ended' };
  // A backend of another role the role may not read: it may not signal it either.
  if (truthy(target.hidden)) return { kind: 'denied' };
  if (!truthy(target.matches)) return { kind: 'ended' };
  if (truthy(target.own)) return { kind: 'own' };
  if (writeProtected && !bypass) {
    return { kind: 'protected', database: String(target.database ?? '') };
  }
  // After a savepoint: a refused signal rolls back to it, and the transaction ends cleanly.
  await client.query(SECTION_SAVEPOINT_SQL);
  try {
    // A transaction keeps the activity it read first: the guarded signal must read it again, or a
    // backend that ended after the check still looks alive. A narrow race stays: between this read
    // and the signal a pid can end and be given to a new backend, and PostgreSQL signals by pid
    // only.
    await client.query(CLEAR_ACTIVITY_SNAPSHOT_SQL);
    const sql = input.action === 'cancel' ? CANCEL_SESSION_SQL : TERMINATE_SESSION_SQL;
    const row = (await client.query(sql, params)).rows[0] as { signalled?: unknown } | undefined;
    const signalled = row?.signalled === true || row?.signalled === 't';
    return signalled ? { kind: 'requested' } : { kind: 'ended' };
  } catch (error) {
    await client.query(SECTION_ROLLBACK_SQL);
    if ((error as { code?: unknown } | null)?.code === '42501') return { kind: 'denied' };
    throw error;
  }
}
