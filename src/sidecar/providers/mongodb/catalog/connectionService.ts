import type { MongoClient } from 'mongodb';
import type { ConnectionData, ConnectionsModel } from '../../../connections/connectionsModel';
import { type AttemptSteps, NO_STEPS } from '../../../operations/connectionAttempts';
import { withAbort } from '../../../platform/abort';
import type { OidcSignIns } from '../auth/oidc/oidcSignIns';
import type { ClientFactory } from '../client/mongoClientFactory';
import { validateConnection } from '../client/validateConnection';
import type { MongoCatalogModel } from './mongoCatalogModel';

export type ConnectionInput = Omit<ConnectionData, 'id'>;
/**
 * Who runs a test: its operation, and the saved profile the configuration edits, or null for a new
 * one. A MONGODB-OIDC test signs in for the saved profile, so a Connect after it asks no second time;
 * a new profile's test signs in for the test alone, and the sign-in is forgotten after it.
 */
export interface TestIdentity {
  operationId: string;
  saved: { connectionId: string } | null;
}

/**
 * A deadline that stops while it is paused: a MONGODB-OIDC test pauses it while the person signs
 * in, because that wait is the person's and has its own 5 minute limit.
 */
function pausableDeadline(ms: number, onExpire: () => void) {
  let left = ms;
  let startedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | null = setTimeout(onExpire, left);
  return {
    pause() {
      if (timer === null) return;
      clearTimeout(timer);
      timer = null;
      left -= Date.now() - startedAt;
    },
    resume() {
      if (timer !== null) return;
      startedAt = Date.now();
      timer = setTimeout(onExpire, Math.max(0, left));
    },
    clear() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    }
  };
}

/** A saved profile with no database tree. */
export type ConnectionProfile = ConnectionData;

/**
 * The error the driver last saw on a server of `client`'s topology, or null. It reads the
 * driver's own topology description, which holds each server's last monitor error.
 */
function lastServerError(client: MongoClient): Error | null {
  const servers = (
    client as unknown as {
      topology?: { description?: { servers?: Map<string, { error?: unknown }> } };
    }
  ).topology?.description?.servers;
  for (const server of servers?.values() ?? []) {
    if (server.error instanceof Error) return server.error;
  }
  return null;
}

export class ConnectionService {
  private connectionsModel: ConnectionsModel;
  private catalogModel: MongoCatalogModel;
  private clientFactory: ClientFactory;
  /** Forgets a new profile's test sign-in after the test. */
  private oidcSignIns: Pick<OidcSignIns, 'signOut'> | undefined;
  constructor(
    connectionsModel: ConnectionsModel,
    catalogModel: MongoCatalogModel,
    clientFactory: ClientFactory,
    oidcSignIns?: Pick<OidcSignIns, 'signOut'>
  ) {
    this.connectionsModel = connectionsModel;
    this.catalogModel = catalogModel;
    this.clientFactory = clientFactory;
    this.oidcSignIns = oidcSignIns;
  }

  async getById(id: string): Promise<ConnectionData | undefined> {
    return this.connectionsModel.getConnectionConfigById(id);
  }

  /**
   * The timeout is an abort, not a `Promise.race` against a `setTimeout`, which would leave the
   * losing side running: a driver still retrying server selection against an unreachable host, on
   * a client the `finally` had already closed. The deadline aborts the controller, the listener
   * closes the client (which is what actually stops the driver), and `withAbort` settles the
   * awaiter. `signal` chains an outside cancel (the operation row) into the same controller.
   *
   * `steps` brackets the SSH tunnel, when the profile has one, and the connect with its ping for
   * the test's log row.
   *
   * With `identity` the test is the person's, so a MONGODB-OIDC profile may sign in through the
   * browser. The deadline then stops while the person is in the browser: the sign-in has its own
   * 5 minute limit and the operation's cancel, and the connect steps before and after the wait keep
   * the deadline. With no identity (an MCP test) no browser opens.
   */
  async testConnection(
    input: ConnectionInput,
    signal?: AbortSignal,
    steps: AttemptSteps = NO_STEPS,
    identity?: TestIdentity
  ): Promise<void> {
    const testConnection: ConnectionData = {
      ...input,
      id: 'test-connection',
      timeout: input.timeout || 5000 // Default 5 second timeout for test connections
    };

    validateConnection(testConnection);

    const controller = new AbortController();
    const onOuterAbort = () => controller.abort(signal?.reason);
    if (signal?.aborted) controller.abort(signal.reason);
    else signal?.addEventListener('abort', onOuterAbort, { once: true });

    let client: MongoClient;
    let deadline: ReturnType<typeof pausableDeadline> | null = null;
    const profileId = identity
      ? (identity.saved?.connectionId ?? `test:${identity.operationId}`)
      : undefined;
    const oidc = identity && {
      interactive: true,
      operationId: identity.operationId,
      ...(profileId ? { profileId } : {}),
      onBrowserWait: (waiting: boolean) => (waiting ? deadline?.pause() : deadline?.resume())
    };
    // The client's build opens the tunnel; with no SSH it opens nothing, so it is no step.
    const build = () =>
      this.clientFactory.createClient(testConnection, undefined, controller.signal, oidc);
    try {
      client =
        testConnection.sshConfig?.enabled && testConnection.sshConfig.host
          ? await steps('tunnel', build, { transport: 'ssh' })
          : await build();
    } catch (error) {
      signal?.removeEventListener('abort', onOuterAbort);
      throw error;
    }

    // The deadline covers the connect + ping, not the client/tunnel build above it.
    // The deadline keeps the error the driver last saw on a server as its cause, so the log row
    // names the stage the driver observed, a DNS or a TLS failure, and not only the timeout.
    // The driver retries a server until its own selection timeout, which equals
    // this deadline, so the deadline is what ends such a test.
    deadline = pausableDeadline(testConnection.timeout || 5000, () => {
      const seen = lastServerError(client);
      controller.abort(
        seen
          ? new Error(`Connection timeout: ${seen.message}`, { cause: seen })
          : new Error('Connection timeout')
      );
    });
    const onAbort = () => {
      this.clientFactory.closeClient(client).catch(() => {});
    };
    controller.signal.addEventListener('abort', onAbort, { once: true });

    try {
      await steps('connect', () =>
        withAbort(
          (async () => {
            await client.connect();
            await client.db('admin').command({ ping: 1 });
          })(),
          controller.signal
        )
      );
    } finally {
      deadline.clear();
      signal?.removeEventListener('abort', onOuterAbort);
      controller.signal.removeEventListener('abort', onAbort);
      await this.clientFactory.closeClient(client);
      // A new profile's test signed in for itself alone: its tokens go with it.
      if (identity && !identity.saved && profileId) this.oidcSignIns?.signOut(profileId);
    }
  }

  /** The connections the app can open: a row of an unregistered provider is not listed. */
  async list(): Promise<{ id: string; name: string; color?: string; sortOrder: number }[]> {
    return this.connectionsModel.list();
  }

  /** The IDs of every saved connection, for the sidebar sync. See `sidebarTree.ts`. */
  async allIds(): Promise<string[]> {
    return this.connectionsModel.allIds();
  }

  async getDatabases(connectionId: string) {
    return this.catalogModel.getDatabases(connectionId);
  }

  async getCollections(connectionId: string, dbName: string) {
    return this.catalogModel.getCollections(connectionId, dbName);
  }

  async getIndexes(connectionId: string, dbName: string, collectionName: string) {
    return this.catalogModel.getIndexes(connectionId, dbName, collectionName);
  }
}
