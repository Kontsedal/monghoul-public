/**
 * A profile generation's PostgreSQL metadata clients (two per database, 60 s idle) and SSH tunnel.
 */
import { readFile } from 'node:fs/promises';
import type { SSHConfig } from '@shared/connectionTypes';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import { POSTGRESQL_PROVIDER_ID } from '@shared/providers/providerTypes';
import type pg from 'pg';
import { type ConnectionAttemptLog, NO_STEPS } from '../../../operations/connectionAttempts';
import {
  type GenerationAttemptState,
  GenerationAttempts,
  newAttemptState
} from '../../../operations/generationAttempts';
import { withAbort } from '../../../platform/abort';
import { logger, serializeError } from '../../../platform/logger';
import type { SSHTunnel, TunnelInfo } from '../../../platform/sshTunnelService';
import { CONNECTION_CANCELLED } from '../../mongodb/client/connectionPool';
import { networkConnectionSecrets } from '../../profile/connectionSecrets';
import { StaleProfileRevisionError } from '../../providerUnavailable';
import type { SqlTarget } from '../../sql/profile/sqlTarget';
import { connectClient, destroySocket, watchIdle } from './postgresqlConnect';
import { identityTypes } from './postgresqlDriver';
import { postgresDialHost, postgresHostOf, postgresTlsOptions } from './postgresqlTls';

/** What a connection of a profile needs: the config of one revision and its secrets in memory. */
export type PostgresqlTarget = SqlTarget<PostgresqlConfig>;

/** The longest a metadata statement runs. */
const METADATA_STATEMENT_LIMIT_MS = 30_000;
/** The metadata clients of one database in one generation. */
export const METADATA_CLIENTS_PER_DATABASE = 2;
/** A metadata client with no use for this long closes. */
export const METADATA_IDLE_MS = 60_000;

/** The `pg` client name: a session of Monghoul shows as one in `pg_stat_activity`. */
const APPLICATION_NAME = 'Monghoul';

/** libpq environment values `pg` would read; the runtime clears them, so none apply. */
const LIBPQ_ENVIRONMENT = [
  'PGHOST',
  'PGPORT',
  'PGUSER',
  'PGDATABASE',
  'PGPASSWORD',
  'PGPASSFILE',
  'PGOPTIONS',
  'PGBINARY',
  'PGCLIENTENCODING',
  'PGREPLICATION',
  'PGSSLMODE',
  'PGSSLNEGOTIATION',
  'PGAPPNAME',
  'PGCONNECT_TIMEOUT'
];

/** Removes the libpq environment values from the sidecar's process; the runtime calls it once. */
export function clearLibpqEnvironment(env: Record<string, string | undefined> = process.env): void {
  for (const key of LIBPQ_ENVIRONMENT) delete env[key];
}

/** The SSH settings of the tunnel, in the shape `SSHTunnelService` takes. */
export function sshConfigOf(target: PostgresqlTarget): SSHConfig | null {
  const ssh = target.config.ssh;
  if (!ssh) return null;
  return {
    enabled: true,
    host: ssh.host,
    port: ssh.port,
    username: ssh.username,
    authMethod: ssh.authMethod,
    password: target.sshPassword,
    privateKeyPath: ssh.privateKeyPath,
    hostKey: ssh.hostKey
  };
}

/** The CA text of a verify-full profile with a CA path. The text never reaches a log or a reply. */
async function caPemOf(config: PostgresqlConfig): Promise<string | undefined> {
  if (config.tls.mode !== 'verify-full' || config.tls.caPath === undefined) return undefined;
  try {
    return await readFile(config.tls.caPath, 'utf8');
  } catch {
    throw new Error(`Cannot read the CA file ${config.tls.caPath}.`);
  }
}

/**
 * Run `read` read-only with `SET LOCAL statement_timeout` (PgBouncer refuses it at connect),
 * `search_path` `pg_catalog, pg_temp` so no user function runs, and READ COMMITTED.
 */
export async function readOnly<T>(
  client: pg.Client,
  limitMs: number,
  read: (client: pg.Client) => Promise<T>,
  options?: { rollback?: boolean; mark?: (sql: string) => string }
): Promise<T> {
  const own = options?.mark ?? ((sql: string) => sql);
  await client.query(own('BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY'));
  try {
    await client.query(own('SET LOCAL search_path = pg_catalog, pg_temp'));
    await client.query(own(`SET LOCAL statement_timeout = ${Math.trunc(limitMs)}`));
    const result = await read(client);
    await client.query(own(options?.rollback ? 'ROLLBACK' : 'COMMIT'));
    return result;
  } catch (error) {
    await client.query(own('ROLLBACK')).catch(() => {});
    throw error;
  }
}

/** The `pg` settings of one client: the dial host, the TLS identity of the saved host. */
export async function clientConfigOf(
  target: PostgresqlTarget,
  tunnel: TunnelInfo | null,
  database: string
): Promise<pg.ClientConfig> {
  const { config } = target;
  const password = target.password ?? '';
  return {
    host: postgresDialHost(config.host, tunnel !== null),
    port: tunnel ? tunnel.localPort : config.port,
    database,
    user: config.username,
    // A function: for an empty string `pg` would read `PGPASSWORD` and pgpass.
    password: () => password,
    ssl: postgresTlsOptions({
      mode: config.tls.mode,
      savedHost: postgresHostOf(config.host),
      caPem: await caPemOf(config)
    }),
    connectionTimeoutMillis: config.connectTimeoutMs,
    // libpq's `prefer`: SCRAM-PLUS when offered. `pg` cannot `require` it, so the URL import
    // refuses that.
    enableChannelBinding: true,
    application_name: APPLICATION_NAME,
    client_encoding: 'UTF8',
    types: identityTypes
  };
}

/** The profile facts of a generation's open row: its name, and what a message can echo. */
const factsOf = (target: PostgresqlTarget) => ({
  providerId: POSTGRESQL_PROVIDER_ID,
  connectionId: target.connectionId,
  label: target.name ?? 'PostgreSQL',
  configRevision: target.revision,
  secrets: networkConnectionSecrets(target)
});

/** An idle metadata client: its close timer, and the watch for a lost connection. */
interface IdleClient {
  client: pg.Client;
  timer: ReturnType<typeof setTimeout>;
  forget: () => void;
}

/** One database's metadata clients in a generation. */
interface DatabaseClients {
  idle: IdleClient[];
  /** Open clients, idle or in use, and places taken for a client that is opening. */
  open: number;
  /** FIFO waiters; each gets a released client, or `null` for a place to open one. */
  waiting: Array<(client: pg.Client | null) => void>;
}

/**
 * `end` closes and releases the tunnel; `destroy` closes the socket first, for an unknown state.
 */
export interface GenerationClient {
  readonly client: pg.Client;
  /** The generation it belongs to, as an identity for the caller's pools. */
  readonly generation: object;
  /** An edit, a disconnect, a delete or the shutdown closed its generation. */
  readonly closing: boolean;
  end(destroy?: boolean): void;
}

/** A generation closed: `cancelled` for a disconnect, a delete or the shutdown. */
export type GenerationCloseListener = (
  connectionId: string,
  generation: object | null,
  cancelled: boolean
) => void;

/** A JSON value's object keys in order, so two targets of one key give one text. */
const sortedKeys = (_key: string, value: unknown) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    : value;

/** The fields of a `client` edit and the secrets; a policy edit changes none. */
function clientKeyOf(target: PostgresqlTarget): string {
  const { config } = target;
  return JSON.stringify(
    [
      config.host,
      config.port,
      config.database,
      config.username,
      config.tls,
      config.ssh ?? null,
      config.connectTimeoutMs,
      config.queryTimeoutMs,
      target.password ?? null,
      target.sshPassword ?? null
    ],
    sortedKeys
  );
}

/** A profile between two client-key edits: its tunnel and its clients. */
interface Generation {
  /** The newest target that used it; a policy edit updates it. */
  target: PostgresqlTarget;
  /** What its tunnel and clients were made from (`clientKeyOf`). */
  clientKey: string;
  /** The profile's floor when the generation opened: a higher floor ends it. */
  floor: number;
  tunnel: Promise<TunnelInfo | null> | null;
  /** Aborts the tunnel's handshake when no client holds it any more. */
  tunnelAbort: AbortController;
  databases: Map<string, DatabaseClients>;
  /** The clients that hold the tunnel: opening, idle or in use. */
  live: number;
  /** A client of it is open: its root shows connected. */
  online: boolean;
  closing: boolean;
  /** A disconnect, a delete or the shutdown closed it: its waiters reject. */
  cancelled: boolean;
  /** Its open and reconnect log rows. */
  attempts: GenerationAttemptState;
}

export class PostgresqlContexts {
  private readonly tunnels: SSHTunnel;
  private readonly onStatus: (connectionId: string, open: boolean) => void;
  private readonly generations = new Map<string, Generation>();
  /** The lowest revision a caller may use, per profile. */
  private readonly floors = new Map<string, number>();
  /** Profiles being deleted: no client opens for them (`refuse`, `allow`). */
  private readonly refused = new Set<string>();
  private readonly idleMs: number;
  private readonly closeListeners: GenerationCloseListener[] = [];
  private readonly attempts: GenerationAttempts;
  /** Maps a refused typed password to `PasswordRequiredError`; null rethrows. */
  private passwordRefusal: ((error: unknown, target: PostgresqlTarget) => unknown) | null = null;

  /** `idleMs` is the idle time before a metadata client closes; a test passes a short one. */
  constructor(
    tunnels: SSHTunnel,
    onStatus: (connectionId: string, open: boolean) => void = () => {},
    idleMs = METADATA_IDLE_MS,
    attempts: Pick<ConnectionAttemptLog, 'begin'> | null = null
  ) {
    this.tunnels = tunnels;
    this.onStatus = onStatus;
    this.idleMs = idleMs;
    // A loss older than the idle time is no reason for a reconnect row.
    this.attempts = new GenerationAttempts(attempts, { lossMs: idleMs });
  }

  /** Whether a client of the profile's generation is open: its root shows connected. */
  isOpen(connectionId: string): boolean {
    return this.generations.get(connectionId)?.online === true;
  }

  /** The profiles with an open client. */
  openIds(): string[] {
    return [...this.generations].filter(([, generation]) => generation.online).map(([id]) => id);
  }

  /** Open and opened at the current floor. */
  isCurrentGeneration(connectionId: string, generation: object): boolean {
    const current = this.generations.get(connectionId);
    return (
      current === generation && !current.closing && current.floor === this.floorOf(connectionId)
    );
  }

  /** Hears each closing generation, and a close with none, so queues still end. */
  onGenerationClose(listener: GenerationCloseListener): void {
    this.closeListeners.push(listener);
  }

  /** Sets the refusal map of every open (`passwordRefusalOf`): the runtime calls it once. */
  onPasswordRefusal(map: (error: unknown, target: PostgresqlTarget) => unknown): void {
    this.passwordRefusal = map;
  }

  /** Refused below the floor, checked before and after the connect. */
  async openDataClient(
    target: PostgresqlTarget,
    database: string,
    signal: AbortSignal | undefined
  ): Promise<GenerationClient> {
    signal?.throwIfAborted();
    this.assertCurrent(target);
    const generation = this.generationOf(target);
    const client = await this.openClient(generation, database, signal);
    if (generation.closing) {
      destroySocket(client);
      this.endClient(generation, client);
      if (generation.cancelled) throw new Error(CONNECTION_CANCELLED);
      throw new StaleProfileRevisionError(target.connectionId);
    }
    // The floor can rise or a delete refuse while the connect runs.
    try {
      this.assertCurrent(target);
    } catch (error) {
      destroySocket(client);
      this.endClient(generation, client);
      throw error;
    }
    let ended = false;
    return {
      client,
      generation,
      get closing() {
        return generation.closing;
      },
      end: (destroy = false) => {
        if (ended) return;
        ended = true;
        if (destroy) destroySocket(client);
        this.endClient(generation, client);
      }
    };
  }

  /** A client-key edit at `revision`: a caller that read an older revision is refused. */
  raiseFloor(connectionId: string, revision: number): void {
    this.floors.set(connectionId, Math.max(revision, this.floors.get(connectionId) ?? 0));
  }

  /** A delete starts: no client opens for the profile. */
  refuse(connectionId: string): void {
    this.refused.add(connectionId);
  }

  /** A delete failed: the profile may open clients again. */
  allow(connectionId: string): void {
    this.refused.delete(connectionId);
  }

  private floorOf(connectionId: string): number {
    return this.floors.get(connectionId) ?? 0;
  }

  /** Refuses a target below the profile's floor or of a refused profile. */
  assertCurrent(target: PostgresqlTarget): void {
    if (
      this.refused.has(target.connectionId) ||
      target.revision < this.floorOf(target.connectionId)
    ) {
      throw new StaleProfileRevisionError(target.connectionId);
    }
  }

  /**
   * An abort ends that client only. `limitMs` lowers the statement limit. `onClient` runs once
   * the client is in hand, before the transaction begins: a caller's deadline that must not count
   * the slot wait or the connect starts there.
   */
  async withMetadataClient<T>(
    target: PostgresqlTarget,
    database: string,
    signal: AbortSignal | undefined,
    read: (client: pg.Client) => Promise<T>,
    options?: {
      limitMs?: number;
      rollback?: boolean;
      mark?: (sql: string) => string;
      onClient?: () => void;
    }
  ): Promise<T> {
    signal?.throwIfAborted();
    this.assertCurrent(target);
    const generation = this.generationOf(target);
    const clients = this.databaseOf(generation, database);
    let client = await this.slot(clients, signal);
    if (generation.closing) {
      // Closed while waiting: free the slot; after an edit retry on the current generation.
      if (client === null) this.freeSlot(generation, clients);
      else this.release(generation, clients, client, false);
      if (generation.cancelled) throw new Error(CONNECTION_CANCELLED);
      return this.withMetadataClient(target, database, signal, read, options);
    }
    if (client === null) {
      try {
        client = await this.openClient(generation, database, signal);
      } catch (error) {
        this.freeSlot(generation, clients);
        throw error;
      }
    }
    const onAbort = () => {
      destroySocket(client);
      client.end().catch(() => {});
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    let healthy = true;
    try {
      options?.onClient?.();
      // A completion after an edit raised the floor belongs to the old generation.
      const result = await readOnly(
        client,
        Math.min(
          generation.target.config.queryTimeoutMs,
          options?.limitMs ?? METADATA_STATEMENT_LIMIT_MS
        ),
        read,
        {
          rollback: options?.rollback === true,
          ...(options?.mark ? { mark: options.mark } : {})
        }
      );
      signal?.throwIfAborted();
      this.assertCurrent(target);
      return result;
    } catch (error) {
      healthy = false;
      throw signal?.aborted ? signal.reason : error;
    } finally {
      signal?.removeEventListener('abort', onAbort);
      this.release(generation, clients, client, healthy && !signal?.aborted);
    }
  }

  /** The current generation while the floor holds, else a new one. */
  private generationOf(target: PostgresqlTarget): Generation {
    const floor = this.floorOf(target.connectionId);
    const current = this.generations.get(target.connectionId);
    const clientKey = clientKeyOf(target);
    // Another client key never joins, even between commit and floor rise.
    if (current && !current.closing && current.floor === floor && current.clientKey === clientKey) {
      if (target.revision > current.target.revision) current.target = target;
      return current;
    }
    // An older target never replaces a newer generation.
    if (
      current &&
      !current.closing &&
      target.revision < current.target.revision &&
      current.clientKey !== clientKey
    ) {
      throw new StaleProfileRevisionError(target.connectionId);
    }
    // A client-key edit raised the floor: the older generation closes; its busy clients finish.
    if (current) this.closeGeneration(target.connectionId, current);
    const generation: Generation = {
      target,
      clientKey,
      floor,
      tunnel: null,
      tunnelAbort: new AbortController(),
      databases: new Map(),
      live: 0,
      online: false,
      closing: false,
      cancelled: false,
      attempts: newAttemptState()
    };
    this.generations.set(target.connectionId, generation);
    return generation;
  }

  private databaseOf(generation: Generation, database: string): DatabaseClients {
    let clients = generation.databases.get(database);
    if (!clients) {
      clients = { idle: [], open: 0, waiting: [] };
      generation.databases.set(database, clients);
    }
    return clients;
  }

  /** An idle client, a place to open one (`null`), or a wait. */
  private slot(
    clients: DatabaseClients,
    signal: AbortSignal | undefined
  ): Promise<pg.Client | null> {
    const idle = clients.idle.pop();
    if (idle) {
      clearTimeout(idle.timer);
      idle.forget();
      return Promise.resolve(idle.client);
    }
    if (clients.open < METADATA_CLIENTS_PER_DATABASE) {
      clients.open++;
      return Promise.resolve(null);
    }
    return new Promise((resolve, reject) => {
      const wake = (client: pg.Client | null) => {
        signal?.removeEventListener('abort', onAbort);
        resolve(client);
      };
      const onAbort = () => {
        clients.waiting = clients.waiting.filter((waiter) => waiter !== wake);
        reject(signal?.reason);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      clients.waiting.push(wake);
    });
  }

  /** A new client of the database, through the generation's tunnel. */
  private async openClient(
    generation: Generation,
    database: string,
    signal: AbortSignal | undefined
  ): Promise<pg.Client> {
    generation.live++;
    // The first open, or the first after a lost client, is one row: this caller's.
    const { target, attempts } = generation;
    const row = this.attempts.start(attempts, generation.online, () => factsOf(target), signal);
    // A caller that begins no row takes part in the row in flight: its outcome counts.
    const joined = row ? null : this.attempts.join(attempts);
    const steps = row?.step ?? NO_STEPS;
    try {
      // Only the caller that makes the tunnel times it: a shared tunnel is not its step.
      const ssh = generation.tunnel === null && sshConfigOf(target) !== null;
      generation.tunnel ??= this.openTunnel(generation);
      const opening = generation.tunnel;
      let tunnel: TunnelInfo | null;
      try {
        const wait = () => (signal ? withAbort(opening, signal) : opening);
        tunnel = await (ssh ? steps('tunnel', wait, { transport: 'ssh' }) : wait());
      } catch (error) {
        // A tunnel that failed is not kept: the next caller opens a new one.
        if (generation.tunnel === opening && !signal?.aborted) generation.tunnel = null;
        throw error;
      }
      const config = await clientConfigOf(generation.target, tunnel, database);
      const client = await steps('connect', () => connectClient(config, signal), {
        transport: target.config.tls.mode === 'disable' ? 'direct' : 'tls'
      });
      // A connection that ends with no `end` from here is lost: the next open is a reconnect.
      client.once('error', () => generation.closing || this.attempts.lose(attempts));
      if (!generation.online && !generation.closing) {
        generation.online = true;
        this.onStatus(generation.target.connectionId, true);
      }
      if (generation.closing) {
        this.attempts.cancel(attempts, row);
        this.attempts.leave(attempts, joined, 'cancelled');
      } else {
        this.attempts.succeed(attempts, row);
        this.attempts.leave(attempts, joined, 'opened');
      }
      return client;
    } catch (error) {
      this.dropLive(generation);
      this.attempts.fail(attempts, row, error);
      this.attempts.leave(attempts, joined, { error, signal });
      throw this.passwordRefusal ? this.passwordRefusal(error, generation.target) : error;
    }
  }

  private openTunnel(generation: Generation): Promise<TunnelInfo | null> {
    const ssh = sshConfigOf(generation.target);
    if (!ssh) return Promise.resolve(null);
    const opening = this.tunnels.createTunnel(
      ssh,
      postgresHostOf(generation.target.config.host),
      generation.target.config.port,
      generation.tunnelAbort.signal
    );
    opening.catch(() => {});
    return opening;
  }

  /** A slot whose client never opened goes back, and the next waiter gets it. */
  private freeSlot(_generation: Generation, clients: DatabaseClients): void {
    clients.open--;
    this.wakeNext(clients);
  }

  /** A place came free: the next waiter takes it to open a client. */
  private wakeNext(clients: DatabaseClients): void {
    const next = clients.waiting.shift();
    if (next) {
      clients.open++;
      next(null);
    }
  }

  /** A client goes back to the idle list, or ends when it failed or its generation closes. */
  private release(
    generation: Generation,
    clients: DatabaseClients,
    client: pg.Client,
    reuse: boolean
  ): void {
    if (reuse && !generation.closing) {
      // A waiter takes the client at once: it stays open and counted.
      const next = clients.waiting.shift();
      if (next) {
        next(client);
        return;
      }
      /** The client leaves the idle list and ends, unless a caller took it first. */
      const leave = (): boolean => {
        if (!clients.idle.includes(entry)) return false;
        clearTimeout(entry.timer);
        entry.forget();
        clients.idle = clients.idle.filter((idle) => idle !== entry);
        clients.open--;
        this.endClient(generation, client);
        return true;
      };
      const entry: IdleClient = {
        client,
        timer: setTimeout(leave, this.idleMs),
        // A client whose connection ended leaves the list now, so no read runs on it.
        forget: watchIdle(client, () => {
          if (leave()) this.wakeNext(clients);
        })
      };
      entry.timer.unref?.();
      clients.idle.push(entry);
      return;
    }
    clients.open--;
    this.endClient(generation, client);
    this.wakeNext(clients);
  }

  private endClient(generation: Generation, client: pg.Client): void {
    client.end().catch(() => {});
    this.dropLive(generation);
  }

  /** A client went: with no client left, the tunnel goes and the root shows disconnected. */
  private dropLive(generation: Generation): void {
    generation.live--;
    if (generation.live > 0) return;
    const tunnel = generation.tunnel;
    generation.tunnel = null;
    // A handshake still running stops; an open tunnel closes. A later client opens a new one.
    generation.tunnelAbort.abort(new Error('The PostgreSQL SSH tunnel is no longer used.'));
    generation.tunnelAbort = new AbortController();
    tunnel
      ?.then((info) => info?.close())
      .catch((error) => {
        logger.debug({ error: serializeError(error) }, 'A PostgreSQL SSH tunnel did not close');
      });
    this.goOffline(generation);
  }

  private goOffline(generation: Generation): void {
    if (!generation.online) return;
    generation.online = false;
    this.onStatus(generation.target.connectionId, false);
  }

  /** End idle clients now; busy ones end on return, the tunnel with the last. */
  private closeGeneration(connectionId: string, generation: Generation): void {
    if (generation.closing) return;
    generation.closing = true;
    if (this.generations.get(connectionId) === generation) this.generations.delete(connectionId);
    this.goOffline(generation);
    for (const clients of generation.databases.values()) {
      for (const { client, timer, forget } of clients.idle.splice(0)) {
        clearTimeout(timer);
        forget();
        clients.open--;
        this.endClient(generation, client);
      }
    }
    for (const listener of this.closeListeners) {
      listener(connectionId, generation, generation.cancelled);
    }
  }

  /** An edit closes generations older than `below`; idle clients end in the background. */
  async close(connectionId: string, below?: number): Promise<void> {
    const generation = this.generations.get(connectionId);
    if (!generation) {
      if (below === undefined) {
        for (const listener of this.closeListeners) listener(connectionId, null, true);
      }
      return;
    }
    if (below !== undefined && generation.target.revision >= below) return;
    generation.cancelled = below === undefined;
    this.closeGeneration(connectionId, generation);
  }

  /** The shutdown: every generation closes. */
  async closeAll(): Promise<void> {
    for (const [connectionId, generation] of [...this.generations]) {
      generation.cancelled = true;
      this.closeGeneration(connectionId, generation);
    }
  }
}
