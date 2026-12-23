import type { MongoClient } from 'mongodb';
import type { ConnectionData } from '../../../connections/connectionsModel';
import type { ConnectionAttemptLog } from '../../../operations/connectionAttempts';
import { logger } from '../../../platform/logger';
import { clientConfigKey } from './clientConfig';
import { failureOnlyOpen } from './failureOnlyOpen';
import type { ClientFactory } from './mongoClientFactory';

const MONITOR_APP_NAME = 'Monghoul Monitor';
const IDLE_TIMEOUT_MS = 120_000; // 2 minutes
const SWEEP_INTERVAL_MS = 60_000; // 1 minute

interface PoolEntry {
  client: MongoClient;
  lastUsed: number;
  /**
   * The configuration revision the client serves. A newer caller whose `key` is
   * the same raises it: a run policy edit does not open the client again.
   */
  revision: number;
  /** `clientConfigKey` of the configuration the client was opened with. */
  key: string;
}

/** An open in flight. `revision` rises as on `PoolEntry`, and the open publishes the latest. */
interface Opening {
  promise: Promise<MongoClient>;
  revision: number;
  key: string;
}

export function isTopologyError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as Record<string, unknown>;
  const name = e['name'] as string | undefined;
  const code = e['code'] as number | undefined;
  if (
    name === 'MongoTopologyClosedError' ||
    name === 'MongoNotConnectedError' ||
    name === 'MongoServerSelectionError' ||
    name === 'MongoNetworkError' ||
    name === 'MongoNetworkTimeoutError'
  ) {
    return true;
  }
  // ECONNREFUSED, ENOTFOUND, ETIMEDOUT etc.
  if (code === 6 || code === 7 || code === 89 || code === 9001) return true;
  return false;
}

export class MonitoringClientPool {
  private pool = new Map<string, PoolEntry>();
  /** Opens in flight, one per profile, so two monitors of one profile share one client. */
  private opening = new Map<string, Opening>();
  /**
   * Raised by every invalidate, per profile. An open that finds it changed when its connect ends
   * closes its client instead of publishing it: the profile was edited, deleted or disconnected
   * while it connected.
   */
  private generation = new Map<string, number>();
  private sweepTimer: ReturnType<typeof setInterval>;
  private clientFactory: ClientFactory;
  /**
   * Throws StaleProfileRevisionError for a configuration an edit ended. The
   * pool calls it first, so a caller that read the profile before an edit of its client gets no
   * client of the old configuration, as the admin role gets none.
   */
  private readonly assertCurrent: (connection: ConnectionData) => void;

  /** A failed open is one `connection` row. */
  private readonly attempts: Pick<ConnectionAttemptLog, 'begin'> | undefined;

  constructor(
    clientFactory: ClientFactory,
    assertCurrent: (connection: ConnectionData) => void,
    attempts?: Pick<ConnectionAttemptLog, 'begin'>
  ) {
    this.clientFactory = clientFactory;
    this.assertCurrent = assertCurrent;
    this.attempts = attempts;
    this.sweepTimer = setInterval(() => this.sweep(), SWEEP_INTERVAL_MS);
    // Allow the process to exit even if the timer is running
    if (this.sweepTimer.unref) this.sweepTimer.unref();
  }

  async getClient(connectionId: string, connection: ConnectionData): Promise<MongoClient> {
    this.assertCurrent(connection);
    const revision = connection.configRevision ?? 0;
    const key = clientConfigKey(connection);
    // A client or an open serves a caller at its revision or an older one, and a newer one that
    // opens the same client (a run policy edit); its revision then rises.
    const serves = (held: { revision: number; key: string }) =>
      held.revision >= revision || held.key === key;
    const entry = this.pool.get(connectionId);
    if (entry && serves(entry)) {
      entry.revision = Math.max(entry.revision, revision);
      entry.lastUsed = Date.now();
      return entry.client;
    }
    const inFlight = this.opening.get(connectionId);
    if (inFlight && serves(inFlight)) {
      inFlight.revision = Math.max(inFlight.revision, revision);
      return inFlight.promise;
    }
    // A client opened for an older configuration never serves a newer one, and an open in flight
    // for one publishes nothing: two opens of one profile would both publish, and the second
    // would leak the first client. No await before the new open is recorded: `invalidate` does its
    // bookkeeping before its first await, and a second caller in that gap would open again.
    if (entry || inFlight) void this.invalidate(connectionId);

    const record: Opening = { promise: Promise.resolve(null as never), revision, key };
    record.promise = this.open(connectionId, connection, record);
    this.opening.set(connectionId, record);
    try {
      return await record.promise;
    } finally {
      if (this.opening.get(connectionId) === record) this.opening.delete(connectionId);
    }
  }

  private async open(
    connectionId: string,
    connection: ConnectionData,
    record: Opening
  ): Promise<MongoClient> {
    const generation = this.generation.get(connectionId) ?? 0;
    const client = await failureOnlyOpen(this.attempts, connection, undefined, async () => {
      const opened = await this.clientFactory.createClient(connection, {
        appName: MONITOR_APP_NAME
      });
      try {
        await opened.connect();
        return opened;
      } catch (error) {
        // A client whose connect failed is closed, with its tunnel, and not kept.
        await this.clientFactory.closeClient(opened).catch(() => {});
        throw error;
      }
    });
    if ((this.generation.get(connectionId) ?? 0) !== generation) {
      await this.clientFactory.closeClient(client).catch(() => {});
      throw new Error('The connection was closed while its monitor connected.');
    }

    this.pool.set(connectionId, {
      client,
      lastUsed: Date.now(),
      revision: record.revision,
      key: record.key
    });
    logger.debug({ connectionId }, 'monitoring pool: client created');
    return client;
  }

  /**
   * Closes the profile's client; an open in flight for it publishes nothing. With
   * `below`, an edit's new revision, only a client or an open for an older revision goes.
   */
  async invalidate(connectionId: string, below?: number): Promise<void> {
    const older = (revision: number) => below === undefined || revision < below;
    const inFlight = this.opening.get(connectionId);
    if (below === undefined || (inFlight && older(inFlight.revision))) {
      this.generation.set(connectionId, (this.generation.get(connectionId) ?? 0) + 1);
      this.opening.delete(connectionId);
    }
    const entry = this.pool.get(connectionId);
    if (!entry || !older(entry.revision)) return;
    this.pool.delete(connectionId);
    try {
      await this.clientFactory.closeClient(entry.client);
    } catch (err) {
      logger.warn({ connectionId, err }, 'monitoring pool: error closing client');
    }
    logger.debug({ connectionId }, 'monitoring pool: client invalidated');
  }

  /**
   * Closes the profile's client only while the pool still holds `client`: a monitor whose command
   * failed on a client an edit closed must not close the newer client another monitor opened.
   */
  async dropClient(connectionId: string, client: MongoClient): Promise<void> {
    if (this.pool.get(connectionId)?.client !== client) return;
    await this.invalidate(connectionId);
  }

  async closeAll(): Promise<void> {
    clearInterval(this.sweepTimer);
    // An open in flight publishes nothing after this: no sweep would close its client.
    for (const connectionId of this.opening.keys()) {
      this.generation.set(connectionId, (this.generation.get(connectionId) ?? 0) + 1);
    }
    this.opening.clear();
    const entries = [...this.pool.entries()];
    this.pool.clear();
    await Promise.all(
      entries.map(([connectionId, { client }]) =>
        this.clientFactory.closeClient(client).catch((err) => {
          logger.warn({ connectionId, err }, 'monitoring pool: error closing client on shutdown');
        })
      )
    );
    logger.debug('monitoring pool: all clients closed');
  }

  private sweep(): void {
    const now = Date.now();
    for (const [connectionId, entry] of this.pool) {
      if (now - entry.lastUsed > IDLE_TIMEOUT_MS) {
        this.pool.delete(connectionId);
        this.clientFactory.closeClient(entry.client).catch((err) => {
          logger.warn({ connectionId, err }, 'monitoring pool: error closing idle client');
        });
        logger.debug({ connectionId }, 'monitoring pool: idle client swept');
      }
    }
  }
}
