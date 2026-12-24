/**
 * The catalog client role.
 *
 * A catalog refresh reads the server through a client of its own, beside the pooled query client.
 * The refreshes of one profile configuration that overlap share one client, so three refreshes at
 * once open one client and one SSH tunnel, not three. The first holder opens it with the
 * configuration it read, later holders join it, and the last one to let go closes it. So no catalog
 * client stays open while no refresh runs. When the profile's generation ends (an edit of its
 * client, a disconnect, a delete), `closeProfile` closes it at once; the refreshes that held it
 * are cancelled by then.
 */

import type { ConnectionData } from '@shared/connectionTypes';
import type { MongoClient } from 'mongodb';
import type { ConnectionAttemptLog } from '../../../operations/connectionAttempts';
import { withAbort } from '../../../platform/abort';
import { logger, serializeError } from '../../../platform/logger';
import { clientConfigKey } from './clientConfig';
import { failureOnlyOpen } from './failureOnlyOpen';
import type { ClientFactory } from './mongoClientFactory';

interface Entry {
  connectionId: string;
  /** The configuration revision the client was opened for. */
  revision: number;
  /** The client, connected, or the reason it could not open. */
  client: Promise<MongoClient>;
  holders: number;
  /** Aborts an open still in progress when every holder has let go. */
  opening: AbortController;
  closed: boolean;
}

export interface CatalogClientLease {
  client: MongoClient;
  /** Lets go of the client; the last holder's release closes it. Safe to call twice. */
  release(): Promise<void>;
}

export class CatalogClients {
  private readonly factory: ClientFactory;
  /** By profile ID and client configuration key. */
  private readonly entries = new Map<string, Entry>();

  /** A failed open is one `connection` row. */
  private readonly attempts: Pick<ConnectionAttemptLog, 'begin'> | undefined;

  constructor(factory: ClientFactory, attempts?: Pick<ConnectionAttemptLog, 'begin'>) {
    this.factory = factory;
    this.attempts = attempts;
  }

  /** How many catalog clients are open or opening. For tests and diagnostics. */
  get size(): number {
    return this.entries.size;
  }

  /**
   * A connected client for `connection`'s configuration: the open one, or a new one. `signal`
   * stops this caller's wait; the open goes on while another holder waits for it.
   */
  async acquire(connection: ConnectionData, signal: AbortSignal): Promise<CatalogClientLease> {
    const key = `${connection.id}\u001e${clientConfigKey(connection)}`;
    let entry = this.entries.get(key);
    if (!entry) {
      const opening = new AbortController();
      const created: Entry = {
        connectionId: connection.id,
        revision: connection.configRevision ?? 0,
        client: this.open(connection, opening.signal),
        holders: 0,
        opening,
        closed: false
      };
      // A failed open leaves no entry, so the next refresh tries again.
      created.client.catch(() => {
        if (this.entries.get(key) === created) this.entries.delete(key);
      });
      this.entries.set(key, created);
      entry = created;
    }
    const held = entry;
    held.holders += 1;
    let released = false;
    const release = async () => {
      if (released) return;
      released = true;
      held.holders -= 1;
      if (held.holders === 0) await this.close(key, held);
    };
    try {
      const client = await withAbort(held.client, signal);
      return { client, release };
    } catch (error) {
      await release();
      throw error;
    }
  }

  /**
   * Closes the profile's catalog clients at once: its generation ended. With `below`, an edit at
   * that revision, only the clients of older revisions close, as in the pool and the admin role:
   * a refresh that already opened a client at the new revision keeps it.
   */
  async closeProfile(connectionId: string, below?: number): Promise<void> {
    const closing = [...this.entries]
      .filter(
        ([, entry]) =>
          entry.connectionId === connectionId && (below === undefined || entry.revision < below)
      )
      .map(([key, entry]) => this.close(key, entry));
    await Promise.all(closing);
  }

  /** Closes every catalog client: the runtime shuts down. */
  async closeAll(): Promise<void> {
    await Promise.all([...this.entries].map(([key, entry]) => this.close(key, entry)));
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

  private async close(key: string, entry: Entry): Promise<void> {
    if (entry.closed) return;
    entry.closed = true;
    if (this.entries.get(key) === entry) this.entries.delete(key);
    entry.opening.abort(new Error('The catalog client is no longer needed'));
    const client = await entry.client.catch(() => null);
    if (!client) return;
    await this.factory.closeClient(client).catch((error) => {
      logger.warn({ error: serializeError(error) }, 'A catalog client did not close');
    });
  }
}
