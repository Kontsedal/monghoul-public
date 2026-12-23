/**
 * The permits of PostgreSQL user queries. A permit is one user lease: a profile holds at most four
 * and the app sixteen. Each profile waits in its own FIFO queue, and a
 * permit that comes free goes to the queued profile served least recently, so one busy profile
 * cannot hold back the others. Metadata reads and control commands take no permit.
 */
import {
  PG_GLOBAL_QUERY_LEASES,
  PG_PROFILE_QUERY_LEASES,
  PG_QUEUE
} from '@shared/providers/postgresql/postgresqlLimits';
import { CONNECTION_CANCELLED } from '../../mongodb/client/connectionPool';
import { ProviderBusyError } from '../../providerUnavailable';
import { admissionWaitOf } from '../../run/admissionWait';

/** A held permit. `release` is safe to call more than once. */
export interface AdmissionPermit {
  release(): void;
}

export interface AdmissionLimits {
  perProfile: number;
  global: number;
  queuedPerProfile: number;
  queuedGlobal: number;
}

const DEFAULT_LIMITS: AdmissionLimits = {
  perProfile: PG_PROFILE_QUERY_LEASES,
  global: PG_GLOBAL_QUERY_LEASES,
  queuedPerProfile: PG_QUEUE.perProfile,
  queuedGlobal: PG_QUEUE.global
};

interface Waiter {
  grant(permit: AdmissionPermit): void;
  fail(reason: unknown): void;
}

export class PostgresqlAdmission {
  private readonly limits: AdmissionLimits;
  /** Permits held, per profile. */
  private readonly held = new Map<string, number>();
  private heldAll = 0;
  /** The queued requests of each profile, in order; a profile leaves the map when it has none. */
  private readonly queues = new Map<string, Waiter[]>();
  private queuedAll = 0;
  /** When each profile last took a permit: a free permit goes to the one served longest ago. */
  private readonly servedAt = new Map<string, number>();
  private serves = 0;

  constructor(limits: Partial<AdmissionLimits> = {}) {
    this.limits = { ...DEFAULT_LIMITS, ...limits };
  }

  holding(connectionId: string): number {
    return this.held.get(connectionId) ?? 0;
  }

  queued(connectionId: string): number {
    return this.queues.get(connectionId)?.length ?? 0;
  }

  /**
   * A permit for one lease of the profile: at once when the profile and the app have room and no
   * request of the profile waits before it, else after the requests before it. A full queue is
   * `PROVIDER_BUSY`; an abort of `signal` while queued rejects with its reason.
   */
  admit(connectionId: string, signal?: AbortSignal): Promise<AdmissionPermit> {
    // An aborted signal is a rejected promise, as a full queue is.
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (this.queued(connectionId) === 0 && this.hasRoom(connectionId)) {
      return Promise.resolve(this.take(connectionId));
    }
    if (
      this.queued(connectionId) >= this.limits.queuedPerProfile ||
      this.queuedAll >= this.limits.queuedGlobal
    ) {
      return Promise.reject(new ProviderBusyError());
    }
    // The run's tab and row say it waits for a slot until it leaves the queue.
    const wait = admissionWaitOf(signal);
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        grant: (permit) => {
          signal?.removeEventListener('abort', onAbort);
          wait?.end();
          resolve(permit);
        },
        fail: (reason) => {
          signal?.removeEventListener('abort', onAbort);
          wait?.end();
          reject(reason);
        }
      };
      const onAbort = () => {
        if (!this.dequeue(connectionId, waiter)) return;
        wait?.end();
        reject(signal?.reason);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      const queue = this.queues.get(connectionId) ?? [];
      queue.push(waiter);
      this.queues.set(connectionId, queue);
      this.queuedAll++;
      wait?.start();
    });
  }

  /** Rejects the profile's queued requests: a disconnect, a delete or the shutdown. */
  rejectQueued(connectionId: string, reason: unknown = new Error(CONNECTION_CANCELLED)): void {
    const queue = this.queues.get(connectionId);
    if (!queue) return;
    this.queues.delete(connectionId);
    this.queuedAll -= queue.length;
    for (const waiter of queue) waiter.fail(reason);
  }

  rejectAll(reason: unknown = new Error(CONNECTION_CANCELLED)): void {
    for (const connectionId of [...this.queues.keys()]) this.rejectQueued(connectionId, reason);
  }

  private hasRoom(connectionId: string): boolean {
    return this.heldAll < this.limits.global && this.holding(connectionId) < this.limits.perProfile;
  }

  private take(connectionId: string): AdmissionPermit {
    this.held.set(connectionId, this.holding(connectionId) + 1);
    this.heldAll++;
    this.servedAt.set(connectionId, ++this.serves);
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        const left = this.holding(connectionId) - 1;
        if (left > 0) this.held.set(connectionId, left);
        else this.held.delete(connectionId);
        this.heldAll--;
        this.grantNext();
      }
    };
  }

  /** Removes a queued request; false when a grant or a rejection already took it. */
  private dequeue(connectionId: string, waiter: Waiter): boolean {
    const queue = this.queues.get(connectionId);
    const index = queue?.indexOf(waiter) ?? -1;
    if (!queue || index < 0) return false;
    queue.splice(index, 1);
    this.queuedAll--;
    if (queue.length === 0) this.queues.delete(connectionId);
    return true;
  }

  /**
   * Gives free permits to queued requests: of the queued profiles with room, the one served
   * longest ago goes first, and a profile never served before goes in its queue's order.
   */
  private grantNext(): void {
    while (this.heldAll < this.limits.global && this.queuedAll > 0) {
      let next: string | undefined;
      for (const id of this.queues.keys()) {
        if (this.holding(id) >= this.limits.perProfile) continue;
        if (next === undefined || (this.servedAt.get(id) ?? 0) < (this.servedAt.get(next) ?? 0)) {
          next = id;
        }
      }
      if (next === undefined) return;
      const waiter = this.queues.get(next)![0]!;
      this.dequeue(next, waiter);
      waiter.grant(this.take(next));
    }
  }
}
