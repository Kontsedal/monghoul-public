/**
 * The COMMIT of a tab's open transaction, ended as one write ends its own (`PostgresqlWrites`):
 *
 *   recheck -> receipt `commit-pending` -> COMMIT, sent once -> receipt `committed`, `rolled-back`
 *   or `unknown` -> DISCARD ALL.
 *
 * No `await` between the recheck, the receipt step and COMMIT. A COMMIT tag is committed; an error
 * reply (a deferred constraint) or a ROLLBACK tag is rolled back; no reply in time or a lost link
 * is unknown, and the client ends. A transaction with no write has no receipt.
 */
import { PG_CANCEL_GRACE_MS } from '@shared/providers/postgresql/postgresqlLimits';
import {
  WRITE_NOT_COMMITTED,
  WRITE_NOT_RECORDED,
  WRITE_OUTCOME_UNKNOWN
} from '@shared/providers/providerErrors';
import { type ProviderError, WRITE_OUTCOME_UNKNOWN_TEXT } from '@shared/providers/sql/sqlResult';
import type { ProviderWriteReceiptsModel } from '../../writes/providerWriteReceiptsModel';
import { providerErrorOf } from '../client/postgresqlErrors';
import { RECEIPT_AFTER_COMMIT_TEXT } from '../writes/postgresqlWrites';
import type { PostgresqlSessions } from './postgresqlSessions';

export interface SessionCommitDeps {
  sessions: Pick<PostgresqlSessions, 'detach' | 'noteEnd'>;
  writeReceipts?: Pick<ProviderWriteReceiptsModel, 'markCommitPending' | 'settle'>;
}

export interface SessionCommitOutcome {
  outcome: 'committed' | 'rolled-back' | 'unknown';
  /** The sum of the transaction's DML counts, as decimal text; null when not known. */
  affectedRows: string | null;
  error?: ProviderError;
  /** The transaction wrote: what it changed needs a fresh read. */
  wrote: boolean;
  /** A note beside a committed outcome, such as one that could not be recorded. */
  notice?: string;
}

/** A link that broke says nothing of the commit. */
function lostConnection(error: unknown): boolean {
  const fields = (error ?? {}) as { code?: unknown; severity?: unknown };
  if (typeof fields.severity !== 'string') return true;
  const sqlState = fields.code;
  if (typeof sqlState !== 'string' || !/^[0-9A-Z]{5}$/.test(sqlState)) return true;
  return sqlState.startsWith('08') || sqlState === '57P01' || sqlState === '57P02';
}

/**
 * Commits the tab's open transaction. `beforeCommit` is the final recheck: a reason
 * refuses the COMMIT and rolls back. `onCommitSent` runs as COMMIT goes out. Throws the session's
 * refusal when no transaction is open or a statement runs.
 */
export async function commitSession(
  deps: SessionCommitDeps,
  tabId: string,
  hooks: {
    beforeCommit?: () => string | null;
    onCommitSent?: () => void;
    /** The longest wait for COMMIT's reply; at least the cancel grace. */
    waitMs?: number;
  } = {}
): Promise<SessionCommitOutcome> {
  const { lease, receiptId, affected } = deps.sessions.detach(tabId);
  const client = lease.client;
  const affectedRows = affected === null ? null : affected.toString();
  const wrote = receiptId !== null;
  const settle = (outcome: 'committed' | 'rolled-back' | 'unknown') => {
    if (receiptId === null) return true;
    try {
      return (
        deps.writeReceipts?.settle(
          receiptId,
          outcome,
          outcome === 'committed' ? { command: 'TRANSACTION', affectedRows } : undefined
        ) ?? false
      );
    } catch {
      return false;
    }
  };
  const rollBack = async (error: ProviderError): Promise<SessionCommitOutcome> => {
    // Each cleanup step within the grace: a stalled one ends the client.
    const clean = await within(client, 'ROLLBACK');
    const reset = clean && (await within(client, 'DISCARD ALL'));
    lease.release(reset);
    settle('rolled-back');
    deps.sessions.noteEnd(tabId, 'rolled-back');
    return { outcome: 'rolled-back', affectedRows: null, error, wrote };
  };

  // ── The commit boundary: no `await` from the recheck to COMMIT ──
  const refusal = hooks.beforeCommit?.() ?? null;
  if (refusal !== null) {
    return rollBack({ code: WRITE_NOT_COMMITTED, message: refusal, retryable: false });
  }
  let pending = true;
  if (receiptId !== null) {
    try {
      pending = deps.writeReceipts?.markCommitPending(receiptId) ?? false;
    } catch {
      pending = false;
    }
  }
  if (!pending) {
    return rollBack({
      code: WRITE_NOT_RECORDED,
      message: 'The transaction was rolled back: its commit could not be recorded first.',
      retryable: false
    });
  }
  const commit = client.query('COMMIT');
  commit.catch(() => {});
  try {
    hooks.onCommitSent?.();
  } catch {
    // The outcome does not depend on the caller's display.
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => resolve('late'), Math.max(PG_CANCEL_GRACE_MS, hooks.waitMs ?? 0));
    timer.unref?.();
  });
  let reply: { tag: string | null } | { error: unknown } | 'late';
  try {
    reply = await Promise.race([
      commit.then(
        (answer) => ({ tag: answer.command ?? null }),
        (error: unknown) => ({ error })
      ),
      late
    ]);
  } finally {
    clearTimeout(timer);
  }
  if (reply === 'late' || ('error' in reply && lostConnection(reply.error))) {
    // No conclusive reply: the transaction may have committed. The client ends.
    lease.release(false);
    settle('unknown');
    deps.sessions.noteEnd(tabId, 'unknown');
    return {
      outcome: 'unknown',
      affectedRows: null,
      error: { code: WRITE_OUTCOME_UNKNOWN, message: WRITE_OUTCOME_UNKNOWN_TEXT, retryable: false },
      wrote
    };
  }
  if ('error' in reply || reply.tag !== 'COMMIT') {
    const error =
      'error' in reply
        ? { ...providerErrorOf(reply.error, 'COMMIT'), retryable: false }
        : {
            code: 'DATABASE_ERROR',
            message: 'The server rolled the transaction back at COMMIT.',
            retryable: false
          };
    const reset = await within(client, 'DISCARD ALL');
    lease.release(reset);
    settle('rolled-back');
    deps.sessions.noteEnd(tabId, 'rolled-back');
    return { outcome: 'rolled-back', affectedRows: null, error, wrote };
  }
  // The outcome is recorded before success is reported; a failed record keeps the outcome and
  // says so.
  const recorded = settle('committed');
  // The commit is known: a DISCARD ALL that stalls ends the client, never the answer.
  const reset = await within(client, 'DISCARD ALL');
  lease.release(reset);
  deps.sessions.noteEnd(tabId, 'committed');
  return {
    outcome: 'committed',
    affectedRows,
    wrote,
    ...(recorded ? {} : { notice: RECEIPT_AFTER_COMMIT_TEXT })
  };
}

/** `sql` within the cancel grace; false when it failed or stalled. */
export async function within(
  client: { query(sql: string): Promise<unknown> },
  sql: string
): Promise<boolean> {
  const sent = client.query(sql).then(
    () => true,
    () => false
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stalled = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), PG_CANCEL_GRACE_MS);
    timer.unref?.();
  });
  try {
    return await Promise.race([sent, stalled]);
  } finally {
    clearTimeout(timer);
  }
}
