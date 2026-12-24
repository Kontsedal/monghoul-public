/**
 * A run's session settings and its cancellation identity.
 *
 * A transaction-mode pooler can give each transaction a different backend, and a session-level
 * SET can leak to another client's backend there. So a run sets its value formats and its label
 * with `set_config(..., true)`, which lasts to the end of its own transaction, and captures its
 * identity in the same transaction: the backend's PID, the backend's start time and the
 * transaction's start time.
 *
 * Stop does not use `pg`'s `Client#cancel` (undocumented; it reads the deprecated `activeQuery`).
 * A control client runs `pg_cancel_backend` on the one `pg_stat_activity` row whose PID, backend
 * start and transaction start all match the run. User SQL can change the label with SET, so the
 * label is for people who read `pg_stat_activity`, not for the match; nothing in the run can
 * change the transaction start, and a later run on the same backend has another one. A sent
 * signal is not proof that the query stopped. The match and the signal are two steps: through a
 * pooler, a backend that starts another client's transaction between them gets the signal. The
 * window is microseconds wide, and is accepted.
 */
import { createHash } from 'node:crypto';
import type { ClientBase } from 'pg';

/** The label's prefix. The label is the prefix and 22 characters: 35 bytes, under the 63 kept. */
export const RUN_LABEL_PREFIX = 'monghoul-run-';

/** The run's backend and transaction, as the control client finds them. */
export type RunIdentity = {
  pid: number;
  /** The backend's start time in microseconds since the epoch, as decimal text. */
  backendStartMicros: string;
  /** The run transaction's start time in microseconds since the epoch, as decimal text. */
  transactionStartMicros: string;
  applicationName: string;
  /** The server's `server_version_num`, for the version gate. */
  serverVersion: number;
};

/**
 * The run label of an operation ID: the prefix and the first 22 characters of the ID's SHA-256 in
 * base64url. Any operation ID fits, an MCP client's ID of
 * 75 characters too, and the server never truncates the label.
 */
export function runLabelOf(operationId: string): string {
  if (operationId.length === 0) throw new Error('A run label needs an operation ID.');
  const digest = createHash('sha256').update(operationId, 'utf8').digest('base64url');
  return `${RUN_LABEL_PREFIX}${digest.slice(0, 22)}`;
}

/**
 * Sets the run's transaction-local formats, label and optional search path, and answers its
 * identity. The client must be inside the run's transaction: outside one, `set_config(..., true)`
 * lasts one statement. `searchPath` is the full value, its names already quoted by the caller.
 *
 * The read of `pg_stat_activity` makes the server keep an activity snapshot to the end of the
 * transaction, so user SQL in the run would read stale rows. The read sits in the
 * FROM clause, which runs before the select list, and the select list then clears the snapshot.
 */
export async function beginRunSession(
  client: ClientBase,
  label: string,
  /**
   * `local: false`: the settings last for the session, for a command that runs outside a
   * transaction block; the caller resets them after it (DISCARD ALL or RESET ALL).
   */
  options: { searchPath?: string; local?: boolean } = {}
): Promise<RunIdentity> {
  const { rows } = await client.query<{
    pid: number;
    started: string;
    xact: string;
    version: number;
  }>(
    `SELECT set_config('application_name', $1, $3),
            set_config('TimeZone', 'UTC', $3),
            set_config('DateStyle', 'ISO, YMD', $3),
            set_config('IntervalStyle', 'iso_8601', $3),
            set_config('bytea_output', 'hex', $3),
            set_config('standard_conforming_strings', 'on', $3),
            set_config('search_path', coalesce($2, current_setting('search_path')), $3),
            me.pid,
            me.started,
            (extract(epoch FROM transaction_timestamp()) * 1000000)::bigint::text AS xact,
            current_setting('server_version_num')::int AS version,
            pg_stat_clear_snapshot()
       FROM (SELECT pid, (extract(epoch FROM backend_start) * 1000000)::bigint::text AS started
               FROM pg_stat_activity WHERE pid = pg_backend_pid()) AS me`,
    [label, options.searchPath ?? null, options.local !== false]
  );
  const row = rows[0];
  if (!row?.started) throw new Error('The run could not read its backend identity.');
  return {
    pid: row.pid,
    backendStartMicros: row.started,
    transactionStartMicros: row.xact,
    applicationName: label,
    serverVersion: row.version
  };
}

/**
 * `signal-sent`: the server took the cancel signal. `no-match`: no backend runs this run's
 * transaction now, because it ended or never began.
 */
export type CancelSignal = 'signal-sent' | 'no-match';

/** Sends a cancel signal to the run's backend through a control client. */
export async function cancelRun(control: ClientBase, run: RunIdentity): Promise<CancelSignal> {
  const { rows } = await control.query<{ sent: boolean }>(
    `SELECT pg_cancel_backend(pid) AS sent
       FROM pg_stat_activity
      WHERE pid = $1
        AND (extract(epoch FROM backend_start) * 1000000)::bigint = $2::bigint
        AND (CASE WHEN $3::bigint = 0
                  -- A command outside a transaction block: its run label, which no
                  -- other run of the session carries, since DISCARD ALL or RESET ALL clears it.
                  THEN application_name = $4
                  ELSE (extract(epoch FROM xact_start) * 1000000)::bigint = $3::bigint
             END)`,
    [run.pid, run.backendStartMicros, run.transactionStartMicros, run.applicationName]
  );
  return rows[0]?.sent ? 'signal-sent' : 'no-match';
}
