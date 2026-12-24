/**
 * One connection of the Redis transport: our own client over `node:net` and `node:tls`, no driver.
 * Each command goes as RESP's array of blob strings and replies are read with `RespReader`, so
 * every key, value and number stays as the server sent it.
 *
 * - Open: TCP, or TLS with the CA, client certificate and the saved host's server name (an SSH
 *   tunnel's address does not change it). Then `HELLO 3` with `AUTH` and `SETNAME`; NOPROTO falls
 *   back to `HELLO 2`, and no HELLO at all (a proxy) to `AUTH` alone. A wrong password is
 *   WRONGPASS. One time limit covers the whole open.
 * - Commands: `send` answers replies, errors included, in order, so callers may pipeline.
 *   `pipeline` writes several commands in one write, so nothing comes between them. `call` throws
 *   an error reply as `RedisServerError`. RESP3 push frames are dropped: no connection subscribes.
 * - Keep mode: the reader keeps part of a large reply and says where it cut. A cut reply is the
 *   last one read, and the connection ends `closed`.
 * - Close: `close` ends the socket at once and every waiting command fails with
 *   `RedisConnectionError`, as when the server or network ends it. TCP keepalive finds a dead peer.
 *
 * Every failure message passes `hideSecrets` with the password.
 */
import { connect as netConnect, type Socket } from 'node:net';
import { checkServerIdentity, connect as tlsConnect } from 'node:tls';
import { hideSecrets } from '../../profile/secretText';
import {
  RedisConnectionError,
  RedisRefusedCommandError,
  type RedisServerError,
  serverErrorOf
} from './redisErrors';
import {
  encodeCommand,
  type RedisArgument,
  type RedisReply,
  type RespKeep,
  RespLimitError,
  RespProtocolError,
  RespReader,
  replyText
} from './redisReplies';

/** Where and how a connection connects. */
export interface RedisEndpoint {
  /** The address to dial: the saved host, or the SSH tunnel's local address. */
  dialHost: string;
  port: number;
  /** The saved host: the TLS server name. */
  serverName: string;
  /**
   * TLS, with the CA to trust (the system's when null) and a client certificate.
   * `skipHostCheck` skips the check that the certificate names the saved host; the chain is
   * still verified against the CA. With the system CAs that is any certificate a
   * public CA signed, for any host.
   */
  tls: {
    caPem: string | null;
    certPem: string | null;
    keyPem: string | null;
    skipHostCheck?: boolean;
  } | null;
  /** The ACL user; null for a password only, which is the `default` user's. */
  username: string | null;
  password: string | null;
}

export interface RedisOpenOptions {
  /** The time limit of the socket, the TLS handshake and HELLO together. */
  connectTimeoutMs: number;
  /** The `CLIENT SETNAME` name, such as `monghoul-browse`. */
  clientName?: string;
  signal?: AbortSignal;
}

/** The options of a command: the keep mode its reply is read in. */
export interface RedisSendOptions {
  keep?: RespKeep;
}

/** A command that waits for its reply. */
interface Waiter {
  resolve(reply: RedisReply): void;
  reject(error: Error): void;
  keep?: RespKeep;
}

/** What the server said of itself in HELLO, as text. Empty after the AUTH fallback. */
export type RedisHello = Readonly<Record<string, string>>;

const TLS_CODE = /CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO|HOSTNAME|ALTNAME|ERR_SSL/i;

/**
 * The idle time before the first TCP keepalive probe. The probes find a dead peer that would
 * otherwise hold a lease. The operating system sets their interval and count: on Linux and macOS
 * a dead peer is found after about 10 minutes, so a read on a long-lived connection needs its own
 * deadline.
 */
export const REDIS_KEEPALIVE_MS = 15_000;

/** The commands `send` refuses (`RedisRefusedCommandError`). */
const REFUSED = new Set([
  'SUBSCRIBE',
  'PSUBSCRIBE',
  'SSUBSCRIBE',
  'UNSUBSCRIBE',
  'PUNSUBSCRIBE',
  'SUNSUBSCRIBE',
  'MONITOR',
  'RESET'
]);

/** The command's name when it is one `send` refuses, else null. */
function refusedCommand(args: readonly RedisArgument[]): string | null {
  const word = (arg: RedisArgument | undefined) =>
    arg === undefined
      ? ''
      : (typeof arg === 'string' ? arg : Buffer.from(arg).toString('latin1')).toUpperCase();
  const name = word(args[0]);
  if (REFUSED.has(name)) return name;
  if (name === 'CLIENT' && word(args[1]) === 'REPLY') return 'CLIENT REPLY';
  return null;
}

const stopped = () => new RedisConnectionError('closed', 'The connection was stopped.');

/** The pairs of HELLO's answer: a RESP3 map, or RESP2's flat array. */
export function helloOf(reply: RedisReply): RedisHello {
  const out: Record<string, string> = {};
  const pairs =
    reply.kind === 'map'
      ? reply.entries
      : reply.kind === 'array'
        ? reply.items.flatMap((item, i, all) =>
            i % 2 === 0 ? [[item, all[i + 1]] as [RedisReply, RedisReply]] : []
          )
        : [];
  for (const [key, value] of pairs) {
    if (value && (value.kind === 'bulk' || value.kind === 'simple' || value.kind === 'integer')) {
      out[replyText(key)] = replyText(value);
    }
  }
  return out;
}

export class RedisConnection {
  readonly #socket: Socket;
  readonly #reader = new RespReader();
  readonly #waiting: Waiter[] = [];
  readonly #secrets: readonly string[];
  #ended: RedisConnectionError | null = null;
  /** The RESP version the connection speaks. */
  protocol: 2 | 3 = 3;
  /** The server's HELLO answer. */
  hello: RedisHello = {};

  private constructor(socket: Socket, secrets: readonly string[]) {
    this.#socket = socket;
    this.#secrets = secrets;
    socket.on('data', (chunk: Buffer) => this.#read(chunk));
    socket.on('close', () =>
      this.#end(new RedisConnectionError('closed', 'The Redis connection closed.'))
    );
    socket.on('error', (error) => this.#end(this.#failure(error)));
  }

  /** A new connection, opened and through HELLO; it throws a failure with no secret in it. */
  static async open(endpoint: RedisEndpoint, options: RedisOpenOptions): Promise<RedisConnection> {
    const secrets = endpoint.password ? [endpoint.password] : [];
    // One time limit for the socket, TLS and HELLO together.
    const deadline = Date.now() + options.connectTimeoutMs;
    const socket = await openSocket(endpoint, options, secrets);
    const connection = new RedisConnection(socket, secrets);
    if (options.signal?.aborted) {
      connection.close();
      throw stopped();
    }
    const timer = setTimeout(
      () =>
        connection.#end(
          new RedisConnectionError('timeout', 'The Redis server did not answer HELLO in time.')
        ),
      Math.max(1, deadline - Date.now())
    );
    const onAbort = () => connection.#end(stopped());
    options.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      await connection.#handshake(endpoint, options.clientName);
      return connection;
    } catch (error) {
      connection.close();
      throw error;
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    }
  }

  async #handshake(endpoint: RedisEndpoint, clientName: string | undefined): Promise<void> {
    // A user with no password logs in as that user, never as `default`: a `nopass` user takes any
    // password, and another user answers WRONGPASS.
    const login = endpoint.username !== null || endpoint.password !== null;
    const auth = login ? ['AUTH', endpoint.username ?? 'default', endpoint.password ?? ''] : [];
    const name = clientName ? ['SETNAME', clientName] : [];
    const three = await this.send(['HELLO', '3', ...auth, ...name]);
    if (three.kind !== 'error') {
      this.protocol = 3;
      this.hello = helloOf(three);
      return;
    }
    const error = serverErrorOf(three, this.#secrets);
    if (error.prefix === 'NOPROTO') {
      this.protocol = 2;
      this.hello = helloOf(await this.call(['HELLO', '2', ...auth, ...name]));
      return;
    }
    if (!/unknown command/i.test(error.message)) throw error;
    // A server or a proxy with no HELLO speaks RESP2 and takes AUTH.
    this.protocol = 2;
    if (endpoint.username !== null) {
      await this.call(['AUTH', endpoint.username, endpoint.password ?? '']);
    } else if (endpoint.password !== null) {
      await this.call(['AUTH', endpoint.password]);
    }
    if (clientName) await this.send(['CLIENT', 'SETNAME', clientName]);
  }

  /**
   * The reply of a command, an error reply included. A command that would break the order of the
   * replies is refused before a byte is sent.
   */
  send(args: readonly RedisArgument[], options: RedisSendOptions = {}): Promise<RedisReply> {
    if (this.#ended) return Promise.reject(this.#ended);
    const refused = refusedCommand(args);
    if (refused) return Promise.reject(new RedisRefusedCommandError(refused));
    // Encoded first: an argument that does not encode leaves no waiter that would take the next
    // command's reply.
    let payload: Buffer;
    try {
      payload = encodeCommand(args);
    } catch (error) {
      return Promise.reject(error);
    }
    return new Promise<RedisReply>((resolve, reject) => {
      this.#waiting.push({ resolve, reject, ...options });
      this.#socket.write(payload);
    });
  }

  /**
   * The replies of the commands, written at once, error replies included: no other
   * caller's command comes between them. A refused command refuses them all before a byte is sent.
   */
  pipeline(
    commands: readonly (readonly RedisArgument[])[],
    options: RedisSendOptions = {}
  ): Promise<RedisReply[]> {
    if (this.#ended) return Promise.reject(this.#ended);
    for (const args of commands) {
      const refused = refusedCommand(args);
      if (refused) return Promise.reject(new RedisRefusedCommandError(refused));
    }
    let payload: Buffer;
    try {
      // Encoded first, so a failure leaves no waiter.
      payload = Buffer.concat(commands.map((args) => encodeCommand(args)));
    } catch (error) {
      return Promise.reject(error);
    }
    const replies = commands.map(
      () =>
        new Promise<RedisReply>((resolve, reject) => {
          this.#waiting.push({ resolve, reject, ...options });
        })
    );
    this.#socket.write(payload);
    return Promise.all(replies);
  }

  /** The `RedisServerError` of an error reply, its text cleared of the password. */
  serverError(reply: Extract<RedisReply, { kind: 'error' }>): RedisServerError {
    return serverErrorOf(reply, this.#secrets);
  }

  /** The reply of a command; an error reply throws `RedisServerError`. */
  async call(args: readonly RedisArgument[]): Promise<RedisReply> {
    const reply = await this.send(args);
    if (reply.kind === 'error') throw serverErrorOf(reply, this.#secrets);
    return reply;
  }

  get open(): boolean {
    return this.#ended === null;
  }

  /** Ends the socket at once; the commands still waiting fail. */
  close(): void {
    this.#end(new RedisConnectionError('closed', 'The Redis connection closed.'));
  }

  #read(chunk: Buffer): void {
    this.#reader.push(chunk);
    try {
      // The reply in progress answers the first command that waits: it is read in that command's
      // keep mode.
      const next = () => this.#reader.next(this.#waiting[0]?.keep);
      for (let reply = next(); reply; reply = next()) {
        // A push frame answers no command (no connection subscribes).
        if (reply.kind === 'push') continue;
        const waiter = this.#waiting.shift();
        if (!waiter) {
          throw new RespProtocolError('The server sent a reply that no command asked for.');
        }
        waiter.resolve(reply);
      }
      if (this.#reader.abandoned) {
        this.#end(
          new RedisConnectionError('closed', 'The Redis connection closed after a reply it cut.')
        );
      }
    } catch (error) {
      const message = hideSecrets(
        error instanceof Error ? error.message : String(error),
        this.#secrets
      );
      if (error instanceof RespLimitError) {
        // Only the command whose reply passed the bound failed with it; the commands after it lost
        // their connection, and can be sent again. The command's own failure goes first, so a
        // pipeline that holds it rejects with `limit`, not as a bystander.
        const head = this.#waiting.shift();
        head?.reject(new RedisConnectionError('limit', message));
        this.#end(
          new RedisConnectionError(
            'closed',
            'The Redis connection closed because another reply passed the size bound.',
            true
          )
        );
        return;
      }
      this.#end(new RedisConnectionError('protocol', message));
    }
  }

  #failure(error: Error & { code?: string }): RedisConnectionError {
    const message = hideSecrets(error.message, this.#secrets);
    return new RedisConnectionError(
      TLS_CODE.test(error.code ?? '') ? 'tls' : 'closed',
      `The Redis connection failed: ${message}`
    );
  }

  #end(error: RedisConnectionError): void {
    if (this.#ended) return;
    this.#ended = error;
    this.#socket.destroy();
    for (const waiter of this.#waiting.splice(0)) waiter.reject(error);
  }
}

/** The socket, connected (and through TLS); a failure names the address, never a secret. */
function openSocket(
  endpoint: RedisEndpoint,
  options: RedisOpenOptions,
  secrets: readonly string[]
): Promise<Socket> {
  return new Promise<Socket>((resolve, reject) => {
    // A signal that was stopped before the open ends it at once.
    if (options.signal?.aborted) {
      reject(stopped());
      return;
    }
    const where = `${endpoint.dialHost}:${endpoint.port}`;
    const tls = endpoint.tls;
    const socket: Socket = tls
      ? tlsConnect({
          host: endpoint.dialHost,
          port: endpoint.port,
          // SNI takes a name, not an address.
          servername: /^[0-9.]+$|:/.test(endpoint.serverName) ? undefined : endpoint.serverName,
          // The certificate must name the saved host, also when the socket dials a tunnel's
          // local address, unless the profile skips the host name check.
          checkServerIdentity: tls.skipHostCheck
            ? () => undefined
            : (_dialed, cert) => checkServerIdentity(endpoint.serverName, cert),
          ...(tls.caPem ? { ca: tls.caPem } : {}),
          ...(tls.certPem ? { cert: tls.certPem } : {}),
          ...(tls.keyPem ? { key: tls.keyPem } : {})
        })
      : netConnect({ host: endpoint.dialHost, port: endpoint.port });
    socket.setNoDelay(true);
    socket.setKeepAlive(true, REDIS_KEEPALIVE_MS);
    const fail = (error: RedisConnectionError) => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      socket.destroy();
      reject(error);
    };
    const timer = setTimeout(
      () =>
        fail(
          new RedisConnectionError(
            'timeout',
            `The Redis server at ${where} did not answer in time.`
          )
        ),
      Math.max(1, options.connectTimeoutMs)
    );
    const onAbort = () => fail(stopped());
    options.signal?.addEventListener('abort', onAbort, { once: true });
    socket.once(tls ? 'secureConnect' : 'connect', () => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      socket.removeAllListeners('error');
      resolve(socket);
    });
    socket.once('error', (error: Error & { code?: string }) => {
      const message = hideSecrets(error.message, secrets);
      fail(
        new RedisConnectionError(
          tls && TLS_CODE.test(error.code ?? '') ? 'tls' : 'connect',
          `Could not connect to the Redis server at ${where}: ${message}`
        )
      );
    });
  });
}
