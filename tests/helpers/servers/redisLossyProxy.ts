/**
 * A loopback TCP proxy in front of one fixture server, for the live write-safety tests. It counts
 * the connections and the command names the client sends.
 *
 * - `pass` forwards both ways.
 * - `lose-reply` forwards the first whole command that matches `lose`, drops the server's reply
 *   and ends the client's socket: the write ran, and its reply never came.
 * - `resp2` answers the client's `HELLO` with an unknown-command error, so the client speaks
 *   RESP2 and logs in with AUTH, and forwards the other commands, also those in HELLO's chunk.
 *   The answer goes at once, so HELLO must come before any command that waits for its reply, as
 *   a client sends it.
 * - `hold` keeps each whole command that matches `hold`, and every later one of its connection,
 *   and does not send them to the server until `release`: the client waits for the reply, as for
 *   a write in flight. `commands` names a held command too, though the server may never
 *   get it.
 *
 * `resp2`, `hold` and `lose-reply` test and forward whole commands, so a command split across two
 * TCP chunks is matched once and reaches the server whole.
 *
 * It also reads the server's client ID from each `HELLO` reply, so a test finds the proxy's own
 * clients in `CLIENT LIST` among the clients of other runs. The command names come from whole RESP
 * arrays, so a command split across two TCP chunks counts once.
 */
import { connect, createServer, type Socket } from 'node:net';

export type RedisProxyMode = 'pass' | 'lose-reply' | 'resp2' | 'hold';

export interface RedisLossyProxy {
  readonly port: number;
  /** The client connections the proxy took. */
  readonly connections: () => number;
  /** The client connections open now. */
  readonly open: () => number;
  /** The command names the clients sent, in upper case, in order. */
  readonly commands: string[];
  /** How many times a matching chunk went to the server with its reply dropped. */
  readonly lost: () => number;
  /** How many matching commands the proxy held (`hold`), released or not. */
  readonly held: () => number;
  /** Sends the held chunks to the server, on connections that are still open. */
  release(): void;
  /** The server's client ID of each connection, from its `HELLO` reply, in order. */
  readonly clientIds: string[];
  close(): Promise<void>;
}

/** The `id` field of a RESP3 `HELLO` reply map, or undefined for another reply. */
function helloIdOf(chunk: Buffer): string | undefined {
  const text = chunk.toString('latin1');
  if (!text.startsWith('%')) return undefined;
  return /\r\n\$2\r\nid\r\n:([0-9]+)\r\n/.exec(text)?.[1];
}

/** One whole command a client sent: its bytes and its name in upper case. */
interface RedisFrame {
  bytes: Buffer;
  name: string;
}

/** The end of the line that starts at `at`, after its CRLF, or -1 when it is not all here. */
const lineEnd = (buffer: Buffer, at: number) => {
  const cr = buffer.indexOf('\r\n', at, 'latin1');
  return cr < 0 ? -1 : cr + 2;
};

/** The whole command at `start` (a RESP array of bulk strings, or an inline line), or null. */
function frameAt(buffer: Buffer, start: number): RedisFrame | null {
  const head = lineEnd(buffer, start);
  if (head < 0) return null;
  const first = buffer.toString('latin1', start, head - 2);
  if (!first.startsWith('*')) {
    return { bytes: buffer.subarray(start, head), name: (first.split(' ')[0] ?? '').toUpperCase() };
  }
  let at = head;
  let name = '';
  for (let i = 0; i < Number(first.slice(1)); i++) {
    const size = lineEnd(buffer, at);
    if (size < 0) return null;
    const end = size + Number(buffer.toString('latin1', at + 1, size - 2)) + 2;
    if (end > buffer.length) return null;
    if (i === 0) name = buffer.toString('latin1', size, end - 2).toUpperCase();
    at = end;
  }
  return { bytes: buffer.subarray(start, at), name };
}

/** The whole commands at the start of `buffer`, and the bytes of one that is not all here. */
function framesOf(buffer: Buffer): { frames: RedisFrame[]; rest: Buffer } {
  const frames: RedisFrame[] = [];
  let at = 0;
  for (let frame = frameAt(buffer, at); frame; frame = frameAt(buffer, at)) {
    frames.push(frame);
    at += frame.bytes.length;
  }
  return { frames, rest: Buffer.from(buffer.subarray(at)) };
}

export async function startRedisProxy(
  target: { host: string; port: number },
  options: { mode?: RedisProxyMode; lose?: RegExp; hold?: RegExp } = {}
): Promise<RedisLossyProxy> {
  const mode = options.mode ?? 'pass';
  const commands: string[] = [];
  const clientIds: string[] = [];
  const sockets = new Set<Socket>();
  let connections = 0;
  let open = 0;
  let lost = 0;
  let held = 0;
  const holding: { upstream: Socket; chunk: Buffer }[] = [];
  /** The connections that hold their commands until `release`, to keep them in order. */
  const holdingOn = new Set<Socket>();
  const server = createServer((client) => {
    connections++;
    open++;
    sockets.add(client);
    const upstream = connect(target.port, target.host);
    sockets.add(upstream);
    let dropping = false;
    let named = false;
    /** The start of a command the next chunk ends. */
    let pending: Buffer = Buffer.alloc(0);
    const end = () => {
      client.destroy();
      upstream.destroy();
    };
    client.on('error', end);
    upstream.on('error', end);
    client.on('close', () => {
      open--;
      upstream.destroy();
    });
    upstream.on('close', () => client.destroy());
    upstream.on('data', (chunk: Buffer) => {
      if (!named) {
        const id = helloIdOf(chunk);
        if (id !== undefined) {
          named = true;
          clientIds.push(id);
        }
      }
      if (!dropping) client.write(chunk);
    });
    client.on('data', (chunk: Buffer) => {
      const read = framesOf(Buffer.concat([pending, chunk]));
      pending = read.rest;
      commands.push(...read.frames.map((frame) => frame.name));
      if (mode === 'resp2') {
        // Whole commands only: HELLO is answered here, every other one goes to the server.
        for (const frame of read.frames) {
          if (frame.name === 'HELLO') client.write("-ERR unknown command 'HELLO'\r\n");
          else upstream.write(frame.bytes);
        }
        return;
      }
      if (mode === 'hold' || mode === 'lose-reply') {
        for (const frame of read.frames) {
          const text = frame.bytes.toString('latin1');
          const matches = mode === 'hold' && options.hold?.test(text) === true;
          if (matches || holdingOn.has(upstream)) {
            // The command reaches the server only at `release`, and its reply waits until then.
            if (matches) held++;
            holdingOn.add(upstream);
            holding.push({ upstream, chunk: frame.bytes });
            continue;
          }
          if (mode === 'lose-reply' && !dropping && lost === 0 && options.lose?.test(text)) {
            // The write reaches the server; its reply never reaches the client.
            dropping = true;
            lost++;
            upstream.write(frame.bytes);
            setTimeout(end, 300);
            continue;
          }
          upstream.write(frame.bytes);
        }
        return;
      }
      upstream.write(chunk);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    port,
    connections: () => connections,
    open: () => open,
    commands,
    lost: () => lost,
    held: () => held,
    release: () => {
      holdingOn.clear();
      for (const { upstream, chunk } of holding.splice(0)) {
        if (!upstream.destroyed) upstream.write(chunk);
      }
    },
    clientIds,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      })
  };
}
