/**
 * One generation of a Redis profile, and the parts of it that `RedisConnections` does not keep in
 * its maps: the client key, the generation record, the endpoint through the tunnel and the TLS
 * files, the end of the tunnel, and the stop of a lease's connection.
 *
 * A generation is one profile between two client-key edits. It holds the SSH tunnel, the TLS file
 * texts, the browse and monitor connections and the permits. `RedisConnections`
 * (`redisConnections.ts`) makes, finds and closes the generations; nothing here reads or writes
 * its maps.
 *
 * - A Stop or the lease's deadline sends `CLIENT KILL ID <id> ADDR <addr>` from the generation's
 *   browse connection (`redisBrowse.ts`), then closes the lease's connection, which also ends a
 *   command the server holds, such as `BLPOP`. The address keeps the kill to this connection on a
 *   server behind a load balancer, where client IDs of two nodes overlap.
 *   `stopped()` says whether the server confirmed the kill. A disconnect, a delete or the
 *   shutdown closes the connection at once and sends nothing.
 */
import { redisTlsKey } from '@shared/providers/redis/redisConfig';
import { type AttemptSteps, NO_STEPS, ownStep } from '../../../operations/connectionAttempts';
import {
  type GenerationAttemptState,
  newAttemptState
} from '../../../operations/generationAttempts';
import { withAbort } from '../../../platform/abort';
import { logger, serializeError } from '../../../platform/logger';
import type { SSHTunnel, TunnelInfo } from '../../../platform/sshTunnelService';
import { RedisBrowse, type RedisClientOf } from './redisBrowse';
import type { RedisConnection, RedisEndpoint } from './redisConnection';
import {
  openRedisTunnel,
  type RedisTarget,
  type RedisTlsFiles,
  redisEndpointOf,
  redisTlsFilesOf
} from './redisEndpoint';

/**
 * What stopped a lease: `stop` is the caller's signal (a user's Stop, or the run's deadline
 * that the coordinator holds), `deadline` the lease's own `deadlineAt`, and `closed` a
 * disconnect, a delete or the shutdown.
 */
export type RedisStopCause = 'stop' | 'deadline' | 'closed';

/** How a lease stopped: the server confirmed the kill, or only the socket closed. */
export interface RedisStopped {
  cause: RedisStopCause;
  confirmation: 'server-confirmed' | 'client-disconnected';
}

/**
 * What a generation's tunnel and connections are made from: the endpoint, the user, the secrets,
 * TLS and SSH. A policy edit changes none of them, so it keeps the generation.
 */
export function clientKeyOf(target: RedisTarget): string {
  const { config } = target;
  return JSON.stringify([
    config.host,
    config.port,
    config.username,
    redisTlsKey(config.tls),
    config.ssh ?? null,
    config.connectTimeoutMs,
    target.password ?? null,
    target.sshPassword ?? null
  ]);
}

/** A profile between two client-key edits. */
export interface Generation {
  /** The newest target that used it; a policy edit updates it. */
  target: RedisTarget;
  /** What the generation's tunnel and connections were made from (`clientKeyOf`). */
  clientKey: string;
  /** The profile's floor when the generation opened: a higher floor ends it. */
  floor: number;
  tunnel: Promise<TunnelInfo | null> | null;
  tlsFiles: Promise<RedisTlsFiles | null> | null;
  /** The lease's identity of the generation: it holds no secret. */
  identity: object;
  /** The endpoint of the last lease, for a kill's own connection. */
  endpoint: RedisEndpoint | null;
  /** The browse connection, for the catalog reads and a Stop's kill. */
  browse: RedisBrowse;
  /** The Cluster Monitor's connection: a slow Scan on `browse` never delays a tick. */
  monitor: RedisBrowse;
  /** The catalog reads in flight: the idle end waits for them as for the leases. */
  browseReads: number;
  /** Aborts the leases' connections and the tunnel's handshake. */
  stop: AbortController;
  /** The leases of the four permits in use. */
  inFlight: number;
  /** Callers waiting for a permit, first in first out. */
  waiting: Array<{ wake: () => void; fail: (reason: unknown) => void }>;
  idleTimer: ReturnType<typeof setTimeout> | null;
  online: boolean;
  closing: boolean;
  cancelled: boolean;
  /** Called once when a closing generation has no lease left (`closeAll` waits for it). */
  drained: Array<() => void>;
  /** Its open log row: the first lease or read of a generation that is not online. */
  attempts: GenerationAttemptState;
}

/**
 * A new generation of the target at the profile's floor: no tunnel, no lease and not online. Its
 * browse and monitor connections open with their first use.
 */
export function newGeneration(target: RedisTarget, floor: number): Generation {
  const stop = new AbortController();
  const own = (clientName?: string) =>
    new RedisBrowse({
      endpoint: () => generation.endpoint,
      connectTimeoutMs: () => generation.target.config.connectTimeoutMs,
      signal: stop.signal,
      ...(clientName ? { clientName, closeOnAbort: true } : {}) // the monitor's
    });
  const generation: Generation = {
    target,
    clientKey: clientKeyOf(target),
    floor,
    tunnel: null,
    tlsFiles: null,
    identity: Object.freeze({}),
    endpoint: null,
    browse: own(),
    monitor: own('monghoul-monitor'),
    browseReads: 0,
    stop,
    inFlight: 0,
    waiting: [],
    idleTimer: null,
    online: false,
    closing: false,
    cancelled: false,
    drained: [],
    attempts: newAttemptState()
  };
  return generation;
}

/**
 * The endpoint through the generation's tunnel and TLS files, each made once and shared. Only
 * the caller that makes the tunnel brackets it as its row's step.
 */
export async function endpointOf(
  tunnels: SSHTunnel,
  generation: Generation,
  both: AbortSignal,
  steps: AttemptSteps = NO_STEPS
): Promise<RedisEndpoint> {
  const mine = generation.tunnel === null && generation.target.config.ssh != null;
  generation.tunnel ??= openTunnel(tunnels, generation);
  const opening = generation.tunnel;
  const wait = () => withAbort(opening, both);
  const tunnel = await ownStep(steps, 'tunnel', mine, wait, { transport: 'ssh' });
  generation.tlsFiles ??= readTlsFiles(generation);
  const tlsFiles = await withAbort(generation.tlsFiles, both);
  generation.endpoint = redisEndpointOf(generation.target, tunnel, tlsFiles);
  return generation.endpoint;
}

/**
 * The generation's tunnel. A tunnel that fails is not kept, also when the caller that opened it
 * stopped first: the next caller opens a new one.
 */
function openTunnel(tunnels: SSHTunnel, generation: Generation): Promise<TunnelInfo | null> {
  const opening = openRedisTunnel(tunnels, generation.target, generation.stop.signal);
  opening.catch(() => {
    if (generation.tunnel === opening) generation.tunnel = null;
  });
  return opening;
}

/** The generation's TLS files; a read that fails is not kept, so the next lease reads again. */
function readTlsFiles(generation: Generation): Promise<RedisTlsFiles | null> {
  const reading = redisTlsFilesOf(generation.target.config.tls);
  reading.catch(() => {
    if (generation.tlsFiles === reading) generation.tlsFiles = null;
  });
  return reading;
}

/**
 * Stops a lease's connection. A disconnect, a delete or the shutdown closes it
 * at once and sends nothing. A Stop or a deadline first sends `CLIENT KILL ID` from the
 * browse connection, then closes the socket; a blocking run first gets `CLIENT UNBLOCK`.
 * An unblock or a kill that answers `1` is `server-confirmed`. NOPERM, an error, no
 * answer in time, no browse connection or no client ID is `client-disconnected`. A closed
 * socket alone also ends a held command such as `BLPOP`. `killTimeoutMs` is the time a Stop
 * waits for its kill.
 */
export async function stopConnection(
  generation: Generation,
  connection: RedisConnection,
  client: RedisClientOf | undefined,
  cause: RedisStopCause,
  blocking: boolean,
  killTimeoutMs: number
): Promise<RedisStopped> {
  // A socket the server already closed has no client left to stop.
  const live = cause !== 'closed' && client !== undefined && connection.open;
  // The unblock takes half the stop's time, so a Stop waits at most one and a half kill times.
  const unblocked =
    live && blocking && (await generation.browse.unblock(client, killTimeoutMs / 2));
  const killed = live && (await generation.browse.kill(client, killTimeoutMs));
  connection.close();
  return {
    cause,
    confirmation: unblocked || killed ? 'server-confirmed' : 'client-disconnected'
  };
}

/** The tunnel goes; a later generation opens a new one. */
export function endTunnel(generation: Generation): void {
  const tunnel = generation.tunnel;
  generation.tunnel = null;
  tunnel
    ?.then((info) => info?.close())
    .catch((error) => {
      logger.debug({ error: serializeError(error) }, 'A Redis SSH tunnel did not close');
    });
}
