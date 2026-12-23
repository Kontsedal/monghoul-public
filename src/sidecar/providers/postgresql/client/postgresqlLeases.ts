/**
 * The leases of PostgreSQL user queries.
 *
 * A lease is one data client for one run, held until the run's cleanup ends. A run takes a permit
 * first (`PostgresqlAdmission`), then a client of its context: one generation of the profile and
 * one database. A context keeps at most four data clients, each closed after 30 s idle, and one
 * control client for Stop, which opens with the context's first lease, takes no permit, and
 * closes 60 s after the last lease. Each client opens through the generation, so it shares the
 * generation's SSH tunnel, floor and root status (`PostgresqlContexts.openDataClient`).
 */
import { PG_CONTROL_DEADLINE_MS, PG_POOL } from '@shared/providers/postgresql/postgresqlLimits';
import type pg from 'pg';
import { logger, serializeError } from '../../../platform/logger';
import { CONNECTION_CANCELLED } from '../../mongodb/client/connectionPool';
import { type AdmissionPermit, PostgresqlAdmission } from './postgresqlAdmission';
import { watchIdle } from './postgresqlConnect';
import type { GenerationClient, PostgresqlContexts, PostgresqlTarget } from './postgresqlContexts';

/** A control command that did not finish within the deadline. */
export class ControlDeadlineError extends Error {
  constructor() {
    super(`The PostgreSQL control command did not finish within ${PG_CONTROL_DEADLINE_MS} ms.`);
    this.name = 'ControlDeadlineError';
  }
}

/** One run's data client. `release` ends the lease; a second call does nothing. */
export interface PostgresqlLease {
  readonly client: pg.Client;
  /** The connection ID and the database the lease runs on. */
  readonly connectionId: string;
  readonly database: string;
  /**
   * Runs one control command on the context's control client: one at a time per context,
   * the connect and the command within the deadline. The command gets a signal that aborts at the
   * deadline.
   */
  control<T>(command: (control: pg.Client, signal: AbortSignal) => Promise<T>): Promise<T>;
  /** `reuse` false ends the client: its state after a failure is not known. */
  release(reuse: boolean): void;
  /**
   * A lease its caller holds across runs (`heldLease`): a run ends its own transaction and keeps
   * the session, with no DISCARD ALL, so a script's SET lasts to its next statement.
   */
  readonly keepsSession?: true;
}

/**
 * A lease a caller holds across runs, such as a script's: each run on it hands it
 * back with whether the client is still clean, and only the holder ends it.
 */
export interface HeldLease {
  readonly lease: PostgresqlLease;
  /** The run is done with the client; `clean` false means its state is not known. */
  done(clean: boolean): void;
  /** A SET the session keeps to its end: the holder replays it after each reset. */
  keep?(command: { text: string; values?: string[] }): void;
}

/** The lease one run uses on a held lease: its release goes to the holder, once. */
export function heldLease(held: HeldLease): PostgresqlLease {
  let released = false;
  return {
    client: held.lease.client,
    connectionId: held.lease.connectionId,
    database: held.lease.database,
    control: (command) => held.lease.control(command),
    release(reuse) {
      if (released) return;
      released = true;
      held.done(reuse);
    },
    keepsSession: true
  };
}

export interface LeaseTimings {
  clientIdleMs: number;
  controlIdleMs: number;
  controlDeadlineMs: number;
}

const DEFAULT_TIMINGS: LeaseTimings = {
  clientIdleMs: PG_POOL.clientIdleMs,
  controlIdleMs: PG_POOL.controlClientIdleMs,
  controlDeadlineMs: PG_CONTROL_DEADLINE_MS
};

/** An idle data client: its close timer, and the watch for a lost connection. */
interface IdleClient {
  client: GenerationClient;
  timer: ReturnType<typeof setTimeout>;
  forget: () => void;
}

/** One generation and one database. */
interface Context {
  connectionId: string;
  database: string;
  /** The target of the newest lease, for the control client's connect. */
  target: PostgresqlTarget;
  idle: IdleClient[];
  /** Data clients open: idle or in use. A client that is opening counts once its connect ends. */
  open: number;
  leases: number;
  control: Promise<GenerationClient> | null;
  /** Aborts the control client's connect, so a deadline or a close ends it. */
  controlAbort: AbortController | null;
  controlTimer: ReturnType<typeof setTimeout> | null;
  /** Its generation closed: no new client opens for it, the control client included. */
  closed: boolean;
  /** The last control command; the next one waits for it (one in flight). */
  controlTail: Promise<unknown>;
}

export class PostgresqlLeases {
  private readonly contexts: PostgresqlContexts;
  private readonly admission: PostgresqlAdmission;
  private readonly timings: LeaseTimings;
  /** The contexts of each generation, by database. */
  private readonly byGeneration = new Map<object, Map<string, Context>>();
  private closed = false;

  constructor(
    contexts: PostgresqlContexts,
    admission = new PostgresqlAdmission(),
    timings: Partial<LeaseTimings> = {}
  ) {
    this.contexts = contexts;
    this.admission = admission;
    this.timings = { ...DEFAULT_TIMINGS, ...timings };
    contexts.onGenerationClose((connectionId, generation, cancelled) => {
      if (generation) this.closeGeneration(generation);
      if (cancelled) this.admission.rejectQueued(connectionId);
    });
  }

  /** How many data clients the profile's contexts hold open now, by database. */
  openClients(connectionId: string): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const databases of this.byGeneration.values()) {
      for (const context of databases.values()) {
        if (context.connectionId !== connectionId) continue;
        counts[context.database] = (counts[context.database] ?? 0) + context.open;
      }
    }
    return counts;
  }

  /**
   * A lease of `database` for one run: a permit, then an idle client of the context or a new
   * one. An abort of `signal` while queued or while connecting rejects with its reason, and
   * nothing stays held.
   */
  async acquire(
    target: PostgresqlTarget,
    database: string,
    signal?: AbortSignal
  ): Promise<PostgresqlLease> {
    // After the shutdown no lease starts.
    if (this.closed) throw new Error(CONNECTION_CANCELLED);
    const permit = await this.admission.admit(target.connectionId, signal);
    try {
      signal?.throwIfAborted();
      return await this.leaseOn(target, database, permit, signal);
    } catch (error) {
      permit.release();
      throw error;
    }
  }

  private async leaseOn(
    target: PostgresqlTarget,
    database: string,
    permit: AdmissionPermit,
    signal: AbortSignal | undefined
  ): Promise<PostgresqlLease> {
    // An idle client is the current generation's: a closed generation ended its idle clients.
    // The floor still applies to the caller's target.
    this.contexts.assertCurrent(target);
    const idle = this.takeIdle(target, database);
    let client: GenerationClient;
    if (idle) {
      client = idle;
    } else {
      // The context is known only once a client of the generation exists, so the count starts
      // after the connect: a profile's permits keep each context at four or fewer.
      client = await this.contexts.openDataClient(target, database, signal);
    }
    const context = this.contextOf(client.generation, target, database);
    if (!idle) context.open++;
    context.leases++;
    context.target = target;
    if (context.controlTimer) {
      clearTimeout(context.controlTimer);
      context.controlTimer = null;
    }
    // The control client opens with the first lease, so Stop does not wait for a connect.
    if (!context.control) this.openControl(context, client.generation);
    let released = false;
    return {
      client: client.client,
      connectionId: target.connectionId,
      database,
      // A released lease has no Stop: a control client opened now would outlive its context's
      // leases, and nothing would close it.
      control: (command) =>
        released
          ? Promise.reject(new Error('The PostgreSQL lease was released.'))
          : this.runControl(context, client.generation, command),
      release: (reuse) => {
        if (released) return;
        released = true;
        context.leases--;
        this.giveBack(context, client, reuse);
        permit.release();
      }
    };
  }

  /**
   * An idle client of the profile's current generation and database, or none. A generation whose
   * floor an edit raised is not current, even before its close runs.
   */
  private takeIdle(target: PostgresqlTarget, database: string): GenerationClient | undefined {
    for (const [generation, databases] of this.byGeneration) {
      const context = databases.get(database);
      if (!context || context.closed || context.connectionId !== target.connectionId) continue;
      if (!this.contexts.isCurrentGeneration(target.connectionId, generation)) continue;
      const entry = context.idle.pop();
      if (!entry) continue;
      clearTimeout(entry.timer);
      entry.forget();
      return entry.client;
    }
    return undefined;
  }

  private contextOf(generation: object, target: PostgresqlTarget, database: string): Context {
    let databases = this.byGeneration.get(generation);
    if (!databases) {
      databases = new Map();
      this.byGeneration.set(generation, databases);
    }
    let context = databases.get(database);
    if (!context) {
      context = {
        connectionId: target.connectionId,
        database,
        target,
        idle: [],
        open: 0,
        leases: 0,
        control: null,
        controlAbort: null,
        controlTimer: null,
        closed: false,
        controlTail: Promise.resolve()
      };
      databases.set(database, context);
    }
    return context;
  }

  /** A released client goes idle, or ends when it failed or its generation closed. */
  private giveBack(context: Context, client: GenerationClient, reuse: boolean): void {
    if (reuse && !client.closing) {
      /** The client leaves the idle list and ends, unless a lease took it first. */
      const leave = (destroy: boolean) => {
        if (!context.idle.includes(entry)) return;
        clearTimeout(entry.timer);
        entry.forget();
        context.idle = context.idle.filter((idle) => idle !== entry);
        this.endData(context, client, destroy);
      };
      const entry: IdleClient = {
        client,
        timer: setTimeout(() => leave(false), this.timings.clientIdleMs),
        // A client whose connection ended leaves the list now, so the next run opens a new
        // client and its reconnect row is that run's.
        forget: watchIdle(client.client, () => leave(true))
      };
      entry.timer.unref?.();
      context.idle.push(entry);
    } else {
      this.endData(context, client, !reuse);
    }
    if (context.leases > 0) return;
    // A closed generation's control client goes with its last lease; else it waits 60 s.
    if (context.closed) this.closeControl(context, client.generation);
    else this.scheduleControlClose(context, client.generation);
  }

  private endData(context: Context, client: GenerationClient, destroy: boolean): void {
    context.open--;
    client.end(destroy);
    this.forgetIfEmpty(context, client.generation);
  }

  private openControl(context: Context, generation: object): void {
    // A closed generation opens nothing: a connect now would start a new generation, with the
    // profile's current credentials. A cancel must use the generation the run started on.
    if (context.closed) return;
    const abort = new AbortController();
    const opening = this.contexts.openDataClient(context.target, context.database, abort.signal);
    context.control = opening;
    context.controlAbort = abort;
    // A control client whose connection ended is closed now, so a Stop does not wait on it: the
    // next command opens a new one.
    opening.then(
      (control) =>
        watchIdle(control.client, () => {
          if (context.control === opening) this.closeControl(context, generation, true);
        }),
      () => {}
    );
    opening.catch((error) => {
      // A control client that failed to open is opened again by the next command.
      if (context.control === opening) context.control = null;
      logger.debug({ error: serializeError(error) }, 'A PostgreSQL control client did not open');
      this.forgetIfEmpty(context, generation);
    });
  }

  private scheduleControlClose(context: Context, generation: object): void {
    if (context.controlTimer) clearTimeout(context.controlTimer);
    context.controlTimer = setTimeout(() => {
      context.controlTimer = null;
      if (context.leases === 0) this.closeControl(context, generation);
    }, this.timings.controlIdleMs);
    context.controlTimer.unref?.();
  }

  private closeControl(context: Context, generation: object, destroy = false): void {
    const control = context.control;
    context.control = null;
    // A connect still running ends now, with its socket.
    context.controlAbort?.abort(new Error('The PostgreSQL control client is no longer used.'));
    context.controlAbort = null;
    control?.then((client) => client.end(destroy)).catch(() => {});
    this.forgetIfEmpty(context, generation);
  }

  /** Runs one control command at a time per context, within the deadline. */
  private runControl<T>(
    context: Context,
    generation: object,
    command: (control: pg.Client, signal: AbortSignal) => Promise<T>
  ): Promise<T> {
    const run = context.controlTail.then(() => this.controlOnce(context, generation, command));
    context.controlTail = run.catch(() => {});
    return run;
  }

  private async controlOnce<T>(
    context: Context,
    generation: object,
    command: (control: pg.Client, signal: AbortSignal) => Promise<T>
  ): Promise<T> {
    const deadline = new AbortController();
    const timer = setTimeout(
      () => deadline.abort(new ControlDeadlineError()),
      this.timings.controlDeadlineMs
    );
    timer.unref?.();
    try {
      if (!context.control) this.openControl(context, generation);
      const opening = context.control;
      if (!opening)
        throw new Error('The PostgreSQL connection closed, so no control client opens.');
      const control = await raceAbort(opening, deadline.signal);
      return await raceAbort(command(control.client, deadline.signal), deadline.signal);
    } catch (error) {
      // A control client that failed or passed the deadline is not reused.
      if (context.control) this.closeControl(context, generation, true);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  /** A context that holds nothing goes. */
  private forgetIfEmpty(context: Context, generation: object): void {
    if (context.open > 0 || context.leases > 0 || context.control) return;
    if (context.controlTimer) {
      clearTimeout(context.controlTimer);
      context.controlTimer = null;
    }
    const databases = this.byGeneration.get(generation);
    if (databases?.get(context.database) === context) databases.delete(context.database);
    if (databases?.size === 0) this.byGeneration.delete(generation);
  }

  /** A generation closed: its idle clients and control clients end now. */
  private closeGeneration(generation: object): void {
    const databases = this.byGeneration.get(generation);
    if (!databases) return;
    for (const context of [...databases.values()]) {
      context.closed = true;
      for (const { client, timer, forget } of context.idle.splice(0)) {
        clearTimeout(timer);
        forget();
        this.endData(context, client, false);
      }
      if (context.controlTimer) {
        clearTimeout(context.controlTimer);
        context.controlTimer = null;
      }
      // A control client stays while a lease of the context runs, so Stop still works.
      if (context.leases === 0) this.closeControl(context, generation);
    }
  }

  /**
   * The shutdown: every queued lease is rejected, no new lease starts, and the generations close
   * through the contexts.
   */
  closeAll(): void {
    this.closed = true;
    this.admission.rejectAll();
  }
}

/** `promise`, or the abort's reason when `signal` aborts first. */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}
