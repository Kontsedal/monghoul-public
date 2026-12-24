/**
 * A Redis generation's browse connection (`monghoul-browse`) for catalog reads and Stop's kill. A
 * read sends `SELECT n` and its commands in one write, under a deadline; a stuck connection closes
 * and the next read reopens. A kill never waits behind a read.
 */

import { logger, serializeError } from '../../../platform/logger';
import { CONNECTION_CANCELLED } from '../../mongodb/client/connectionPool';
import { QueryTimeoutError } from '../../run/abortReasons';
import { RedisConnection, type RedisEndpoint, type RedisHello } from './redisConnection';
import { RedisConnectionError } from './redisErrors';
import { keptReplies } from './redisKeptReplies';
import { type RedisArgument, type RedisReply, type RespKeep, replyText } from './redisReplies';

/** One read on the browse connection. */
export interface RedisBrowseRead {
  /** `null` sends no `SELECT`, for server commands and users refused SELECT. */
  database: number | null;
  commands: readonly (readonly RedisArgument[])[];
  /** The read's own time limit, in milliseconds. */
  deadlineMs: number;
  signal?: AbortSignal;
  /**
   * Cut long values; a reply past bounds ends the connection. Without it, such a reply fails the
   * read.
   */
  keep?: RespKeep;
}

/** The server's ID and address of a connection, which a kill names together. */
export interface RedisClientOf {
  id: string;
  addr: string;
}

/** Id and address from `CLIENT INFO` (6.2+); undefined when refused, and the lease has no kill. */
export async function redisClientOf(
  connection: RedisConnection
): Promise<RedisClientOf | undefined> {
  const reply = await connection.send(['CLIENT', 'INFO']);
  if (reply.kind === 'error') return undefined;
  const text = replyText(reply);
  const id = /(?:^| )id=(\d+)/.exec(text)?.[1];
  const addr = /(?:^| )addr=(\S+)/.exec(text)?.[1];
  return id !== undefined && addr !== undefined ? { id, addr } : undefined;
}

/** What the browse connection opens with: the generation's endpoint, time limit and signal. */
export interface RedisBrowseOptions {
  /** The endpoint of the generation's last open; null before the first. */
  endpoint: () => RedisEndpoint | null;
  connectTimeoutMs: () => number;
  /** The generation's stop: it ends an open in progress. */
  signal: AbortSignal;
  /** The name the connection gives itself: `monghoul-browse`, or `monghoul-monitor`. */
  clientName?: string;
  /** Close on a stopped read, so a silent socket does not take the monitor's next tick. */
  closeOnAbort?: boolean;
}

/** Whether the server takes `CLIENT NO-TOUCH`: Redis 7.2 and newer, and Valkey. */
function takesNoTouch(hello: RedisHello): boolean {
  const [major = 0, minor = 0] = (hello['version'] ?? '').split('.').map(Number);
  return major > 7 || (major === 7 && minor >= 2);
}

export class RedisBrowse {
  readonly #options: RedisBrowseOptions;
  /** The open in progress, or the open connection. */
  #opening: Promise<RedisConnection> | null = null;
  #connection: RedisConnection | null = null;
  /** The reads in flight on the connection. */
  #reads = 0;
  #ended = false;

  constructor(options: RedisBrowseOptions) {
    this.#options = options;
  }

  /** Whether a read is in flight: a kill then takes its own connection. */
  get busy(): boolean {
    return this.#reads > 0;
  }

  /** Open once in the background, so a Stop's kill finds it open. */
  start(): void {
    this.#open().catch((error) => {
      logger.debug({ error: serializeError(error) }, 'A Redis browse connection did not open');
    });
  }

  /** The connection: the open one, or a new open. It rejects with the open's failure. */
  #open(): Promise<RedisConnection> {
    if (this.#ended) return Promise.reject(new Error(CONNECTION_CANCELLED));
    if (this.#connection?.open === false) {
      this.#opening = null;
      this.#connection = null;
    }
    if (this.#opening) return this.#opening;
    const endpoint = this.#options.endpoint();
    if (!endpoint) return Promise.reject(new Error('The Redis connection is not open.'));
    const opening = (async () => {
      const connection = await RedisConnection.open(endpoint, {
        connectTimeoutMs: this.#options.connectTimeoutMs(),
        clientName: this.#options.clientName ?? 'monghoul-browse',
        signal: this.#options.signal
      });
      // Browsing must not change idle times; an error reply is fine.
      if (takesNoTouch(connection.hello)) await connection.send(['CLIENT', 'NO-TOUCH', 'ON']);
      if (this.#ended) {
        connection.close();
        throw new Error(CONNECTION_CANCELLED);
      }
      this.#connection = connection;
      return connection;
    })();
    opening.catch(() => {
      // Only one browse connection opens at a time, so this one is the generation's.
      if (this.#opening === opening) this.#opening = null;
    });
    this.#opening = opening;
    return opening;
  }

  /**
   * Replies after the `SELECT`; past `deadlineMs` `QueryTimeoutError` and a close. Retried once.
   */
  async read(request: RedisBrowseRead): Promise<RedisReply[]> {
    try {
      return await this.#readOnce(request);
    } catch (error) {
      if (!(error instanceof RedisConnectionError) || !error.bystander) throw error;
      return this.#readOnce(request);
    }
  }

  async #readOnce(request: RedisBrowseRead): Promise<RedisReply[]> {
    const { database, commands, deadlineMs, signal, keep } = request;
    signal?.throwIfAborted();
    this.#reads++;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    // The replies on the way: a stopped caller's still come, and a kill must not wait behind them.
    let pending: Promise<unknown> | null = null;
    try {
      const stops = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          // A connection that does not answer in time is stuck: the next read opens another.
          this.#connection?.close();
          reject(new QueryTimeoutError(deadlineMs));
        }, deadlineMs);
        timer.unref?.();
        onAbort = () => {
          if (this.#options.closeOnAbort) this.#connection?.close();
          reject(signal?.reason);
        };
        signal?.addEventListener('abort', onAbort, { once: true });
      });
      stops.catch(() => undefined);
      const connection = await Promise.race([this.#open(), stops]);
      const all = database === null ? commands : [['SELECT', String(database)], ...commands];
      const replies = keep ? keptReplies(connection, all, keep) : connection.pipeline(all);
      // A stopped caller's replies still come; nothing waits for them.
      pending = replies.catch(() => undefined);
      const got = await Promise.race([replies, stops]);
      if (database === null) return got;
      const [selected, ...rest] = got;
      if (selected?.kind === 'error') throw connection.serverError(selected);
      return rest;
    } finally {
      clearTimeout(timer);
      if (onAbort) signal?.removeEventListener('abort', onAbort);
      if (pending) {
        void pending.then(() => {
          this.#reads--;
        });
      } else {
        this.#reads--;
      }
    }
  }

  /** `CLIENT KILL ID <id> ADDR <addr>`: whether the server killed the client. */
  kill(client: RedisClientOf, timeoutMs: number): Promise<boolean> {
    return this.#answersOne(['CLIENT', 'KILL', 'ID', client.id, 'ADDR', client.addr], timeoutMs);
  }

  /** `CLIENT UNBLOCK <id> ERROR`, before the kill, for a blocking run on a standalone server. */
  unblock(client: RedisClientOf, timeoutMs: number): Promise<boolean> {
    return this.#answersOne(['CLIENT', 'UNBLOCK', client.id, 'ERROR'], timeoutMs);
  }

  /** A Stop's command on the browse connection, or a short one when busy; one bound for both. */
  async #answersOne(command: readonly string[], timeoutMs: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });
    let own: Promise<RedisConnection | null> | null = null;
    try {
      let killer =
        this.#opening && !this.busy
          ? await Promise.race([this.#opening.catch(() => null), late])
          : null;
      const endpoint = this.#options.endpoint();
      if (!killer?.open && endpoint) {
        own = RedisConnection.open(endpoint, {
          connectTimeoutMs: timeoutMs,
          clientName: 'monghoul-kill',
          signal: this.#options.signal
        }).catch(() => null);
        killer = await Promise.race([own, late]);
      }
      if (!killer?.open) return false;
      const reply = await Promise.race([killer.send(command), late]);
      if (reply === null) {
        // A stuck connection closes, unless another read started on it.
        if (killer !== this.#connection || !this.busy) killer.close();
        return false;
      }
      return reply.kind === 'integer' && reply.text === '1';
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
      // The kill's own connection closes, also one that opened after the bound.
      void own?.then((connection) => connection?.close());
    }
  }

  /** The connection closes with its generation, and no read opens another. */
  end(): void {
    this.#ended = true;
    const opening = this.#opening;
    this.#opening = null;
    this.#connection = null;
    void opening?.then((connection) => connection.close()).catch(() => undefined);
  }
}
