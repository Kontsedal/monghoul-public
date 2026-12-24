/**
 * The errors of the Redis transport. Each message passes `hideSecrets` with the connection's
 * secrets before it leaves the transport, because a server can echo a password in an error, such
 * as a refused `AUTH` or a `HELLO` with a wrong password.
 *
 * - `RedisServerError` is an error reply: its prefix (`ERR`, `WRONGTYPE`, `NOPERM`, `WRONGPASS`)
 *   and its text. The connection stays usable.
 * - `RedisConnectionError` is a socket, TLS or protocol failure, a closed connection or a connect
 *   past its time limit. The connection is gone.
 */
import { hideSecrets } from '../../profile/secretText';
import type { RedisReply } from './redisReplies';

export class RedisServerError extends Error {
  /** The first word of the error, such as `ERR`, `WRONGTYPE` or `NOPERM`. */
  readonly prefix: string;
  constructor(prefix: string, message: string) {
    super(message);
    this.name = 'RedisServerError';
    this.prefix = prefix;
  }
}

/**
 * Why a connection could not be made, or ended. `limit`: a reply passed the reader's bounds.
 */
export type RedisConnectionFailure =
  'connect' | 'timeout' | 'tls' | 'closed' | 'protocol' | 'limit';

/**
 * A failure of the connection itself; it cannot go on. `bystander`: the connection ended because
 * of another command's reply, such as one past the reader's bound, so this command can be sent
 * again on a new connection.
 */
export class RedisConnectionError extends Error {
  readonly failure: RedisConnectionFailure;
  readonly bystander: boolean;
  constructor(failure: RedisConnectionFailure, message: string, bystander = false) {
    super(message);
    this.name = 'RedisConnectionError';
    this.failure = failure;
    this.bystander = bystander;
  }
}

/**
 * A command the transport never sends: its reply, or the replies after it, would
 * not answer the commands in order. A subscribe command answers with push frames, MONITOR and
 * CLIENT REPLY change what the connection answers, and RESET clears its state. Nothing is sent.
 */
export class RedisRefusedCommandError extends Error {
  constructor(command: string) {
    super(`${command} changes how the connection answers, so Monghoul does not send it.`);
    this.name = 'RedisRefusedCommandError';
  }
}

/** The server error of an error reply, its text cleared of `secrets`. */
export function serverErrorOf(
  reply: Extract<RedisReply, { kind: 'error' }>,
  secrets: readonly string[]
): RedisServerError {
  const text = hideSecrets(Buffer.from(reply.bytes).toString('utf8'), secrets);
  const space = text.indexOf(' ');
  const prefix = space === -1 ? text : text.slice(0, space);
  return new RedisServerError(/^[A-Z][A-Z_]*$/.test(prefix) ? prefix : 'ERR', text);
}
