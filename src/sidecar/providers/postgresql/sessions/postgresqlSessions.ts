/**
 * Manual-commit sessions: one open transaction per tab on a pinned lease. Statements take the lease
 * one at a time; an unclean return ends the session `lost`. Nothing here commits: every other end
 * rolls back, and the server's idle timeout is a backstop a minute past the app's.
 */
import { PG_CANCEL_GRACE_MS } from '@shared/providers/postgresql/postgresqlLimits';
import type { SqlSessionErrorCode } from '@shared/providers/sql/sqlSession';
import { logger } from '../../../platform/logger';
import type { PostgresqlTarget } from '../client/postgresqlContexts';
import type { HeldLease, PostgresqlLease } from '../client/postgresqlLeases';

/** How long an open transaction may wait for its next statement before it rolls back. */
const PG_SESSION_IDLE_MS = 10 * 60_000;

/** The most open sessions of one profile: they hold leases, and a profile has four. */
export const PG_SESSIONS_PER_PROFILE = 2;

/** Why a session ended. */
export type PostgresqlSessionEnd =
  'committed' | 'rolled-back' | 'unknown' | 'idle' | 'lost' | 'closed' | 'shutdown' | 'tab-closed';

/** A tab's session as the window shows it. */
export type PostgresqlSessionSnapshot =
  | { state: 'none'; ended?: PostgresqlSessionEnd; manual?: true }
  | {
      state: 'open';
      /** The tab is in Manual commit. */
      manual?: true;
      openedAt: number;
      busy: boolean;
      connectionId: string;
      database: string;
      wrote: boolean;
      /** The rows its data changes changed, as decimal text; null when a count was not known. */
      affectedRows: string | null;
    };

/** A session refusal, with a code the route maps. */
class PostgresqlSessionError extends Error {
  readonly code: SqlSessionErrorCode;
  constructor(code: PostgresqlSessionError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

const SESSION_LIMIT_TEXT = `A connection holds at most ${PG_SESSIONS_PER_PROFILE} open transactions. Commit or roll back one first.`;
const SESSION_NONE_TEXT = 'No transaction is open in this tab.';
const SESSION_BUSY_TEXT = 'A statement runs in this transaction. Stop it first.';
const SESSION_COMMITTING_TEXT = "The transaction's COMMIT is on its way; wait for its answer.";

export interface PostgresqlSessionsDeps {
  acquire(
    target: PostgresqlTarget,
    database: string,
    signal?: AbortSignal
  ): Promise<PostgresqlLease>;
  /** Hears each change of a tab's session, for the window's event. */
  onChanged?(tabId: string, snapshot: PostgresqlSessionSnapshot): void;
  /** Settles the receipt of a transaction that ends without COMMIT; never throws. */
  settleRolledBack?(operationId: string): void;
  now?(): number;
  idleMs?: number;
}

interface Session {
  tabId: string;
  connectionId: string;
  database: string;
  lease: PostgresqlLease;
  openedAt: number;
  /** The run that holds the lease now, until its `done`. */
  holder: Promise<void> | null;
  idle: ReturnType<typeof setTimeout> | null;
  onLost: () => void;
  /** The transaction's receipt, registered at its first write (S10.1). */
  receiptId: string | null;
  /** The sum of the DML counts so far; null once a count was not known. */
  affected: bigint | null;
  /** A non-maintenance DDL ran; failed statements roll back to their savepoint and never set it. */
  catalogChanged: boolean;
  /** The savepoints the session named, for the next one's name. */
  savepoints: number;
  /** Its COMMIT is out (S10.2): the session stays, and no run, rollback or end takes it. */
  committing: boolean;
}

/** What a COMMIT of a detached session needs (S10.2). */
export interface DetachedSession {
  lease: PostgresqlLease;
  receiptId: string | null;
  affected: bigint | null;
}

/** `sql` within the grace; false when it failed or stalled. */
async function within(lease: PostgresqlLease, sql: string): Promise<boolean> {
  const sent = lease.client.query(sql).then(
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

export class PostgresqlSessions {
  private readonly deps: PostgresqlSessionsDeps;
  private readonly sessions = new Map<string, Session>();
  /** The last end of each tab whose session ended, until its next BEGIN. */
  private readonly ended = new Map<string, PostgresqlSessionEnd>();
  private readonly manualTabs = new Set<string>();
  /** BEGINs in flight per tab; each holds tab and profile places and can be cancelled. */
  private readonly opening = new Map<string, { connectionId: string; cancelled: boolean }>();

  constructor(deps: PostgresqlSessionsDeps) {
    this.deps = deps;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** An open transaction or a BEGIN in flight. */
  active(tabId: string): boolean {
    return this.sessions.has(tabId) || this.opening.has(tabId);
  }

  /** Kept by the sidecar, so a reload or window move keeps Manual commit. */
  setManual(tabId: string, manual: boolean): void {
    if (manual === this.manualTabs.has(tabId)) return;
    if (manual) this.manualTabs.add(tabId);
    else this.manualTabs.delete(tabId);
    this.changed(tabId);
  }

  snapshot(tabId: string): PostgresqlSessionSnapshot {
    const session = this.sessions.get(tabId);
    const manual = this.manualTabs.has(tabId) ? { manual: true as const } : {};
    if (!session) {
      const ended = this.ended.get(tabId);
      return ended ? { state: 'none', ended, ...manual } : { state: 'none', ...manual };
    }
    return {
      state: 'open',
      ...manual,
      openedAt: session.openedAt,
      busy: session.holder !== null || session.committing,
      connectionId: session.connectionId,
      database: session.database,
      wrote: session.receiptId !== null,
      affectedRows: session.affected === null ? null : session.affected.toString()
    };
  }

  private changed(tabId: string): void {
    try {
      this.deps.onChanged?.(tabId, this.snapshot(tabId));
    } catch (error) {
      logger.warn({ tabId, error: (error as Error)?.message }, 'A session event failed');
    }
  }

  /** BEGIN on a pinned lease (READ ONLY for a read-only profile); one per tab, two per profile. */
  async begin(
    tabId: string,
    target: PostgresqlTarget,
    database: string,
    options: { readOnly: boolean },
    signal?: AbortSignal
  ): Promise<void> {
    if (this.sessions.has(tabId) || this.opening.has(tabId)) {
      throw new PostgresqlSessionError(
        'SESSION_OPEN',
        'A transaction is open in this tab already.'
      );
    }
    // The places are counted before the connect, so BEGINs at once keep the limit.
    const ofProfile =
      [...this.sessions.values()].filter((session) => session.connectionId === target.connectionId)
        .length +
      [...this.opening.values()].filter((open) => open.connectionId === target.connectionId).length;
    if (ofProfile >= PG_SESSIONS_PER_PROFILE) {
      throw new PostgresqlSessionError('SESSION_LIMIT', SESSION_LIMIT_TEXT);
    }
    const place = { connectionId: target.connectionId, cancelled: false };
    this.opening.set(tabId, place);
    let lease: PostgresqlLease;
    try {
      lease = await this.deps.acquire(target, database, signal);
      try {
        await lease.client.query(
          `BEGIN ISOLATION LEVEL READ COMMITTED ${options.readOnly ? 'READ ONLY' : 'READ WRITE'}`
        );
        await lease.client.query(
          "SELECT pg_catalog.set_config('idle_in_transaction_session_timeout', $1, true)",
          [String(this.idleMs() + 60_000)]
        );
      } catch (error) {
        lease.release(false);
        throw error;
      }
    } finally {
      this.opening.delete(tabId);
    }
    // The tab, its profile or the app closed while it connected: nothing stays open.
    if (place.cancelled) {
      lease.release(false);
      throw new PostgresqlSessionError(
        'SESSION_NONE',
        'The tab closed while the transaction opened.'
      );
    }
    const session: Session = {
      tabId,
      connectionId: target.connectionId,
      database,
      lease,
      openedAt: this.now(),
      holder: null,
      idle: null,
      onLost: () => {
        void this.end(tabId, 'lost', { force: true });
      },
      receiptId: null,
      affected: 0n,
      catalogChanged: false,
      savepoints: 0,
      committing: false
    };
    lease.client.on('error', session.onLost);
    lease.client.on('end', session.onLost);
    this.sessions.set(tabId, session);
    this.ended.delete(tabId);
    this.armIdle(session);
    this.changed(tabId);
  }

  private idleMs(): number {
    return this.deps.idleMs ?? PG_SESSION_IDLE_MS;
  }

  private armIdle(session: Session): void {
    if (session.idle) clearTimeout(session.idle);
    session.idle = setTimeout(() => {
      void this.end(session.tabId, 'idle', { force: true });
    }, this.idleMs());
    session.idle.unref?.();
  }

  /** The pinned lease for one run, after the previous one; `done(false)` ends the session lost. */
  async take(tabId: string, signal?: AbortSignal): Promise<HeldLease> {
    for (;;) {
      const session = this.sessions.get(tabId);
      if (!session) throw new PostgresqlSessionError('SESSION_NONE', SESSION_NONE_TEXT);
      if (session.committing) {
        throw new PostgresqlSessionError('SESSION_BUSY', SESSION_COMMITTING_TEXT);
      }
      if (session.holder === null) return this.hold(session);
      const waiting = session.holder;
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => reject(signal?.reason);
        signal?.addEventListener('abort', onAbort, { once: true });
        void waiting.then(() => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        });
      });
    }
  }

  private hold(session: Session): HeldLease {
    let free!: () => void;
    session.holder = new Promise<void>((resolve) => {
      free = resolve;
    });
    if (session.idle) clearTimeout(session.idle);
    session.idle = null;
    this.changed(session.tabId);
    let given = false;
    return {
      lease: session.lease,
      done: (clean) => {
        if (given) return;
        given = true;
        session.holder = null;
        free();
        if (!clean) {
          // A run of a session that ended already must not end the tab's next one.
          if (this.sessions.get(session.tabId) === session) {
            void this.end(session.tabId, 'lost', { force: true });
          }
          return;
        }
        if (this.sessions.get(session.tabId) === session) {
          this.armIdle(session);
          this.changed(session.tabId);
        }
      }
    };
  }

  /** The name of the next statement's savepoint: one the session never named before. */
  nextSavepoint(tabId: string): string {
    const session = this.sessions.get(tabId);
    if (!session) throw new PostgresqlSessionError('SESSION_NONE', SESSION_NONE_TEXT);
    session.savepoints += 1;
    return `monghoul_q${session.savepoints}`;
  }

  /** The transaction's receipt, or null before its first write. */
  receiptOf(tabId: string): string | null {
    return this.sessions.get(tabId)?.receiptId ?? null;
  }

  /** The receipt the first write registered. */
  setReceipt(tabId: string, operationId: string): void {
    const session = this.sessions.get(tabId);
    if (!session) return;
    session.receiptId = operationId;
    this.changed(tabId);
  }

  /** A statement that changes the catalog ran in the transaction (2.2.0). */
  markCatalogChanged(tabId: string): void {
    const session = this.sessions.get(tabId);
    if (session) session.catalogChanged = true;
  }

  /** Whether the open transaction ran a statement that changes the catalog (2.2.0). */
  catalogChanged(tabId: string): boolean {
    return this.sessions.get(tabId)?.catalogChanged === true;
  }

  /** A write's count, added to the transaction's; null makes the sum not known. */
  addCount(tabId: string, affectedRows: string | null): void {
    const session = this.sessions.get(tabId);
    if (!session || session.affected === null) return;
    session.affected = affectedRows === null ? null : session.affected + BigInt(affectedRows);
  }

  private settle(session: Session): void {
    if (session.receiptId === null) return;
    try {
      this.deps.settleRolledBack?.(session.receiptId);
    } catch (error) {
      logger.warn({ error: (error as Error)?.message }, 'A session receipt did not settle');
    }
  }

  /**
   * ROLLBACK, or with `force` end the client so the server rolls back. True if a session was open.
   */
  async end(
    tabId: string,
    reason: PostgresqlSessionEnd,
    options: { force?: boolean } = {}
  ): Promise<boolean> {
    const session = this.sessions.get(tabId);
    if (!session) return false;
    // The COMMIT on the wire decides how it ends; its client is the COMMIT's.
    if (session.committing) {
      if (options.force) return false;
      throw new PostgresqlSessionError('SESSION_BUSY', SESSION_COMMITTING_TEXT);
    }
    if (session.holder !== null && !options.force) {
      throw new PostgresqlSessionError('SESSION_BUSY', SESSION_BUSY_TEXT);
    }
    this.sessions.delete(tabId);
    this.ended.set(tabId, reason);
    if (session.idle) clearTimeout(session.idle);
    session.lease.client.off('error', session.onLost);
    session.lease.client.off('end', session.onLost);
    let clean = false;
    if (session.holder === null && reason !== 'lost') {
      clean =
        (await within(session.lease, 'ROLLBACK')) && (await within(session.lease, 'DISCARD ALL'));
    }
    session.lease.release(clean);
    // No COMMIT went out: the transaction's receipt is rolled back.
    this.settle(session);
    this.changed(tabId);
    return true;
  }

  /** Hand the lease to the caller to end the transaction itself (COMMIT); report with `noteEnd`. */
  detach(tabId: string): DetachedSession {
    const session = this.sessions.get(tabId);
    if (!session) throw new PostgresqlSessionError('SESSION_NONE', SESSION_NONE_TEXT);
    if (session.holder !== null || session.committing) {
      throw new PostgresqlSessionError(
        'SESSION_BUSY',
        session.committing ? SESSION_COMMITTING_TEXT : SESSION_BUSY_TEXT
      );
    }
    // The session stays, marked committing, until `noteEnd`: no run joins it meanwhile.
    session.committing = true;
    if (session.idle) clearTimeout(session.idle);
    session.idle = null;
    session.lease.client.off('error', session.onLost);
    session.lease.client.off('end', session.onLost);
    this.changed(tabId);
    return { lease: session.lease, receiptId: session.receiptId, affected: session.affected };
  }

  /** How a detached session ended, once its COMMIT answered (S10.2). */
  noteEnd(tabId: string, reason: PostgresqlSessionEnd): void {
    const session = this.sessions.get(tabId);
    if (session && !session.committing) return;
    this.sessions.delete(tabId);
    this.ended.set(tabId, reason);
    this.changed(tabId);
  }

  /** The tab closed: its session rolls back, and nothing of the tab stays. */
  async forgetTab(tabId: string): Promise<void> {
    const opening = this.opening.get(tabId);
    if (opening) opening.cancelled = true;
    await this.end(tabId, 'tab-closed', { force: true });
    this.ended.delete(tabId);
    this.manualTabs.delete(tabId);
  }

  /** The profile's generation closed (an edit, a delete, a disconnect): its sessions roll back. */
  async closeConnection(connectionId: string): Promise<void> {
    for (const open of this.opening.values()) {
      if (open.connectionId === connectionId) open.cancelled = true;
    }
    const tabs = [...this.sessions.values()]
      .filter((session) => session.connectionId === connectionId)
      .map((session) => session.tabId);
    await Promise.all(tabs.map((tabId) => this.end(tabId, 'closed', { force: true })));
  }

  /** The shutdown: every session rolls back, none commits. */
  async closeAll(): Promise<void> {
    for (const open of this.opening.values()) open.cancelled = true;
    const tabs = [...this.sessions.keys()];
    await Promise.all(tabs.map((tabId) => this.end(tabId, 'shutdown', { force: true })));
  }
}
