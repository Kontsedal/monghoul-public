/**
 * The Redis Cluster Monitor: the sample, the Live list, the slow log and Kill, all on the
 * generation's own `monghoul-monitor` connection (`RedisConnections.read`), so tunnel, TLS and
 * close rules apply and a slow Scan never delays a tick. It sends `INFO`, `CONFIG GET maxclients`
 * (once per revision, before Redis 7.0 only), `CLIENT ID`, `CLIENT LIST`, `SLOWLOG GET` and, on two
 * clicks, `CLIENT KILL`; never `SLOWLOG RESET`, `CONFIG SET` or `MONITOR`. A NOPERM command makes
 * its section unavailable with the grant to ask for.
 */

import type { MonitorUnavailable } from '@shared/providers/monitor/monitorWire';
import type {
  RedisOperations,
  RedisSlowLog,
  RedisSnapshot
} from '@shared/providers/monitor/monitorWireRedis';
import type { RedisConnections } from '../client/redisConnections';
import type { RedisTarget } from '../client/redisEndpoint';
import { serverErrorOf } from '../client/redisErrors';
import { type RedisArgument, type RedisReply, replyText } from '../client/redisReplies';
import {
  clientOf,
  isBlocked,
  isMonghoulClient,
  liveClients,
  parseInfo,
  parseSlowLog
} from './redisMonitorInfo';

/** The most entries of `SLOWLOG GET` the mode reads. */
const SLOWLOG_ENTRIES = 128;

export interface RedisMonitorDeps {
  connections: Pick<RedisConnections, 'read'>;
  now?: () => number;
}

/** What a Kill did, before the feature turns it into an answer or a refusal. */
export type RedisKillOutcome =
  | { kind: 'requested' }
  | { kind: 'ended' }
  | { kind: 'own' }
  | { kind: 'denied' }
  | { kind: 'protected'; database: number | null }
  /** The server answered the read or the kill with another error: the client may still be on. */
  | { kind: 'failed'; message: string };

/** The grant a NOPERM asks for, by command. */
const GRANT: Record<string, string> = {
  info: 'Grant the user +info to see the server, memory, clients and replication.',
  clients: 'Grant the user +client|list to see the connected clients.',
  slowlog: 'Grant the user +slowlog to read the slow log.'
};

/** The `unavailable` entry of a refused command, or of one that failed another way. */
function unavailableOf(
  section: string,
  reply: Extract<RedisReply, { kind: 'error' }>
): MonitorUnavailable {
  const error = serverErrorOf(reply, []);
  return error.prefix === 'NOPERM'
    ? { section, reason: 'privilege', hint: GRANT[section] ?? 'The user may not run this command.' }
    : { section, reason: 'failed', hint: error.message };
}

const isError = (reply: RedisReply | undefined): reply is Extract<RedisReply, { kind: 'error' }> =>
  reply?.kind === 'error';

/**
 * A refused `CLIENT LIST` or `CLIENT KILL`: NOPERM is the user's grant, and any other error is a
 * failure with the server's words. Only a missing row or a 0 from the kill means the client ended,
 * so a proxy's ERR never reads as "had already ended".
 */
function refusedKill(reply: Extract<RedisReply, { kind: 'error' }>): RedisKillOutcome {
  const error = serverErrorOf(reply, []);
  return error.prefix === 'NOPERM'
    ? { kind: 'denied' }
    : { kind: 'failed', message: error.message };
}

export class RedisMonitor {
  readonly #connections: Pick<RedisConnections, 'read'>;
  readonly #now: () => number;
  /**
   * `maxclients` before Redis 7.0, by profile: read once per revision. `null`
   * when CONFIG was refused; the Clients chip then has no ratio.
   */
  readonly #maxClients = new Map<string, { revision: number; value: number | null }>();

  constructor(deps: RedisMonitorDeps) {
    this.#connections = deps.connections;
    this.#now = deps.now ?? Date.now;
  }

  #read(
    target: RedisTarget,
    commands: readonly (readonly RedisArgument[])[],
    signal: AbortSignal
  ): Promise<RedisReply[]> {
    // No SELECT: INFO, CLIENT and SLOWLOG are the server's, and a user may be refused SELECT.
    return this.#connections.read(target, { database: null, commands, on: 'monitor' }, signal);
  }

  /** One sample: one `INFO`, and `CONFIG GET maxclients` once when INFO has no `maxclients`. */
  async snapshot(target: RedisTarget, signal: AbortSignal): Promise<RedisSnapshot> {
    const started = this.#now();
    const [reply] = await this.#read(target, [['INFO']], signal);
    const endpoint = `${target.config.host}:${target.config.port}`;
    const base = {
      provider: 'redis' as const,
      collectedAt: new Date(this.#now()).toISOString()
    };
    if (!reply || isError(reply)) {
      return {
        ...base,
        durationMs: this.#now() - started,
        unavailable: reply ? [unavailableOf('info', reply)] : [],
        server: null,
        info: {},
        text: {},
        maxClients: null,
        keyspace: [],
        replication: null
      };
    }
    const parsed = parseInfo(replyText(reply));
    const durationMs = this.#now() - started;
    const maxClients = parsed.info['maxclients'] ?? (await this.#maxClientsOf(target, signal));
    return {
      ...base,
      durationMs,
      unavailable: [],
      server: { endpoint, ...parsed.server },
      info: parsed.info,
      text: parsed.text,
      maxClients,
      keyspace: parsed.keyspace,
      replication: parsed.replication
    };
  }

  async #maxClientsOf(target: RedisTarget, signal: AbortSignal): Promise<number | null> {
    const kept = this.#maxClients.get(target.connectionId);
    if (kept && kept.revision === target.revision) return kept.value;
    const [reply] = await this.#read(target, [['CONFIG', 'GET', 'maxclients']], signal);
    let value: number | null = null;
    if (reply && (reply.kind === 'array' || reply.kind === 'map')) {
      const text =
        reply.kind === 'array'
          ? reply.items[1] && replyText(reply.items[1])
          : reply.entries[0] && replyText(reply.entries[0][1]);
      const n = Number(text);
      value = Number.isFinite(n) && n > 0 ? n : null;
    }
    this.#maxClients.set(target.connectionId, { revision: target.revision, value });
    return value;
  }

  /**
   * The Live list: `CLIENT ID` and `CLIENT LIST` in one write, Monghoul's clients left out. The
   * duration filter keeps the clients blocked for at least `minSecs`: a client's duration is its
   * wait in a blocking command, 0 for the others (the renderer's `Waiting` column).
   */
  async operations(
    target: RedisTarget,
    minSecs: number,
    signal: AbortSignal
  ): Promise<RedisOperations> {
    const started = this.#now();
    const [own, list] = await this.#read(
      target,
      [
        ['CLIENT', 'ID'],
        ['CLIENT', 'LIST']
      ],
      signal
    );
    const base = {
      provider: 'redis' as const,
      collectedAt: new Date(this.#now()).toISOString(),
      durationMs: this.#now() - started
    };
    if (!list || isError(list)) {
      return {
        ...base,
        clients: [],
        truncated: false,
        unavailable: list ? unavailableOf('clients', list) : null
      };
    }
    const ownId = own && !isError(own) ? replyText(own) : null;
    const live = liveClients(replyText(list), ownId);
    const clients =
      minSecs > 0
        ? live.clients.filter((c) => (isBlocked(c) ? (c.idleSeconds ?? 0) : 0) >= minSecs)
        : live.clients;
    return { ...base, clients, truncated: live.truncated, unavailable: null };
  }

  /** The slow log mode: `SLOWLOG GET 128`, the newest first as the server keeps them. */
  async slowLog(target: RedisTarget, signal: AbortSignal): Promise<RedisSlowLog> {
    const started = this.#now();
    const [reply] = await this.#read(target, [['SLOWLOG', 'GET', String(SLOWLOG_ENTRIES)]], signal);
    const base = {
      provider: 'redis' as const,
      collectedAt: new Date(this.#now()).toISOString(),
      durationMs: this.#now() - started
    };
    if (!reply || isError(reply)) {
      return {
        ...base,
        entries: [],
        truncated: false,
        unavailable: reply ? unavailableOf('slowlog', reply) : null
      };
    }
    const entries = parseSlowLog(reply);
    return { ...base, entries, truncated: entries.length >= SLOWLOG_ENTRIES, unavailable: null };
  }

  /**
   * Kill one client of the Live list, named by its id AND its address: a reused
   * id with another address has ended, and is not killed. The monitor's own connection and every
   * `monghoul-*` client are refused. A write-protected profile needs the user's confirm, judged on
   * the client's database. The read-only check is the feature's, before any command.
   */
  async kill(
    target: RedisTarget,
    input: { clientId: string; addr: string },
    writeProtection: boolean,
    bypass: boolean,
    signal: AbortSignal
  ): Promise<RedisKillOutcome> {
    const [own, row] = await this.#read(
      target,
      [
        ['CLIENT', 'ID'],
        ['CLIENT', 'LIST', 'ID', input.clientId]
      ],
      signal
    );
    if (isError(row)) return refusedKill(row);
    if (own && !isError(own) && replyText(own) === input.clientId) return { kind: 'own' };
    const client = row ? clientOf(replyText(row).split(/\r?\n/)[0] ?? '') : null;
    if (!client || client.id !== input.clientId || client.addr !== input.addr) {
      return { kind: 'ended' };
    }
    if (isMonghoulClient(client)) return { kind: 'own' };
    if (writeProtection && !bypass) return { kind: 'protected', database: client.db };
    const [killed] = await this.#read(
      target,
      [['CLIENT', 'KILL', 'ID', input.clientId, 'ADDR', input.addr]],
      signal
    );
    if (isError(killed)) return refusedKill(killed);
    return killed?.kind === 'integer' && killed.text !== '0'
      ? { kind: 'requested' }
      : { kind: 'ended' };
  }
}
