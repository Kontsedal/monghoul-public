/**
 * The connect of one PostgreSQL client and its socket. The contexts, the test
 * and the stop paths open and close a `pg` client through these, so a connect that hangs ends at
 * its timeout or its abort on every path. They act on one client, not on a generation.
 */
import pg from 'pg';
import { logger, serializeError } from '../../../platform/logger';

/**
 * Closes a client's socket at once: a connect or a query in flight fails with it. Under Bun 1.4.3,
 * `destroy()` on a socket that wrote data leaves the TCP connection open, and the server never
 * sees it close (measured); `resetAndDestroy()` closes it, so it goes first when it exists.
 */
export function destroySocket(client: pg.Client): void {
  const stream = (
    client as unknown as {
      connection?: { stream?: { destroy(): void; resetAndDestroy?: () => void } };
    }
  ).connection?.stream;
  if (stream?.resetAndDestroy) stream.resetAndDestroy();
  else stream?.destroy();
}

/**
 * Calls `lost` when an idle client's connection ends with no `end()` from here: the server ended
 * its backend, or the network went. `pg` then sends `error`, and the
 * client can run nothing more, so its holder ends it at once and the next caller opens a new
 * one. Answers the function that stops the watch, for a client that leaves the idle list.
 */
export function watchIdle(client: pg.Client, lost: () => void): () => void {
  client.once('error', lost);
  return () => {
    client.removeListener('error', lost);
  };
}

/** The text of a connect that passed its timeout; `pg` words its own timeout the same way. */
export const CONNECT_TIMEOUT_TEXT = 'Connection timed out while connecting to the server.';

/**
 * Connects a client. The connect ends at the first of three: `pg` settles, `signal` aborts, or the
 * config's `connectionTimeoutMillis` passes. Under Bun, `pg`'s connect to a server that accepts
 * and never answers settles on neither a destroyed socket nor its own timeout (measured with pg
 * 8.23.1 on Bun 1.4.3), so the race does not wait for it: the socket is destroyed and the caller
 * gets the abort's reason or the timeout. The left `pg` promise never settles; nothing reads it.
 */
export async function connectClient(
  config: pg.ClientConfig,
  signal?: AbortSignal
): Promise<pg.Client> {
  signal?.throwIfAborted();
  const client = new pg.Client(config);
  // A server or network error after the connect reaches the caller's query; without a listener
  // it would crash the process.
  client.on('error', (error) => {
    logger.debug({ error: serializeError(error) }, 'A PostgreSQL client failed');
  });
  const connected = client.connect();
  connected.catch(() => {});
  let stop: (reason: unknown) => void = () => {};
  const stopped = new Promise<never>((_resolve, reject) => {
    stop = reject;
  });
  stopped.catch(() => {});
  const onAbort = () => stop(signal?.reason);
  signal?.addEventListener('abort', onAbort, { once: true });
  const timeoutMs = config.connectionTimeoutMillis;
  const timer =
    timeoutMs === undefined || timeoutMs <= 0
      ? undefined
      : setTimeout(() => stop(new Error(CONNECT_TIMEOUT_TEXT)), timeoutMs);
  try {
    await Promise.race([connected, stopped]);
    return client;
  } catch (error) {
    destroySocket(client);
    client.end().catch(() => {});
    throw error;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    if (timer !== undefined) clearTimeout(timer);
  }
}
