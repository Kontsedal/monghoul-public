/**
 * The admin client role.
 *
 * Some features read or write the server through a client of their own, beside the pooled query
 * client: stats, the schema fallback, collection admin, users, the Database Map and the database
 * transfers. Each caller acquires its own client, and the configuration it read must still be
 * current. The caller's signal stops the open and closes the client later. The end of the
 * profile's generation (an edit of its client, a disconnect, a delete) closes the clients the
 * profile holds; an edit closes only the clients of older revisions. The profile service stops
 * the callers' operations first, so a closed client usually fails nothing the user still waits on.
 */

import type { ConnectionData } from '@shared/connectionTypes';
import type { MongoClient } from 'mongodb';
import type { ConnectionAttemptLog } from '../../../operations/connectionAttempts';
import { withAbort } from '../../../platform/abort';
import { logger, serializeError } from '../../../platform/logger';
import { failureOnlyOpen } from './failureOnlyOpen';
import type { ClientFactory } from './mongoClientFactory';

export interface AdminClientLease {
  client: MongoClient;
  /** Closes the client. Safe to call twice. */
  release(): Promise<void>;
}

interface Held {
  connectionId: string;
  /** The configuration revision the client was opened for. */
  revision: number;
  /** The client, connected, or the reason it could not open. */
  client: Promise<MongoClient>;
  /** Aborts an open still in progress. */
  opening: AbortController;
  /** The close, once it started; a second release waits on the same one. */
  closing?: Promise<void>;
}

export class AdminClients {
  private readonly factory: ClientFactory;
  /** Throws StaleProfileRevisionError when an edit ended the caller's configuration. */
  private readonly assertCurrent: (connection: ConnectionData) => void;
  private readonly held = new Set<Held>();

  /** A failed open is one `connection` row. */
  private readonly attempts: Pick<ConnectionAttemptLog, 'begin'> | undefined;

  constructor(
    factory: ClientFactory,
    assertCurrent: (connection: ConnectionData) => void,
    attempts?: Pick<ConnectionAttemptLog, 'begin'>
  ) {
    this.factory = factory;
    this.assertCurrent = assertCurrent;
    this.attempts = attempts;
  }

  /** Throws StaleProfileRevisionError when an edit ended `connection`'s configuration. */
  assertCurrentConfiguration(connection: ConnectionData): void {
    this.assertCurrent(connection);
  }

  /** How many admin clients are open or opening. For tests and diagnostics. */
  get size(): number {
    return this.held.size;
  }

  /**
   * A connected client for `connection`'s configuration, opened for this caller alone. Refuses a
   * configuration an edit ended. `signal` stops the open; once it is open, an abort closes it.
   */
  async acquire(connection: ConnectionData, signal: AbortSignal): Promise<AdminClientLease> {
    signal.throwIfAborted();
    this.assertCurrent(connection);
    const opening = new AbortController();
    const entry: Held = {
      connectionId: connection.id,
      revision: connection.configRevision ?? 0,
      client: this.open(connection, opening.signal),
      opening
    };
    this.held.add(entry);
    const release = () => this.close(entry);
    const onAbort = () => void release();
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      const client = await withAbort(entry.client, signal);
      // An edit that landed while it opened ended this caller's configuration.
      this.assertCurrent(connection);
      return {
        client,
        release: async () => {
          signal.removeEventListener('abort', onAbort);
          await release();
        }
      };
    } catch (error) {
      signal.removeEventListener('abort', onAbort);
      await release();
      throw error;
    }
  }

  /**
   * Closes the profile's admin clients: its generation ended. With `below`, an edit at that
   * revision, only the clients of older revisions close.
   */
  async closeProfile(connectionId: string, below?: number): Promise<void> {
    const closing = [...this.held]
      .filter(
        (entry) =>
          entry.connectionId === connectionId && (below === undefined || entry.revision < below)
      )
      .map((entry) => this.close(entry));
    await Promise.all(closing);
  }

  /** Closes every admin client: the runtime shuts down. */
  async closeAll(): Promise<void> {
    await Promise.all([...this.held].map((entry) => this.close(entry)));
  }

  private open(connection: ConnectionData, signal: AbortSignal): Promise<MongoClient> {
    return failureOnlyOpen(this.attempts, connection, signal, async () => {
      const client = await this.factory.createClient(connection, undefined, signal);
      try {
        await withAbort(client.connect(), signal);
        return client;
      } catch (error) {
        await this.factory.closeClient(client).catch(() => {});
        throw error;
      }
    });
  }

  private close(entry: Held): Promise<void> {
    entry.closing ??= this.closeOnce(entry);
    return entry.closing;
  }

  private async closeOnce(entry: Held): Promise<void> {
    this.held.delete(entry);
    entry.opening.abort(new Error('The admin client is no longer needed'));
    const client = await entry.client.catch(() => null);
    if (!client) return;
    await this.factory.closeClient(client).catch((error) => {
      logger.warn({ error: serializeError(error) }, 'An admin client did not close');
    });
  }
}

/** Runs `run` with an admin client, and closes the client on every exit. */
export async function withAdminClient<T>(
  clients: AdminClients,
  connection: ConnectionData,
  signal: AbortSignal,
  run: (client: MongoClient) => Promise<T>
): Promise<T> {
  const lease = await clients.acquire(connection, signal);
  try {
    return await run(lease.client);
  } finally {
    await lease.release();
  }
}
