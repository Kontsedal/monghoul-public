/**
 * A profile generation's Redis connections, ClickHouse's generation and permit model without the
 * probe. Each lease opens a fresh connection and closes it on release, since WATCH, MULTI and
 * SELECT stick and RESET is refused.
 */
import {
  RD_BROWSE_READ_TIMEOUT_MS,
  RD_PROFILE_REQUESTS
} from '@shared/providers/redis/redisLimits';
import type { ConnectionAttemptLog } from '../../../operations/connectionAttempts';
import { GenerationAttempts } from '../../../operations/generationAttempts';
import type { SSHTunnel } from '../../../platform/sshTunnelService';
import { CONNECTION_CANCELLED } from '../../mongodb/client/connectionPool';
import { StaleProfileRevisionError } from '../../providerUnavailable';
import { QueryTimeoutError } from '../../run/abortReasons';
import { type AdmissionWait, admissionWaitOf } from '../../run/admissionWait';
import { type RedisClientOf, redisClientOf } from './redisBrowse';
import { RedisConnection } from './redisConnection';
import { type RedisTarget, redisOpenFacts } from './redisEndpoint';
import { RedisServerError } from './redisErrors';
import {
  clientKeyOf,
  endpointOf,
  endTunnel,
  type Generation,
  newGeneration,
  type RedisStopCause,
  type RedisStopped,
  stopConnection
} from './redisGeneration';
import type { RedisArgument, RedisReply, RespKeep } from './redisReplies';

/** The connections of one profile in use at once (`RD_PROFILE_REQUESTS`). */
export const REDIS_LEASES_PER_PROFILE = RD_PROFILE_REQUESTS;
/** A generation with no lease for this long ends, as ClickHouse's. */
export const REDIS_IDLE_MS = 60_000;
/** The time a Stop waits for its `CLIENT KILL ID` before it closes the socket anyway. */
export const REDIS_KILL_TIMEOUT_MS = 2_000;
/** The shutdown's wait for a Stop's kill and the permit's return. */
const REDIS_CLOSE_WAIT_MS = 2_500;

/** One caller's connection of a generation. */
export interface RedisLease {
  /** A new connection, through HELLO, named for the operation, on the database asked for. */
  readonly connection: RedisConnection;
  /** The server's `CLIENT ID` of the connection; undefined when the server refused it. */
  readonly clientId: string | undefined;
  /** Aborts when the caller's signal aborts or a disconnect, a delete or the shutdown ends it. */
  readonly signal: AbortSignal;
  /** Aborts only when a disconnect, a delete or the shutdown ends the generation. */
  readonly lifecycle: AbortSignal;
  /** The generation it belongs to, as an identity for the caller. */
  readonly generation: object;
  /** How the lease stopped, once its kill answered; undefined when nothing stopped it. */
  stopped(): Promise<RedisStopped | undefined>;
  /** Close and give the permit back, after a Stop's kill answers; idempotent. */
  release(): void;
}

export interface RedisLeaseOptions {
  signal?: AbortSignal;
  /** The operation the connection runs: its name is `monghoul-run-<operationId>`. */
  operationId?: string;
  /** The database index to `SELECT`; none stays on database 0. */
  database?: number;
  /** The lease's own deadline, in epoch milliseconds, for a caller whose signal has none. */
  deadlineAt?: number;
  /** The run may wait on the server: a Stop sends `CLIENT UNBLOCK` before the kill. */
  blocking?: boolean;
}

export class RedisConnections {
  private readonly tunnels: SSHTunnel;
  private readonly onStatus: (connectionId: string, open: boolean) => void;
  private readonly generations = new Map<string, Generation>();
  /** Per profile, the lowest revision a caller may use; kept after a delete. */
  private readonly floors = new Map<string, number>();
  /** Profiles being deleted, or deleted: no lease starts for them (`refuse`, `allow`). */
  private readonly refused = new Set<string>();
  /** Generations an edit closed whose leases still run. */
  private readonly retiring = new Map<string, Set<Generation>>();
  /** `closeAll` ran: the shutdown refuses every new lease, so no generation opens after it. */
  private closed = false;
  private readonly idleMs: number;
  private readonly killTimeoutMs: number;
  private readonly attempts: GenerationAttempts;

  /** Tests pass short `idleMs` and `killTimeoutMs`. */
  constructor(
    tunnels: SSHTunnel,
    onStatus: (connectionId: string, open: boolean) => void = () => {},
    idleMs = REDIS_IDLE_MS,
    killTimeoutMs = REDIS_KILL_TIMEOUT_MS,
    attempts: Pick<ConnectionAttemptLog, 'begin'> | null = null
  ) {
    this.tunnels = tunnels;
    this.onStatus = onStatus;
    this.idleMs = idleMs;
    this.killTimeoutMs = killTimeoutMs;
    this.attempts = new GenerationAttempts(attempts);
  }

  /** Whether the profile's generation opened a connection: its root shows connected. */
  isOpen(connectionId: string): boolean {
    return this.generations.get(connectionId)?.online === true;
  }

  /** The profiles whose generation is open. */
  openIds(): string[] {
    return [...this.generations].filter(([, generation]) => generation.online).map(([id]) => id);
  }

  /** The leases of the profile in use now; a test reads it. */
  inFlight(connectionId: string): number {
    return this.generations.get(connectionId)?.inFlight ?? 0;
  }

  /** A client-key edit at `revision`: a caller that read an older revision is refused. */
  raiseFloor(connectionId: string, revision: number): void {
    this.floors.set(connectionId, Math.max(revision, this.floors.get(connectionId) ?? 0));
  }

  /** A delete starts: no lease starts for the profile. */
  refuse(connectionId: string): void {
    this.refused.add(connectionId);
  }

  /** A delete failed: the profile may lease again. */
  allow(connectionId: string): void {
    this.refused.delete(connectionId);
  }

  private floorOf(connectionId: string): number {
    return this.floors.get(connectionId) ?? 0;
  }

  /** Refuses a target below the profile's floor or of a refused profile. */
  assertCurrent(target: RedisTarget): void {
    if (
      this.refused.has(target.connectionId) ||
      target.revision < this.floorOf(target.connectionId)
    ) {
      throw new StaleProfileRevisionError(target.connectionId);
    }
  }

  /**
   * A permit and a fresh connection; it waits while four are in use. Release it on failure too.
   * Past `deadlineAt` the wait throws `QueryTimeoutError`, or the connection is stopped.
   */
  async lease(target: RedisTarget, options: RedisLeaseOptions = {}): Promise<RedisLease> {
    const { signal, deadlineAt } = options;
    signal?.throwIfAborted();
    if (deadlineAt === undefined) return this.leaseOn(target, options, signal, undefined);
    const startedAt = Date.now();
    const expiry = new AbortController();
    const timer = setTimeout(
      () => expiry.abort(new QueryTimeoutError(deadlineAt - startedAt)),
      Math.max(0, deadlineAt - startedAt)
    );
    timer.unref?.();
    const caller = signal ? AbortSignal.any([signal, expiry.signal]) : expiry.signal;
    try {
      const lease = await this.leaseOn(target, options, caller, expiry.signal);
      return {
        ...lease,
        release: () => {
          clearTimeout(timer);
          lease.release();
        }
      };
    } catch (error) {
      clearTimeout(timer);
      throw error;
    }
  }

  /** A catalog read on the browse connection, with no permit, under the browse deadline. */
  async read(
    target: RedisTarget,
    request: {
      database: number | null;
      commands: readonly (readonly RedisArgument[])[];
      /** The reader's keep mode for the replies (`RedisBrowseRead.keep`). */
      keep?: RespKeep;
      /** `monitor`: on the Cluster Monitor's own connection. */
      on?: 'monitor';
    },
    signal?: AbortSignal,
    again = true
  ): Promise<RedisReply[]> {
    signal?.throwIfAborted();
    this.assertCurrent(target);
    if (this.closed) throw new Error(CONNECTION_CANCELLED);
    const generation = this.generationOf(target);
    if (generation.idleTimer !== null) clearTimeout(generation.idleTimer);
    generation.idleTimer = null;
    generation.browseReads++;
    const both = signal
      ? AbortSignal.any([signal, generation.stop.signal])
      : generation.stop.signal;
    const deadlineMs = Math.min(generation.target.config.queryTimeoutMs, RD_BROWSE_READ_TIMEOUT_MS);
    try {
      // The first read of a generation that is not online is its open row.
      const replies = await this.attempts.open(
        generation.attempts,
        generation.online,
        () => redisOpenFacts(generation.target),
        signal,
        async (steps) => {
          const endpoint = await endpointOf(this.tunnels, generation, both, steps);
          const via = request.on === 'monitor' ? generation.monitor : generation.browse;
          const read = () => via.read({ ...request, deadlineMs, signal: both });
          return steps('connect', read, { transport: endpoint.tls ? 'tls' : 'direct' });
        },
        () => generation.closing || generation.cancelled
      );
      if (!generation.online && !generation.closing) {
        generation.online = true;
        this.onStatus(target.connectionId, true);
      }
      return replies;
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      if (generation.cancelled && !(error instanceof RedisServerError)) {
        throw new Error(CONNECTION_CANCELLED);
      }
      // An edit closed the generation: retry on the current one.
      if (generation.closing && again && !(error instanceof RedisServerError)) {
        return this.read(target, request, signal, false);
      }
      throw error;
    } finally {
      generation.browseReads--;
      // A read that never brought the generation online leaves nothing open.
      const unused =
        !generation.online && generation.inFlight === 0 && generation.browseReads === 0;
      if (unused && !generation.closing) this.closeGeneration(target.connectionId, generation);
      else this.armIdle(generation);
    }
  }

  /** `lease` with the caller's signal, which holds the deadline, and the deadline's own signal. */
  private async leaseOn(
    target: RedisTarget,
    options: RedisLeaseOptions,
    caller: AbortSignal | undefined,
    expiry: AbortSignal | undefined
  ): Promise<RedisLease> {
    caller?.throwIfAborted();
    this.assertCurrent(target);
    if (this.closed) throw new Error(CONNECTION_CANCELLED);
    const generation = this.generationOf(target);
    // The wait is registered under the caller's own signal, never the deadline's.
    await this.permit(generation, caller, admissionWaitOf(options.signal));
    if (generation.closing) {
      this.giveBack(generation);
      if (generation.cancelled) throw new Error(CONNECTION_CANCELLED);
      // An edit closed the generation while this caller waited: it starts again on the current one.
      return this.leaseOn(target, options, caller, expiry);
    }
    const both = caller
      ? AbortSignal.any([caller, generation.stop.signal])
      : generation.stop.signal;
    let connection: RedisConnection | null = null;
    let client: RedisClientOf | undefined;
    let stopping: Promise<RedisStopped> | undefined;
    const onAbort = () => {
      const open = connection;
      if (!open) return;
      // Read a microtask later: a disconnect or delete sends no kill.
      stopping = Promise.resolve().then(() => {
        const cause: RedisStopCause =
          !caller?.aborted || generation.cancelled || this.refused.has(target.connectionId)
            ? 'closed'
            : expiry?.aborted
              ? 'deadline'
              : 'stop';
        const blocking = options.blocking === true;
        return stopConnection(generation, open, client, cause, blocking, this.killTimeoutMs);
      });
    };
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      both.removeEventListener('abort', onAbort);
      const end = () => {
        connection?.close();
        this.giveBack(generation);
      };
      // A Stop's kill holds the permit, so the shutdown waits for it.
      if (stopping) void stopping.finally(end);
      else end();
    };
    const clientName = options.operationId
      ? `monghoul-run-${options.operationId}`
      : 'monghoul-lease';
    try {
      // Only a generation's first lease writes the open row.
      connection = await this.attempts.open(
        generation.attempts,
        generation.online,
        () => redisOpenFacts(generation.target),
        caller,
        async (steps) => {
          const endpoint = await endpointOf(this.tunnels, generation, both, steps);
          const { connectTimeoutMs } = generation.target.config;
          const dial = () =>
            RedisConnection.open(endpoint, { connectTimeoutMs, clientName, signal: both });
          const opened = await steps('connect', dial, {
            transport: endpoint.tls ? 'tls' : 'direct'
          });
          connection = opened;
          if (!generation.closing) generation.browse.start();
          // From here an abort of the caller or of the generation stops the connection.
          both.addEventListener('abort', onAbort, { once: true });
          both.throwIfAborted();
          client = await redisClientOf(opened);
          const select = options.database;
          if (select !== undefined) {
            await steps('select-target', () => opened.call(['SELECT', String(select)]));
          }
          return opened;
        },
        () => generation.closing || generation.cancelled
      );
      // The floor can rise and a delete can refuse the profile while the connection opened.
      this.assertCurrent(target);
      if (generation.cancelled) throw new Error(CONNECTION_CANCELLED);
      if (!generation.online && !generation.closing) {
        generation.online = true;
        this.onStatus(target.connectionId, true);
      }
      return {
        connection,
        clientId: client?.id,
        signal: both,
        lifecycle: generation.stop.signal,
        generation: generation.identity,
        stopped: () => stopping ?? Promise.resolve(undefined),
        release
      };
    } catch (error) {
      release();
      if (caller?.aborted) throw caller.reason;
      if (generation.cancelled && !(error instanceof RedisServerError)) {
        throw new Error(CONNECTION_CANCELLED);
      }
      throw error;
    }
  }

  /**
   * The current generation while the floor holds, else a new one; a policy edit updates its target.
   */
  private generationOf(target: RedisTarget): Generation {
    const floor = this.floorOf(target.connectionId);
    const current = this.generations.get(target.connectionId);
    // Another client key never joins, even between an edit's commit and the floor's rise.
    if (
      current &&
      !current.closing &&
      current.floor === floor &&
      current.clientKey === clientKeyOf(target)
    ) {
      if (target.revision > current.target.revision) current.target = target;
      return current;
    }
    // An older target never replaces a newer generation.
    if (
      current &&
      !current.closing &&
      target.revision < current.target.revision &&
      current.clientKey !== clientKeyOf(target)
    ) {
      throw new StaleProfileRevisionError(target.connectionId);
    }
    // A client-key edit raised the floor: the older generation closes; its leases finish.
    if (current) this.closeGeneration(target.connectionId, current);
    const generation = newGeneration(target, floor);
    this.generations.set(target.connectionId, generation);
    return generation;
  }

  /** A free permit now, else a FIFO wait; `wait` marks the slot wait. */
  private permit(
    generation: Generation,
    signal: AbortSignal | undefined,
    wait: AdmissionWait | undefined
  ): Promise<void> {
    if (generation.idleTimer !== null) {
      clearTimeout(generation.idleTimer);
      generation.idleTimer = null;
    }
    if (generation.inFlight < REDIS_LEASES_PER_PROFILE && generation.waiting.length === 0) {
      generation.inFlight++;
      return Promise.resolve();
    }
    // The run's tab and row say it waits for a slot until it leaves the queue.
    return new Promise((resolve, reject) => {
      const entry = {
        wake: () => {
          signal?.removeEventListener('abort', onAbort);
          wait?.end();
          resolve();
        },
        fail: (reason: unknown) => {
          signal?.removeEventListener('abort', onAbort);
          wait?.end();
          reject(reason);
        }
      };
      const onAbort = () => {
        generation.waiting = generation.waiting.filter((waiter) => waiter !== entry);
        wait?.end();
        reject(signal?.reason);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      generation.waiting.push(entry);
      wait?.start();
    });
  }

  /** A permit comes back: the next waiter takes it, or the idle timer starts with no lease left. */
  private giveBack(generation: Generation): void {
    const next = generation.closing ? undefined : generation.waiting.shift();
    if (next) {
      next.wake();
      return;
    }
    generation.inFlight--;
    if (generation.inFlight > 0) return;
    if (generation.closing) {
      this.retiring.get(generation.target.connectionId)?.delete(generation);
      generation.browse.end();
      generation.monitor.end();
      endTunnel(generation);
      for (const done of generation.drained.splice(0)) done();
      return;
    }
    this.armIdle(generation);
  }

  /** With no lease and no read left, the idle timer starts: past it the generation ends. */
  private armIdle(generation: Generation): void {
    if (generation.closing || generation.inFlight > 0 || generation.browseReads > 0) return;
    if (generation.idleTimer !== null) clearTimeout(generation.idleTimer);
    const timer = setTimeout(() => {
      generation.idleTimer = null;
      if (generation.inFlight === 0) {
        this.closeGeneration(generation.target.connectionId, generation);
      }
    }, this.idleMs);
    timer.unref?.();
    generation.idleTimer = timer;
  }

  /** A cancelled generation closes its connections and rejects waiters; an edited one drains. */
  private closeGeneration(connectionId: string, generation: Generation): void {
    if (generation.closing) return;
    generation.closing = true;
    if (this.generations.get(connectionId) === generation) this.generations.delete(connectionId);
    if (generation.idleTimer !== null) clearTimeout(generation.idleTimer);
    generation.idleTimer = null;
    if (generation.online) {
      generation.online = false;
      this.onStatus(connectionId, false);
    }
    const reason = new Error(
      generation.cancelled ? CONNECTION_CANCELLED : 'The Redis connection changed.'
    );
    for (const waiter of generation.waiting.splice(0)) {
      if (generation.cancelled) waiter.fail(new Error(CONNECTION_CANCELLED));
      // An edit: the waiter takes the permit, sees the closed generation and starts again.
      else {
        generation.inFlight++;
        waiter.wake();
      }
    }
    if (generation.cancelled) generation.stop.abort(reason);
    if (generation.inFlight === 0) {
      generation.stop.abort(reason);
      generation.browse.end();
      generation.monitor.end();
      endTunnel(generation);
    } else if (!generation.cancelled) {
      const retiring = this.retiring.get(connectionId) ?? new Set<Generation>();
      retiring.add(generation);
      this.retiring.set(connectionId, retiring);
    }
  }

  /** Close edit-retired generations' connections at once, without a kill. */
  private cancelRetiring(connectionId?: string): Generation[] {
    const cancelled: Generation[] = [];
    for (const [id, generations] of this.retiring) {
      if (connectionId !== undefined && id !== connectionId) continue;
      for (const generation of generations) {
        if (!generation.cancelled) {
          generation.cancelled = true;
          generation.stop.abort(new Error(CONNECTION_CANCELLED));
        }
        cancelled.push(generation);
      }
    }
    return cancelled;
  }

  /** An edit closes only generations older than `below`; a delete or disconnect closes any. */
  async close(connectionId: string, below?: number): Promise<void> {
    if (below === undefined) this.cancelRetiring(connectionId);
    const generation = this.generations.get(connectionId);
    if (!generation) return;
    if (below !== undefined && generation.target.revision >= below) return;
    generation.cancelled = below === undefined;
    this.closeGeneration(connectionId, generation);
  }

  /** Shutdown: close everything and wait for the permits, or `waitMs`, before tunnels close. */
  async closeAll(waitMs = REDIS_CLOSE_WAIT_MS): Promise<void> {
    this.closed = true;
    const busy: Promise<void>[] = [];
    for (const [connectionId, generation] of [...this.generations]) {
      generation.cancelled = true;
      this.closeGeneration(connectionId, generation);
      if (generation.inFlight > 0) {
        busy.push(new Promise((resolve) => generation.drained.push(resolve)));
      }
    }
    for (const generation of this.cancelRetiring()) {
      if (generation.inFlight > 0) {
        busy.push(new Promise((resolve) => generation.drained.push(resolve)));
      }
    }
    if (busy.length === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, waitMs);
    });
    await Promise.race([Promise.all(busy), late]);
    clearTimeout(timer);
  }
}
