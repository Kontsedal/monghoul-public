import { MONGODB_PROVIDER_ID } from '@shared/providers/providerTypes';
import { MongoClient, type MongoClientOptions } from 'mongodb';
import type { ConnectionData } from '../../../connections/connectionsModel';
import { currentAttemptScope } from '../../../operations/attemptScope';
import {
  type AttemptSecret,
  type AttemptSteps,
  type ConnectionAttemptLog,
  NO_STEPS,
  openAttemptOf
} from '../../../operations/connectionAttempts';
import type { OperationsModel, StopReason } from '../../../operations/operationsModel';
import { scheduleOperationRemoval } from '../../../operations/withOperation';
import { withAbort } from '../../../platform/abort';
import { logger, serializeError } from '../../../platform/logger';
import type { SSHTunnelService, TunnelInfo } from '../../../platform/sshTunnelService';
import { durationBucket, errorCategory, getTelemetry, TelemetryEvents } from '../../../telemetry';
import { mongoConnectionSecrets } from '../../profile/connectionSecrets';
import { applyStoredPassword } from '../../profile/sessionPasswords';
import { ProfileNotFoundError, StaleProfileRevisionError } from '../../providerUnavailable';
import type { OidcClientContext } from '../auth/oidc/oidcCallback';
import type { OidcSignIns } from '../auth/oidc/oidcSignIns';
import { clientConfigKey } from './clientConfig';
import { buildMongoClientOptions } from './mongoClientOptions';
import { modifyUriForTunnel, parseUri } from './mongoUri';

/** A pooled connection: the client and its associated tunnel. */
interface PooledConnection {
  client: MongoClient;
  tunnel?: TunnelInfo;
  connectionId: string;
  /** The revision served; a newer caller with the same `key` raises it without reopening. */
  revision: number;
  /** `clientConfigKey` of the configuration the client was opened with. */
  key: string;
  createdAt: Date;
  lastUsedAt: Date;
}

/** An in-flight connect, shared by every caller that asked for the same connection. */
interface ConnectAttempt {
  promise: Promise<PooledConnection>;
  /** Aborting this kills the attempt itself — see the note on `connecting`. */
  controller: AbortController;
  /** The configuration revision the attempt connects for; as on the pool. */
  revision: number;
  /** `clientConfigKey` of the configuration the attempt connects with. */
  key: string;
  /** The attempt's operation row, `connect:<connectionId>`. */
  operationId: string;
}

/**
 * The URI with the password, for the attempt's secret list; without one `createConnection` throws
 * inside the attempt.
 */
function storedUriOf(connection: ConnectionData): string {
  try {
    return applyStoredPassword(connection);
  } catch {
    return connection.uri;
  }
}

/** What a MongoDB open's message can echo: the profile's secrets, and its URI with the password. */
export function mongoOpenSecrets(connection: ConnectionData): AttemptSecret[] {
  // The URI with the session password goes in too: the driver can echo it.
  return [
    ...mongoConnectionSecrets(connection),
    ...mongoConnectionSecrets({ ...connection, uri: storedUriOf(connection) })
  ];
}

/** The ping of a pooled client that failed: its times in ms since the epoch, and its error. */
interface DeadPing {
  startedAt: number;
  finishedAt: number;
  error: unknown;
}

/** The reason the attempt controller aborts with; `connectionTree.connect` maps it to a 4xx. */
export const CONNECTION_CANCELLED = 'Connection cancelled';

/** What the pool writes its attempt rows through, and how it makes a client. */
export interface ConnectionPoolParts {
  /** The attempt recorder: a connect is one `connection` row. */
  attempts?: Pick<ConnectionAttemptLog, 'begin'>;
  /** Makes the driver's client; a unit test passes a fake. */
  newClient?: (uri: string, options: MongoClientOptions) => MongoClient;
  /** The runtime's MONGODB-OIDC token store; a test that builds none gets the typed error. */
  oidc?: OidcSignIns;
}

/** Persistent MongoDB clients, reused across query executions. */
export class ConnectionPool {
  private connections: Map<string, PooledConnection> = new Map();

  /** One connect per id. A caller's signal detaches only that caller; the attempt's aborts all. */
  private connecting: Map<string, ConnectAttempt> = new Map();

  /** Profiles deleted in this process (`refuse`): the pool opens no client for them. */
  private readonly deleted = new Set<string>();

  /** Per profile, the lowest configuration revision it may still connect at. */
  private readonly floors = new Map<string, number>();

  private readonly tunnels: SSHTunnelService;

  /** Absent in a unit test, which then skips the registration. */
  private readonly operationsModel: OperationsModel | null;

  private readonly attempts: Pick<ConnectionAttemptLog, 'begin'> | null;
  private readonly newClient: (uri: string, options: MongoClientOptions) => MongoClient;
  private readonly oidc: OidcSignIns | null;

  /** Profiles whose ping failed, with reconnect counts; the next connect is a reconnect row. */
  private readonly lost = new Map<string, number>();

  constructor(
    tunnels: SSHTunnelService,
    operationsModel: OperationsModel | null = null,
    parts: ConnectionPoolParts = {}
  ) {
    this.tunnels = tunnels;
    this.operationsModel = operationsModel;
    this.attempts = parts.attempts ?? null;
    this.newClient = parts.newClient ?? ((uri, options) => new MongoClient(uri, options));
    this.oidc = parts.oidc ?? null;
  }

  /** `callerSignal` detaches this caller from a shared attempt; it does not cancel it. */
  async getOrCreate(connection: ConnectionData, callerSignal?: AbortSignal): Promise<MongoClient> {
    const connectionId = connection.id;
    const wanted = connection.configRevision ?? 0;
    const key = clientConfigKey(connection);

    /** The ping this caller found dead: the reconnect it begins starts there. */
    let deadPing: DeadPing | undefined;
    // Each pass decides with no await before acting; an await loops, since another caller may
    // enter.
    for (;;) {
      // A caller that read the profile before its delete opens nothing.
      if (this.deleted.has(connectionId)) throw new ProfileNotFoundError(connectionId);
      // A caller that read the profile before an edit opens and joins nothing.
      if (this.isStale(connectionId, wanted, key))
        throw new StaleProfileRevisionError(connectionId);
      this.replaceOlder(connectionId, wanted, key);

      const existing = this.connections.get(connectionId);
      if (existing) {
        // The ping honours the caller's signal: a dead server can block until server selection
        // times out.
        const pingedAt = Date.now();
        const ping = existing.client.db('admin').command({ ping: 1 });
        try {
          await (callerSignal ? withAbort(ping, callerSignal) : ping);
        } catch (error) {
          // One caller giving up does not mean the connection is dead.
          if (callerSignal?.aborted) throw error;
          logger.warn({ connectionId }, 'Connection is dead, reconnecting');
          // The finder runs once on the new client; nothing the lost client ran is resent.
          if (!this.lost.has(connectionId)) this.lost.set(connectionId, 0);
          deadPing = { startedAt: pingedAt, finishedAt: Date.now(), error };
          await this.closePooled(connectionId, existing);
          continue;
        }
        // Replaced or stale while the ping ran: decide again.
        if (
          this.connections.get(connectionId) !== existing ||
          existing.revision < wanted ||
          this.isStale(connectionId, wanted, key)
        ) {
          continue;
        }
        existing.lastUsedAt = new Date();
        return existing.client;
      }

      // Check if already connecting (prevent race conditions)
      const inFlight = this.connecting.get(connectionId);
      if (inFlight) {
        const pooled = await awaitAttempt(inFlight, callerSignal);
        this.assertCurrent(connection);
        return pooled.client;
      }

      const attempt = this.startAttempt(connection, key, deadPing);
      this.connecting.set(connectionId, attempt);
      const pooled = await awaitAttempt(attempt, callerSignal);
      // An edit that landed while it connected ended this caller's configuration.
      this.assertCurrent(connection);
      return pooled.client;
    }
  }

  /** Under the floor, or under a client or connect with another configuration. */
  private isStale(connectionId: string, wanted: number, key: string): boolean {
    if (wanted < (this.floors.get(connectionId) ?? 0)) return true;
    const newer = [this.connections.get(connectionId), this.connecting.get(connectionId)];
    return newer.some((held) => held !== undefined && held.revision > wanted && held.key !== key);
  }

  /** Throws `StaleProfileRevisionError`; asked by callers that open their own client. */
  assertCurrent(connection: ConnectionData): void {
    const wanted = connection.configRevision ?? 0;
    if (this.isStale(connection.id, wanted, clientConfigKey(connection))) {
      throw new StaleProfileRevisionError(connection.id);
    }
  }

  /** An edit of the client at `revision`: callers that read an older revision are stale. */
  raiseFloor(connectionId: string, revision: number): void {
    if (revision > (this.floors.get(connectionId) ?? 0)) this.floors.set(connectionId, revision);
  }

  /** A same-key older client serves the newer revision; others close. Synchronous on purpose. */
  private replaceOlder(connectionId: string, wanted: number, key: string): void {
    const pooled = this.connections.get(connectionId);
    if (pooled && pooled.revision < wanted) {
      if (pooled.key === key) pooled.revision = wanted;
      else void this.closePooled(connectionId, pooled);
    }
    const attempt = this.connecting.get(connectionId);
    if (attempt && attempt.revision < wanted) {
      if (attempt.key === key) attempt.revision = wanted;
      else this.cancelAttempt(connectionId, attempt);
    }
  }

  /** Cancel and remove a connect at once, so no caller joins it; its row settles `cancelled`. */
  private cancelAttempt(
    connectionId: string,
    attempt: ConnectAttempt,
    reason: StopReason = 'user'
  ): void {
    if (this.connecting.get(connectionId) === attempt) this.connecting.delete(connectionId);
    if (!this.operationsModel?.stop(attempt.operationId, reason)) {
      attempt.controller.abort(new Error(CONNECTION_CANCELLED));
    }
  }

  /** The row id `connect:<connectionId>` is deterministic, so a cancel needs no id passed back. */
  private startAttempt(
    connection: ConnectionData,
    key: string,
    deadPing: DeadPing | undefined
  ): ConnectAttempt {
    const connectionId = connection.id;
    const operationId = `connect:${connectionId}`;
    const controller = new AbortController();
    const model = this.operationsModel;

    model?.register(operationId, () => controller.abort(new Error(CONNECTION_CANCELLED)), {
      kind: 'connect',
      title: `Connecting to ${connection.name}`,
      connectionId,
      progressDescription: 'Establishing connection…',
      quiet: true,
      cancellable: true,
      // Every caller of the profile joins this attempt, a user too: an MCP stop must not end it.
      shared: true
    });

    const startedAt = Date.now();
    const attempt: ConnectAttempt = {
      promise: Promise.resolve(null as never),
      controller,
      revision: connection.configRevision ?? 0,
      key,
      operationId
    };
    // Its own row id; the first caller's scope owns it.
    const lost = this.lost.get(connectionId);
    if (lost !== undefined) this.lost.set(connectionId, lost + 1);
    // A reconnect starts at the failed ping, so its wait is in the row.
    const pinged = lost === undefined ? undefined : deadPing;
    const row =
      this.attempts?.begin(
        {
          ...openAttemptOf({
            providerId: MONGODB_PROVIDER_ID,
            connectionId,
            label: connection.name,
            configRevision: connection.configRevision,
            secrets: mongoOpenSecrets(connection),
            reconnect: lost === undefined ? undefined : lost + 1
          }),
          ...(pinged ? { startedAt: pinged.startedAt } : {})
        },
        controller.signal
      ) ?? null;
    if (pinged) row?.stepBefore('identity', pinged.startedAt, pinged.finishedAt, pinged.error);
    const steps = row?.step ?? NO_STEPS;
    attempt.promise = this.createConnection(connection, controller.signal, steps, operationId).then(
      async (built) => {
        // Only the current attempt publishes. A cancelled one threw already; this is the guard.
        if (this.connecting.get(connectionId) !== attempt) {
          await this.discardAttempt(connectionId, built.client, built.tunnel);
          void row?.cancel();
          throw new Error(CONNECTION_CANCELLED);
        }
        this.connecting.delete(connectionId);
        this.lost.delete(connectionId);
        const pooled: PooledConnection = {
          ...built,
          revision: attempt.revision,
          key,
          createdAt: new Date(),
          lastUsedAt: new Date()
        };
        this.connections.set(connectionId, pooled);
        logger.info({ connectionId }, 'Created new pooled connection');
        model?.complete(operationId);
        // Once per real connect.
        getTelemetry().track(TelemetryEvents.CONNECTION_OPENED, {
          provider: MONGODB_PROVIDER_ID,
          success: true,
          auth_method: connection.authMethod ?? 'none',
          has_ssh: Boolean(connection.sshConfig?.enabled),
          duration_bucket: durationBucket(Date.now() - startedAt)
        });
        // The connect does not wait for its row to end: a slow log store slows no caller.
        void row?.succeed();
        return pooled;
      },
      (error) => {
        if (this.connecting.get(connectionId) === attempt) this.connecting.delete(connectionId);
        if (!controller.signal.aborted) {
          getTelemetry().track(TelemetryEvents.CONNECTION_OPENED, {
            provider: MONGODB_PROVIDER_ID,
            success: false,
            auth_method: connection.authMethod ?? 'none',
            has_ssh: Boolean(connection.sshConfig?.enabled),
            error_category: errorCategory(error instanceof Error ? error.message : String(error)),
            duration_bucket: durationBucket(Date.now() - startedAt)
          });
        }
        // `stop()` already settled an aborted attempt as `cancelled`.
        if (model && !controller.signal.aborted) {
          model.markAsFailed(operationId, error instanceof Error ? error.message : String(error));
          scheduleOperationRemoval(model, operationId);
        }
        // An aborted attempt's row ends `cancelled`; a failure's names its stage.
        void row?.fail(error);
        throw error;
      }
    );

    return attempt;
  }

  /** `steps` brackets the raw tunnel and driver calls for the attempt's row, before any wording. */
  private async createConnection(
    connection: ConnectionData,
    signal: AbortSignal,
    steps: AttemptSteps = NO_STEPS,
    operationId: string | null = null
  ): Promise<{ client: MongoClient; tunnel?: TunnelInfo; connectionId: string }> {
    /**
     * Applied here and in `MongoClientFactory`; missing either breaks queries or Test and
     * monitoring.
     */
    let uri = applyStoredPassword(connection);
    let tunnel: TunnelInfo | undefined;

    if (connection.sshConfig?.enabled && connection.sshConfig.host) {
      const { host, port } = parseUri(connection.uri);
      const tunnelManager = this.tunnels;

      try {
        const ssh = connection.sshConfig;
        tunnel = await steps('tunnel', () => tunnelManager.createTunnel(ssh, host, port, signal), {
          transport: 'ssh'
        });
        uri = modifyUriForTunnel(uri, tunnel.localPort);
      } catch (error) {
        if (signal.aborted) throw error;
        // The cause keeps a host-key refusal's code and keys for the tRPC error.
        throw new Error(`SSH tunnel creation failed: ${(error as Error).message}`, {
          cause: error
        });
      }
    }

    // A cancel that landed while the tunnel was coming up leaves an established tunnel behind.
    if (signal.aborted) {
      await this.discardAttempt(connection.id, undefined, tunnel);
      throw signal.reason;
    }

    const oidc = this.oidcContext(connection, signal, operationId);
    const options = buildMongoClientOptions(connection, oidc ?? undefined);
    const client = this.newClient(uri, options);

    // Closing the MongoClient mid-connect is what stops the driver retrying.
    const onAbort = () => {
      this.discardAttempt(connection.id, client, tunnel).catch(() => {});
    };
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      await steps('connect', () => withAbort(client.connect(), signal));
    } finally {
      signal.removeEventListener('abort', onAbort);
      oidc?.connected();
    }
    if (signal.aborted) {
      await this.discardAttempt(connection.id, client, tunnel);
      throw signal.reason;
    }

    // Connection monitoring. Only this client's own entry goes: a newer client may hold the ID.
    client.on('close', () => {
      logger.info({ connectionId: connection.id }, 'Connection closed');
      if (this.connections.get(connection.id)?.client === client) {
        this.connections.delete(connection.id);
      }
    });

    client.on('error', (error) => {
      logger.error(
        { connectionId: connection.id, error: serializeError(error) },
        'Connection error'
      );
    });

    return { client, tunnel, connectionId: connection.id };
  }

  /**
   * OIDC: the first caller decides whether a browser may open; later sign-ins follow the work's
   * scope.
   */
  private oidcContext(
    connection: ConnectionData,
    signal: AbortSignal,
    operationId: string | null
  ): (OidcClientContext & { connected(): void }) | null {
    if (!this.oidc) return null;
    const first = currentAttemptScope();
    let connecting = true;
    return {
      signIns: this.oidc,
      profileId: connection.id,
      interactive: () => (connecting ? first : currentAttemptScope()).origin === 'user',
      operationId: () =>
        connecting
          ? (first.parentOperationId ?? operationId)
          : currentAttemptScope().parentOperationId,
      signal,
      connected: () => {
        connecting = false;
      }
    };
  }

  /** Never rejects: it runs off an abort listener, and the awaiter already heard of the cancel. */
  private async discardAttempt(
    connectionId: string,
    client: MongoClient | undefined,
    tunnel: TunnelInfo | undefined
  ): Promise<void> {
    if (client) {
      try {
        await client.close();
      } catch (error) {
        logger.warn(
          { connectionId, error: serializeError(error) },
          'Error closing client of a cancelled connection attempt'
        );
      }
    }
    if (tunnel) {
      try {
        await tunnel.close();
      } catch (error) {
        logger.warn(
          { connectionId, error: serializeError(error) },
          'Error closing tunnel of a cancelled connection attempt'
        );
      }
    }
  }

  /** Close client, tunnel and connect; waiters reject. With `below`, only older revisions close. */
  async close(connectionId: string, below?: number): Promise<void> {
    if (below !== undefined) this.raiseFloor(connectionId, below);
    // After a disconnect or an edit, the next connect is an open, not a reconnect.
    this.lost.delete(connectionId);
    const older = (revision: number) => below === undefined || revision < below;
    const attempt = this.connecting.get(connectionId);
    // An edit's cancel says why; a disconnect's and a delete's are the user's.
    const reason = below === undefined ? 'user' : 'profile-changed';
    if (attempt && older(attempt.revision)) this.cancelAttempt(connectionId, attempt, reason);
    const pooled = this.connections.get(connectionId);
    if (pooled && older(pooled.revision)) await this.closePooled(connectionId, pooled);
  }

  /** `getOrCreate` throws `ProfileNotFoundError` until `allow`, if the delete fails. */
  refuse(connectionId: string): void {
    this.deleted.add(connectionId);
  }

  allow(connectionId: string): void {
    this.deleted.delete(connectionId);
  }

  /** Removes `pooled` if it is still the profile's entry, then closes its client and tunnel. */
  private async closePooled(connectionId: string, pooled: PooledConnection): Promise<void> {
    if (this.connections.get(connectionId) === pooled) this.connections.delete(connectionId);

    try {
      await pooled.client.close();
    } catch (error) {
      logger.error({ connectionId, error: serializeError(error) }, 'Error closing client');
    }

    if (pooled.tunnel) {
      try {
        await pooled.tunnel.close();
      } catch (error) {
        logger.error({ connectionId, error: serializeError(error) }, 'Error closing tunnel');
      }
    }

    logger.info({ connectionId }, 'Closed connection');
  }

  async closeAll(): Promise<void> {
    const connectionIds = [...new Set([...this.connections.keys(), ...this.connecting.keys()])];
    await Promise.all(connectionIds.map((id) => this.close(id)));
    logger.info({ connectionCount: connectionIds.length }, 'All connections closed');
  }

  has(connectionId: string): boolean {
    return this.connections.has(connectionId);
  }

  get size(): number {
    return this.connections.size;
  }

  /** Connection stats, for debugging. */
  getStats(): { connectionId: string; createdAt: Date; lastUsedAt: Date }[] {
    return Array.from(this.connections.values()).map((p) => ({
      connectionId: p.connectionId,
      createdAt: p.createdAt,
      lastUsedAt: p.lastUsedAt
    }));
  }
}

/** Await a shared attempt for one caller; an aborting caller leaves, the attempt goes on. */
function awaitAttempt(
  attempt: ConnectAttempt,
  callerSignal?: AbortSignal
): Promise<PooledConnection> {
  return callerSignal ? withAbort(attempt.promise, callerSignal) : attempt.promise;
}
