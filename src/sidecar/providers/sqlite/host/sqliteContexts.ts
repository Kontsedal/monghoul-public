/**
 * The SQLite host processes of a profile generation.
 *
 * A generation is one profile between two client-key edits, as ClickHouse's (`clickhouseContexts.ts`):
 * its client key is the file's path, the access mode and the time limit. It holds at most four
 * host processes in use; the next caller waits in a queue, first in first out, and its tab says it
 * waits for a slot (`admissionWaitOf`).
 *
 * - A lease takes an idle host of the generation or starts one, which opens the file in the
 *   profile's access mode with the time limit as `busy_timeout`. The caller gives it back with
 *   `release`; `release(true)` kills it, which is how Stop and the deadline end a statement.
 * - A generation with no host in use for 60 s ends: its idle hosts are killed and the root shows
 *   disconnected. The next lease opens a new generation.
 * - An edit that changes the client key raises the profile's floor: a caller that read an older
 *   revision is refused, and the old generation ends after its hosts come back. A disconnect, a
 *   delete or the shutdown ends it at once: each host is killed and each waiter rejects.
 */
import { SQLITE_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { SqliteConfig } from '@shared/providers/sqlite/sqliteConfig';
import { SQLITE_HOST_IDLE_MS, SQLITE_PROFILE_HOSTS } from '@shared/providers/sqlite/sqliteLimits';
import type { ConnectionAttemptLog } from '../../../operations/connectionAttempts';
import {
  type GenerationAttemptState,
  GenerationAttempts,
  newAttemptState
} from '../../../operations/generationAttempts';
import { getBundlePath } from '../../../platform/workerPaths';
import { CONNECTION_CANCELLED } from '../../mongodb/client/connectionPool';
import { StaleProfileRevisionError } from '../../providerUnavailable';
import { admissionWaitOf } from '../../run/admissionWait';
import type { SqlTarget } from '../../sql/profile/sqlTarget';
import { SqliteHostProcess } from './sqliteHostProcess';
import type { SqliteOpenAnswer } from './sqliteHostProtocol';
import { sqliteOpenError } from './sqliteTest';

export type SqliteTarget = SqlTarget<SqliteConfig>;

/** One caller's host process, and the way to give it back. */
export interface SqliteLease {
  readonly host: SqliteHostProcess;
  /** The caller's signal joined with the generation's end. */
  readonly signal: AbortSignal;
  /** Gives the host back; `kill` ends it (Stop, the deadline, an unknown state). Once only. */
  release(kill?: boolean): void;
}

/** What a generation's host processes are opened with: a change makes a new generation. Pure. */
function sqliteClientKeyOf(config: SqliteConfig): string {
  return JSON.stringify([config.path, config.accessMode, config.queryTimeoutMs]);
}

interface Waiter {
  wake: () => void;
  fail: (reason: unknown) => void;
}

interface Generation {
  target: SqliteTarget;
  clientKey: string;
  floor: number;
  /** Hosts with the file open and no request, newest last. */
  idle: SqliteHostProcess[];
  /** Hosts a caller holds. */
  busy: Set<SqliteHostProcess>;
  /** Permits taken, of at most four: a caller holds one from the permit to its release. */
  inFlight: number;
  waiting: Waiter[];
  idleTimer: ReturnType<typeof setTimeout> | null;
  online: boolean;
  closing: boolean;
  cancelled: boolean;
  stop: AbortController;
  drained: Array<() => void>;
  /** Its open log row: the first host of a generation that is not online. */
  attempts: GenerationAttemptState;
}

/** The facts of a generation's open row: the profile's name, and the file's path to hide. */
const factsOf = (target: SqliteTarget) => ({
  providerId: SQLITE_PROVIDER_ID,
  connectionId: target.connectionId,
  label: target.name ?? 'SQLite',
  configRevision: target.revision,
  secrets: [target.config.path]
});

export interface SqliteContextsOptions {
  /** Called when a profile's root goes online (a host opened) or offline (the generation ended). */
  onStatus?: (connectionId: string, open: boolean) => void;
  /** The attempt recorder: a generation's first file open is one `connection` row. */
  attempts?: Pick<ConnectionAttemptLog, 'begin'>;
  /** The sidecar's entry a host starts from: `Bun.main` in the app, the source entry in tests. */
  entry?: () => string;
  idleMs?: number;
  /** Host processes in use at once, a profile; four by default. */
  hostsPerProfile?: number;
}

export class SqliteContexts {
  private readonly generations = new Map<string, Generation>();
  /** The lowest revision a caller may use, a profile: an edit raises it. */
  private readonly floors = new Map<string, number>();
  /** Deleted profiles: every caller is refused. */
  private readonly refused = new Set<string>();
  private closed = false;
  private readonly onStatus: (connectionId: string, open: boolean) => void;
  private readonly entry: () => string;
  private readonly idleMs: number;
  private readonly hostsPerProfile: number;
  private readonly attempts: GenerationAttempts;

  constructor(options: SqliteContextsOptions = {}) {
    this.onStatus = options.onStatus ?? (() => {});
    this.entry = options.entry ?? getBundlePath;
    this.idleMs = options.idleMs ?? SQLITE_HOST_IDLE_MS;
    this.hostsPerProfile = options.hostsPerProfile ?? SQLITE_PROFILE_HOSTS;
    this.attempts = new GenerationAttempts(options.attempts ?? null);
  }

  isOpen(connectionId: string): boolean {
    return this.generations.get(connectionId)?.online === true;
  }

  openIds(): string[] {
    return [...this.generations].filter(([, g]) => g.online).map(([id]) => id);
  }

  /** The hosts a caller holds now, a profile. */
  inFlight(connectionId: string): number {
    return this.generations.get(connectionId)?.inFlight ?? 0;
  }

  /** The hosts with the file open, in use or idle, a profile. */
  hostCount(connectionId: string): number {
    const generation = this.generations.get(connectionId);
    return generation ? generation.idle.length + generation.busy.size : 0;
  }

  raiseFloor(connectionId: string, revision: number): void {
    this.floors.set(connectionId, Math.max(this.floorOf(connectionId), revision));
  }

  refuse(connectionId: string): void {
    this.refused.add(connectionId);
  }

  allow(connectionId: string): void {
    this.refused.delete(connectionId);
  }

  private floorOf(connectionId: string): number {
    return this.floors.get(connectionId) ?? 0;
  }

  assertCurrent(target: SqliteTarget): void {
    if (
      this.refused.has(target.connectionId) ||
      target.revision < this.floorOf(target.connectionId)
    ) {
      throw new StaleProfileRevisionError(target.connectionId);
    }
  }

  /**
   * A host process of the target with its file open. It waits while four hosts of the profile are
   * in use. The caller gives it back with `release`, also when its request fails.
   */
  async lease(target: SqliteTarget, signal?: AbortSignal): Promise<SqliteLease> {
    signal?.throwIfAborted();
    this.assertCurrent(target);
    if (this.closed) throw new Error(CONNECTION_CANCELLED);
    const generation = this.generationOf(target);
    await this.permit(generation, signal);
    if (generation.closing) {
      this.giveBack(generation);
      if (generation.cancelled) throw new Error(CONNECTION_CANCELLED);
      // An edit closed the generation while this caller waited: it starts again on the current one.
      return this.lease(target, signal);
    }
    const both = signal
      ? AbortSignal.any([signal, generation.stop.signal])
      : generation.stop.signal;
    let host: SqliteHostProcess | undefined;
    try {
      // The first host of a generation that is not online is its open row, with no network step.
      // An idle host, or a new one in a live generation, writes none.
      host =
        this.idleHost(generation) ??
        (await this.attempts.open(
          generation.attempts,
          generation.online,
          () => factsOf(generation.target),
          signal,
          () => this.startHost(generation, both),
          () => generation.closing || generation.cancelled
        ));
      this.assertCurrent(target);
      if (generation.cancelled) throw new Error(CONNECTION_CANCELLED);
    } catch (error) {
      // A delete or an edit during the start: the host is in neither list, so it ends here, or
      // nothing ends it until the app exits.
      host?.kill();
      this.giveBack(generation);
      throw signal?.aborted ? signal.reason : error;
    }
    generation.busy.add(host);
    if (!generation.online && !generation.closing) {
      generation.online = true;
      this.onStatus(target.connectionId, true);
    }
    let released = false;
    return {
      host,
      signal: both,
      release: (kill = false) => {
        if (released) return;
        released = true;
        generation.busy.delete(host);
        if (kill || !host.alive || generation.closing) host.kill();
        else generation.idle.push(host);
        this.giveBack(generation);
      }
    };
  }

  /** The newest idle host that is still alive; a host that ended while idle is dropped. */
  private idleHost(generation: Generation): SqliteHostProcess | undefined {
    for (let host = generation.idle.pop(); host; host = generation.idle.pop()) {
      if (host.alive) return host;
    }
    return undefined;
  }

  /** Starts a host and opens the file; an abort or a refused open kills it. */
  private async startHost(generation: Generation, signal: AbortSignal): Promise<SqliteHostProcess> {
    const { config } = generation.target;
    const host = SqliteHostProcess.start(this.entry());
    const kill = () => host.kill();
    signal.addEventListener('abort', kill, { once: true });
    try {
      await host
        .request<SqliteOpenAnswer>({
          op: 'open',
          path: config.path,
          mode: config.accessMode,
          busyTimeoutMs: config.queryTimeoutMs
        })
        .catch((error: unknown) => {
          throw sqliteOpenError(error);
        });
      return host;
    } catch (error) {
      host.kill();
      throw error;
    } finally {
      signal.removeEventListener('abort', kill);
    }
  }

  /** The profile's generation: the current one while its key and floor stay, else a new one. */
  private generationOf(target: SqliteTarget): Generation {
    const floor = this.floorOf(target.connectionId);
    const clientKey = sqliteClientKeyOf(target.config);
    const current = this.generations.get(target.connectionId);
    if (current && !current.closing && current.floor === floor && current.clientKey === clientKey) {
      if (target.revision > current.target.revision) current.target = target;
      return current;
    }
    // A target older than the generation's, of another key, read the profile before an edit.
    if (
      current &&
      !current.closing &&
      target.revision < current.target.revision &&
      current.clientKey !== clientKey
    ) {
      throw new StaleProfileRevisionError(target.connectionId);
    }
    if (current) this.closeGeneration(target.connectionId, current);
    const generation: Generation = {
      target,
      clientKey,
      floor,
      idle: [],
      busy: new Set(),
      inFlight: 0,
      waiting: [],
      idleTimer: null,
      online: false,
      closing: false,
      cancelled: false,
      stop: new AbortController(),
      drained: [],
      attempts: newAttemptState()
    };
    this.generations.set(target.connectionId, generation);
    return generation;
  }

  /** Takes a permit at once when one is free, else waits in the queue, and the tab shows the wait. */
  private permit(generation: Generation, signal: AbortSignal | undefined): Promise<void> {
    if (generation.idleTimer !== null) {
      clearTimeout(generation.idleTimer);
      generation.idleTimer = null;
    }
    if (generation.inFlight < this.hostsPerProfile && generation.waiting.length === 0) {
      generation.inFlight++;
      return Promise.resolve();
    }
    const wait = admissionWaitOf(signal);
    return new Promise((resolve, reject) => {
      const entry: Waiter = {
        wake: () => {
          signal?.removeEventListener('abort', onAbort);
          wait?.end();
          resolve();
        },
        fail: (reason) => {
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

  /** A permit comes back: the next waiter takes it, or the idle timer starts when none is in use. */
  private giveBack(generation: Generation): void {
    const next = generation.closing ? undefined : generation.waiting.shift();
    if (next) {
      next.wake();
      return;
    }
    generation.inFlight--;
    if (generation.inFlight > 0) return;
    if (generation.closing) {
      this.killIdle(generation);
      for (const done of generation.drained.splice(0)) done();
      return;
    }
    const timer = setTimeout(() => {
      generation.idleTimer = null;
      if (generation.inFlight === 0) {
        this.closeGeneration(generation.target.connectionId, generation);
      }
    }, this.idleMs);
    timer.unref?.();
    generation.idleTimer = timer;
  }

  private killIdle(generation: Generation): void {
    for (const host of generation.idle.splice(0)) host.kill();
  }

  /**
   * Ends the generation: the root shows disconnected and no new lease starts on it. A cancelled
   * generation kills its hosts in use and rejects its waiters; an edited one lets its callers
   * finish, and each host is killed when it comes back.
   */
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
    for (const waiter of generation.waiting.splice(0)) {
      if (generation.cancelled) waiter.fail(new Error(CONNECTION_CANCELLED));
      else {
        // An edit: the waiter takes the permit, sees the closed generation and starts again.
        generation.inFlight++;
        waiter.wake();
      }
    }
    this.killIdle(generation);
    if (generation.cancelled) {
      generation.stop.abort(new Error(CONNECTION_CANCELLED));
      for (const host of generation.busy) host.kill();
    }
  }

  /**
   * Closes the profile's generation: an edit closes one older than `below` only; a delete, a
   * disconnect and the shutdown close any, and kill its hosts.
   */
  async close(connectionId: string, below?: number): Promise<void> {
    const generation = this.generations.get(connectionId);
    if (!generation) return;
    if (below !== undefined && generation.target.revision >= below) return;
    generation.cancelled = below === undefined;
    this.closeGeneration(connectionId, generation);
  }

  /** The shutdown: every generation closes, its hosts are killed, and no new lease starts. */
  async closeAll(): Promise<void> {
    this.closed = true;
    const ended: Promise<void>[] = [];
    for (const [connectionId, generation] of [...this.generations]) {
      generation.cancelled = true;
      const hosts = [...generation.busy, ...generation.idle];
      this.closeGeneration(connectionId, generation);
      ended.push(...hosts.map((host) => host.ended));
    }
    await Promise.all(ended);
  }
}
