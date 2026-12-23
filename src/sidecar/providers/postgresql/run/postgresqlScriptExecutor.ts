/**
 * PostgreSQL's script executor: the shared script executor with one lease
 * held for the whole script. Each statement runs on it in its own transaction, as a single run
 * does, but keeps the session (`HeldLease`); a script in Manual commit joins the tab's transaction
 * (`tabSessionScript`). RESET ALL after each statement puts the settings back, and the
 * script's own SET statements are sent again. The end of the script runs DISCARD ALL and
 * gives the lease back; a statement that left the client in a state that is not known stops the
 * script, and the client is ended.
 */
import { PG_CANCEL_GRACE_MS } from '@shared/providers/postgresql/postgresqlLimits';
import { POSTGRESQL_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { SqlColumn } from '@shared/providers/sql/sqlResult';
import { postgresqlTarget } from '../../../operations/activity/postgresqlTarget';
import {
  createSqlScriptExecutor,
  type SqlScriptExecutorDeps
} from '../../sql/run/sqlScriptExecutor';
import type { SqlScriptInput, SqlScriptSession } from '../../sql/run/sqlScriptRunner';
import type { HeldLease, PostgresqlLease, PostgresqlLeases } from '../client/postgresqlLeases';
import type { PostgresqlSessions } from '../sessions/postgresqlSessions';
import type { PostgresqlRunProfile } from './postgresqlExecutor';

/**
 * The PostgreSQL profile of a script's run: the route resolved it with PostgreSQL's adapter, which
 * the coordinator selects by the request's provider (`queryRunCoordinatorRegistry.unit.test.ts`).
 */
const profileOf = (input: SqlScriptInput) => input.profile as unknown as PostgresqlRunProfile;

/** `sql` (DISCARD ALL, RESET ALL or a kept SET) within the grace; false when it failed or stalled. */
async function settle(lease: PostgresqlLease, sql: string, values?: string[]): Promise<boolean> {
  const reset = lease.client.query(sql, values).then(
    () => true,
    () => false
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stalled = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), PG_CANCEL_GRACE_MS);
    timer.unref?.();
  });
  try {
    return await Promise.race([reset, stalled]);
  } finally {
    clearTimeout(timer);
  }
}

/** The script's session: one lease of its database, held until the script ends. */
export function postgresqlScriptSession(leases: Pick<PostgresqlLeases, 'acquire'>) {
  return async (input: SqlScriptInput, signal: AbortSignal): Promise<SqlScriptSession> => {
    const lease = await leases.acquire(profileOf(input).target, input.request.database, signal);
    let clean = true;
    /** The script's SET and RESET commands, in order. */
    const kept: { text: string; values?: string[] }[] = [];
    const held: HeldLease = {
      lease,
      done: (ok) => {
        if (!ok) clean = false;
      },
      keep: (command) => {
        kept.push(command);
      }
    };
    let ended = false;
    return {
      policy: { held },
      usable: () => clean,
      // RESET ALL after each statement, then the script's own SET statements again:
      // a set_config inside a statement does not reach the next one, and a
      // SET of the script lasts to its end. A replay that fails makes the session not usable.
      async reset() {
        if (clean) clean = await settle(lease, 'RESET ALL');
        for (const command of kept) {
          if (!clean) break;
          clean = await settle(lease, command.text, command.values);
        }
      },
      async end() {
        if (ended) return;
        ended = true;
        if (clean) clean = await settle(lease, 'DISCARD ALL');
        lease.release(clean);
      }
    };
  };
}

/**
 * The session of a script that runs in its tab's open transaction: no lease of its own.
 * Each statement joins the tab's transaction (`session`, `sessionTab`), its SET lasts in the
 * transaction, and the script is usable while the transaction is open.
 */
function tabSessionScript(
  sessions: Pick<PostgresqlSessions, 'snapshot'>,
  tabId: string
): SqlScriptSession {
  return {
    policy: { session: true, sessionTab: tabId },
    usable: () => sessions.snapshot(tabId).state === 'open',
    async end() {}
  };
}

/** A column of the summary table: `int8` or `text`, as the server writes them. */
export function postgresqlSummaryColumn(
  ordinal: number,
  name: string,
  category: 'integer' | 'text'
): SqlColumn {
  const integer = category === 'integer';
  return {
    id: `c${ordinal}`,
    ordinal,
    name,
    typeOid: integer ? 20 : 25,
    typeName: integer ? 'int8' : 'text',
    format: 'postgres-text',
    category
  };
}

export function createPostgresqlScriptExecutor(
  deps: Omit<SqlScriptExecutorDeps, 'providerId' | 'open' | 'column' | 'logTarget' | 'recorded'> & {
    leases: Pick<PostgresqlLeases, 'acquire'>;
    /** The tabs' open transactions, which a script in Manual commit joins. */
    sessions?: Pick<PostgresqlSessions, 'snapshot'>;
  }
) {
  const { leases, sessions, ...rest } = deps;
  const leaseSession = postgresqlScriptSession(leases);
  return createSqlScriptExecutor({
    ...rest,
    providerId: POSTGRESQL_PROVIDER_ID,
    open: async (input, signal) =>
      input.policy.inSession && sessions && input.tabId
        ? tabSessionScript(sessions, input.tabId)
        : leaseSession(input, signal),
    column: postgresqlSummaryColumn,
    logTarget: (input) =>
      postgresqlTarget(
        { id: input.profile.id, name: input.profile.name, configRevision: input.configRevision },
        input.request.database,
        input.request.schema
      )
  });
}
