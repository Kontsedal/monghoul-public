/**
 * A profile generation's ClickHouse requests (one HTTP request per statement): SSH tunnel, CA,
 * `readonly` probe and four FIFO permits, ending after 60 s idle or on a client-key edit.
 */
import { readFile } from 'node:fs/promises';
import type { SSHConfig } from '@shared/connectionTypes';
import type { ClickhouseConfig } from '@shared/providers/clickhouse/clickhouseConfig';
import { CH_PROFILE_REQUESTS } from '@shared/providers/clickhouse/clickhouseLimits';
import { CLICKHOUSE_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { AttemptSteps, ConnectionAttemptLog } from '../../../operations/connectionAttempts';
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
import { admissionWaitOf } from '../../run/admissionWait';
import type { SqlTarget } from '../../sql/profile/sqlTarget';
import { type ClickhouseEndpoint, readText, sendChecked } from './clickhouseHttp';

export type ClickhouseTarget = SqlTarget<ClickhouseConfig>;

/** The requests of one profile in flight at once. */
export const CLICKHOUSE_REQUESTS_PER_PROFILE = CH_PROFILE_REQUESTS;
/** A generation with no request in flight for this long ends. */
export const CLICKHOUSE_IDLE_MS = 60_000;

/** The shutdown's wait for a write's 2 s KILL and its permit's return. */
export const CLICKHOUSE_CLOSE_WAIT_MS = 2_500;

/** The user's own `readonly` level, as the server reports it. */
export type ClickhouseReadonly = 0 | 1 | 2;

/** One request's place in a generation. */
export interface ClickhouseLease {
  readonly endpoint: ClickhouseEndpoint;
  /** The user's own `readonly`: with 1, a request sends no setting. */
  readonly userReadonly: ClickhouseReadonly;
  /** `readonly = 2` for a read-only profile; none when the user already has `readonly = 1`. */
  readonly settings: Readonly<Record<string, string | number>>;
  /** Aborts when the caller's signal aborts or a disconnect, a delete or the shutdown ends it. */
  readonly signal: AbortSignal;
  /** Aborts on disconnect, delete or shutdown; a read then closes its request. */
  readonly lifecycle: AbortSignal;
  /** The generation it belongs to, as an identity for the caller. */
  readonly generation: object;
  /** Gives the permit back. A second call does nothing. */
  release(): void;
}

/** The saved host in the form the dial, the tunnel and the TLS check share (no IPv6 brackets). */
export function clickhouseHostOf(savedHost: string): string {
  if (savedHost.length === 0 || savedHost.trim() !== savedHost) {
    throw new Error('A ClickHouse host must not be empty or have outer whitespace.');
  }
  return savedHost.replace(/^\[(.*)\]$/, '$1');
}

/** The SSH settings of the tunnel, in the shape `SSHTunnelService` takes. */
export function clickhouseSshConfigOf(target: ClickhouseTarget): SSHConfig | null {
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

/** The CA text of a `verify-ca` profile. The text never reaches a log or a reply. */
export async function clickhouseCaPemOf(config: ClickhouseConfig): Promise<string | null> {
  if (config.tls.mode !== 'verify-ca' || config.tls.caPath === undefined) return null;
  try {
    return await readFile(config.tls.caPath, 'utf8');
  } catch {
    throw new Error(`Cannot read the CA file ${config.tls.caPath}.`);
  }
}

/** Where a request of the target goes: the saved host, or the tunnel's 127.0.0.1 port. */
export function clickhouseEndpointOf(
  target: ClickhouseTarget,
  tunnel: TunnelInfo | null,
  caPem: string | null
): ClickhouseEndpoint {
  const { config } = target;
  const host = clickhouseHostOf(config.host);
  return {
    protocol: config.tls.mode === 'disable' ? 'http' : 'https',
    dialHost: tunnel ? '127.0.0.1' : host,
    port: tunnel ? tunnel.localPort : config.port,
    identityHost: host,
    username: config.username,
    // An empty password stays empty.
    password: target.password ?? '',
    caPem,
    connectTimeoutMs: config.connectTimeoutMs
  };
}

/** Opens the target's tunnel, or none for a direct profile. */
export function openClickhouseTunnel(
  tunnels: SSHTunnel,
  target: ClickhouseTarget,
  signal: AbortSignal
): Promise<TunnelInfo | null> {
  const ssh = clickhouseSshConfigOf(target);
  if (!ssh) return Promise.resolve(null);
  return tunnels.createTunnel(
    ssh,
    clickhouseHostOf(target.config.host),
    target.config.port,
    signal
  );
}

/** Reads the user's own `readonly` with no setting in the URL. */
async function probeReadonly(
  endpoint: ClickhouseEndpoint,
  signal: AbortSignal | undefined
): Promise<ClickhouseReadonly> {
  const answer = await sendChecked(endpoint, {
    query: "SELECT getSetting('readonly') FORMAT TSVRaw",
    signal
  });
  const text = (await readText(answer.body)).trim();
  if (text === '0' || text === '1' || text === '2') return Number(text) as ClickhouseReadonly;
  throw new Error(`The server answered an unknown readonly level: ${text.slice(0, 40)}.`);
}

/** The settings a profile's requests send. */
export function profileSettings(
  config: ClickhouseConfig,
  userReadonly: ClickhouseReadonly
): Readonly<Record<string, string | number>> {
  if (userReadonly === 1 || config.accessMode !== 'read-only') return {};
  return { readonly: 2 };
}

/** What the tunnel, endpoint and probe depend on; a policy edit keeps the generation. */
function clientKeyOf(target: ClickhouseTarget): string {
  const { config } = target;
  return JSON.stringify([
    config.host,
    config.port,
    config.username,
    config.tls,
    config.ssh ?? null,
    config.connectTimeoutMs,
    target.password ?? null,
    target.sshPassword ?? null
  ]);
}

/** A profile between two client-key edits. */
interface Generation {
  /** The newest target that used it; a policy edit updates it. */
  target: ClickhouseTarget;
  /** What the generation's tunnel, endpoint and probe were made from (`clientKeyOf`). */
  clientKey: string;
  /** The profile's floor when the generation opened: a higher floor ends it. */
  floor: number;
  tunnel: Promise<TunnelInfo | null> | null;
  caPem: Promise<string | null> | null;
  readonly: Promise<ClickhouseReadonly> | null;
  /** Aborts the requests in flight, the tunnel's handshake and the probe. */
  stop: AbortController;
  /** The requests of the four permits in flight. */
  inFlight: number;
  /** The Cluster Monitor's requests in flight, which take no permit. */
  outside: number;
  /** Callers waiting for a permit, first in first out. */
  waiting: Array<{ wake: () => void; fail: (reason: unknown) => void }>;
  idleTimer: ReturnType<typeof setTimeout> | null;
  online: boolean;
  closing: boolean;
  cancelled: boolean;
  /** Called once when a closing generation has no request left (`closeAll` waits for it). */
  drained: Array<() => void>;
  /** Its open log row: the first request of a generation that is not online. */
  attempts: GenerationAttemptState;
}

/** The profile facts of a generation's open row: its name, and what a message can echo. */
const factsOf = (target: ClickhouseTarget) => ({
  providerId: CLICKHOUSE_PROVIDER_ID,
  connectionId: target.connectionId,
  label: target.name ?? 'ClickHouse',
  configRevision: target.revision,
  secrets: networkConnectionSecrets(target)
});

export class ClickhouseContexts {
  private readonly tunnels: SSHTunnel;
  private readonly onStatus: (connectionId: string, open: boolean) => void;
  private readonly generations = new Map<string, Generation>();
  /** Per profile, the lowest revision a caller may use; kept after a delete that may fail. */
  private readonly floors = new Map<string, number>();
  /** Profiles being deleted; kept, so a caller that read the target earlier is still refused. */
  private readonly refused = new Set<string>();
  /** `closeAll` ran: the shutdown refuses every new request, so no generation opens after it. */
  private closed = false;
  private readonly idleMs: number;
  private readonly attempts: GenerationAttempts;
  /** Maps a refused typed password to `PasswordRequiredError`; null rethrows. */
  private passwordRefusal: ((error: unknown, target: ClickhouseTarget) => unknown) | null = null;

  /** `idleMs` is the time before an unused generation ends; a test passes a short one. */
  constructor(
    tunnels: SSHTunnel,
    onStatus: (connectionId: string, open: boolean) => void = () => {},
    idleMs = CLICKHOUSE_IDLE_MS,
    attempts: Pick<ConnectionAttemptLog, 'begin'> | null = null
  ) {
    this.tunnels = tunnels;
    this.onStatus = onStatus;
    this.idleMs = idleMs;
    this.attempts = new GenerationAttempts(attempts);
  }

  /** Sets the refusal map of every open (`passwordRefusalOf`): the runtime calls it once. */
  onPasswordRefusal(map: (error: unknown, target: ClickhouseTarget) => unknown): void {
    this.passwordRefusal = map;
  }

  /** Whether the profile's generation answered a request: its root shows connected. */
  isOpen(connectionId: string): boolean {
    return this.generations.get(connectionId)?.online === true;
  }

  /** The profiles whose generation is open. */
  openIds(): string[] {
    return [...this.generations].filter(([, generation]) => generation.online).map(([id]) => id);
  }

  /** The requests of the profile in flight now; a test reads it. */
  inFlight(connectionId: string): number {
    return this.generations.get(connectionId)?.inFlight ?? 0;
  }

  /** A client-key edit at `revision`: a caller that read an older revision is refused. */
  raiseFloor(connectionId: string, revision: number): void {
    this.floors.set(connectionId, Math.max(revision, this.floors.get(connectionId) ?? 0));
  }

  /** A delete starts: no request starts for the profile. */
  refuse(connectionId: string): void {
    this.refused.add(connectionId);
  }

  /** A delete failed: the profile may send requests again. */
  allow(connectionId: string): void {
    this.refused.delete(connectionId);
  }

  private floorOf(connectionId: string): number {
    return this.floors.get(connectionId) ?? 0;
  }

  /** Refuses a target below the profile's floor or of a refused profile. */
  assertCurrent(target: ClickhouseTarget): void {
    if (
      this.refused.has(target.connectionId) ||
      target.revision < this.floorOf(target.connectionId)
    ) {
      throw new StaleProfileRevisionError(target.connectionId);
    }
  }

  /**
   * Waits while four are in flight; release on failure too. `outsideQueue` is the Cluster
   * Monitor's.
   */
  async lease(
    target: ClickhouseTarget,
    signal?: AbortSignal,
    options: { outsideQueue?: boolean } = {}
  ): Promise<ClickhouseLease> {
    signal?.throwIfAborted();
    this.assertCurrent(target);
    if (this.closed) throw new Error(CONNECTION_CANCELLED);
    const generation = this.generationOf(target);
    const outside = options.outsideQueue === true;
    await this.permit(generation, signal, outside);
    if (generation.closing) {
      this.giveBack(generation, outside);
      if (generation.cancelled) throw new Error(CONNECTION_CANCELLED);
      // An edit closed the generation while this caller waited: it starts again on the current one.
      return this.lease(target, signal, options);
    }
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.giveBack(generation, outside);
    };
    try {
      const both = signal
        ? AbortSignal.any([signal, generation.stop.signal])
        : generation.stop.signal;
      // The first request of a generation that is not online is one open row.
      const { endpoint, userReadonly } = await this.attempts.open(
        generation.attempts,
        generation.online,
        () => factsOf(generation.target),
        signal,
        (steps) => this.open(generation, both, steps),
        () => generation.closing || generation.cancelled
      );
      // The floor can rise and a delete can refuse the profile while the request opened.
      this.assertCurrent(target);
      if (generation.cancelled) throw new Error(CONNECTION_CANCELLED);
      if (!generation.online && !generation.closing) {
        generation.online = true;
        this.onStatus(target.connectionId, true);
      }
      return {
        endpoint,
        userReadonly,
        settings: profileSettings(generation.target.config, userReadonly),
        signal: both,
        lifecycle: generation.stop.signal,
        generation,
        release
      };
    } catch (error) {
      release();
      if (signal?.aborted) throw signal.reason;
      throw this.passwordRefusal ? this.passwordRefusal(error, generation.target) : error;
    }
  }

  /** Tunnel, CA text and probe, each made once; only their maker brackets them as its step. */
  private async open(
    generation: Generation,
    both: AbortSignal,
    steps: AttemptSteps
  ): Promise<{ endpoint: ClickhouseEndpoint; userReadonly: ClickhouseReadonly }> {
    const sshStep = generation.tunnel === null && generation.target.config.ssh != null;
    generation.tunnel ??= this.openTunnel(generation);
    const opening = generation.tunnel;
    const wait = () => withAbort(opening, both);
    const tunnel = await (sshStep ? steps('tunnel', wait, { transport: 'ssh' }) : wait());
    generation.caPem ??= clickhouseCaPemOf(generation.target.config);
    const caPem = await generation.caPem.catch((error) => {
      generation.caPem = null;
      throw error;
    });
    const endpoint = clickhouseEndpointOf(generation.target, tunnel, caPem);
    const probeStep = generation.readonly === null;
    generation.readonly ??= this.probe(generation, endpoint);
    const probing = generation.readonly;
    const read = () => withAbort(probing, both);
    const transport = generation.target.config.tls.mode === 'disable' ? 'direct' : 'tls';
    const userReadonly = await (probeStep ? steps('connect', read, { transport }) : read());
    return { endpoint, userReadonly };
  }

  /** The current generation while the floor holds, else a new one. */
  private generationOf(target: ClickhouseTarget): Generation {
    const floor = this.floorOf(target.connectionId);
    const current = this.generations.get(target.connectionId);
    // Another client key never joins, even between commit and floor rise.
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
    // A client-key edit raised the floor: the older generation closes; its requests finish.
    if (current) this.closeGeneration(target.connectionId, current);
    const generation: Generation = {
      target,
      clientKey: clientKeyOf(target),
      floor,
      tunnel: null,
      caPem: null,
      readonly: null,
      stop: new AbortController(),
      inFlight: 0,
      outside: 0,
      waiting: [],
      idleTimer: null,
      online: false,
      closing: false,
      cancelled: false,
      drained: [],
      attempts: newAttemptState()
    };
    this.generations.set(target.connectionId, generation);
    return generation;
  }

  /** A free permit now, else a FIFO wait; outside the queue counts apart from the four. */
  private permit(
    generation: Generation,
    signal: AbortSignal | undefined,
    outside = false
  ): Promise<void> {
    if (generation.idleTimer !== null) {
      clearTimeout(generation.idleTimer);
      generation.idleTimer = null;
    }
    if (outside) {
      generation.outside++;
      return Promise.resolve();
    }
    if (generation.inFlight < CLICKHOUSE_REQUESTS_PER_PROFILE && generation.waiting.length === 0) {
      generation.inFlight++;
      return Promise.resolve();
    }
    // The run's tab and row say it waits for a slot until it leaves the queue.
    const wait = admissionWaitOf(signal);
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

  /** The next waiter takes the permit, or the idle timer starts. */
  private giveBack(generation: Generation, outside = false): void {
    if (outside) generation.outside--;
    else {
      const next = generation.closing ? undefined : generation.waiting.shift();
      if (next) {
        next.wake();
        return;
      }
      generation.inFlight--;
    }
    if (generation.inFlight > 0 || generation.outside > 0) return;
    if (generation.closing) {
      this.endTunnel(generation);
      for (const done of generation.drained.splice(0)) done();
      return;
    }
    const timer = setTimeout(() => {
      generation.idleTimer = null;
      if (generation.inFlight === 0 && generation.outside === 0) {
        this.closeGeneration(generation.target.connectionId, generation);
      }
    }, this.idleMs);
    timer.unref?.();
    generation.idleTimer = timer;
  }

  /** A failed tunnel is not kept; the next caller opens a new one. */
  private openTunnel(generation: Generation): Promise<TunnelInfo | null> {
    const opening = openClickhouseTunnel(this.tunnels, generation.target, generation.stop.signal);
    opening.catch(() => {
      if (generation.tunnel === opening) generation.tunnel = null;
    });
    return opening;
  }

  /** The generation's probe; a probe that fails is not kept, so the next request asks again. */
  private probe(generation: Generation, endpoint: ClickhouseEndpoint): Promise<ClickhouseReadonly> {
    const probing = probeReadonly(endpoint, generation.stop.signal);
    probing.catch(() => {
      if (generation.readonly === probing) generation.readonly = null;
    });
    return probing;
  }

  /** The tunnel goes; a later generation opens a new one. */
  private endTunnel(generation: Generation): void {
    const tunnel = generation.tunnel;
    generation.tunnel = null;
    tunnel
      ?.then((info) => info?.close())
      .catch((error) => {
        logger.debug({ error: serializeError(error) }, 'A ClickHouse SSH tunnel did not close');
      });
  }

  /** A cancelled generation aborts its requests; an edited one lets them finish. */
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
      generation.cancelled ? CONNECTION_CANCELLED : 'The ClickHouse connection changed.'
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
    if (generation.inFlight === 0 && generation.outside === 0) {
      generation.stop.abort(reason);
      this.endTunnel(generation);
    }
  }

  /** An edit closes only generations older than `below`; a delete or disconnect aborts any. */
  async close(connectionId: string, below?: number): Promise<void> {
    const generation = this.generations.get(connectionId);
    if (!generation) return;
    if (below !== undefined && generation.target.revision >= below) return;
    generation.cancelled = below === undefined;
    this.closeGeneration(connectionId, generation);
  }

  /** Abort every request and wait for permits, or `waitMs`; a sent write waits for its KILL. */
  async closeAll(waitMs = CLICKHOUSE_CLOSE_WAIT_MS): Promise<void> {
    this.closed = true;
    const busy: Promise<void>[] = [];
    for (const [connectionId, generation] of [...this.generations]) {
      generation.cancelled = true;
      this.closeGeneration(connectionId, generation);
      if (generation.inFlight > 0 || generation.outside > 0) {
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
