/**
 * A TCP proxy that loses the reply of a write. The live cases start it on a free port, and `bun run
 * demo:commit-drop` starts it on 54098 in front of the demo server. It forwards every byte between
 * a client and a server, and reads the client's messages. When the client sends a write, the proxy
 * forwards it and then closes the client's socket at the first reply byte, so the server does the
 * write and the client never hears it.
 *
 * PostgreSQL (`commitWatcher`): a write is a simple query whose text is `COMMIT` (what
 * `client.query('COMMIT')` sends). A COMMIT through Parse, Bind and Execute, or `END`, goes through
 * and the case that expected a drop fails. The protocol: the first messages have no type byte
 * (SSLRequest, GSSENCRequest, then the startup message); every later message is a type byte and a
 * 4-byte length that counts itself.
 *
 * ClickHouse (`clickhouseWriteWatcher`): a write is an HTTP request whose URL holds
 * `wait_end_of_query=1`, the setting the app sends with every write and with no read
 * (`writeSettings` in `clickhouseWrites.ts`). The server answers such a request only after the
 * whole statement, so the first reply byte comes after the write.
 *
 * Plain TCP only: the client connects with no TLS (`ssl: false`, or ClickHouse over `http`), so
 * the proxy can read the messages.
 */
import { connect, createServer, type Server, type Socket } from 'node:net';

const SSL_REQUEST = 80877103;
const GSSENC_REQUEST = 80877104;

export type CommitDropProxy = {
  port: number;
  /** Whether a write went through and its reply was dropped. */
  dropped(): boolean;
  close(): Promise<void>;
};

/** Reads the client's messages and calls `onCommit` when a simple-query COMMIT goes through. */
export function commitWatcher(onCommit: () => void): (chunk: Buffer) => void {
  let pending = Buffer.alloc(0);
  let typed = false;
  return (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    for (;;) {
      if (!typed) {
        if (pending.length < 8) return;
        const length = pending.readInt32BE(0);
        if (pending.length < length) return;
        const code = pending.readInt32BE(4);
        typed = code !== SSL_REQUEST && code !== GSSENC_REQUEST;
        pending = pending.subarray(length);
        continue;
      }
      if (pending.length < 5) return;
      const length = pending.readInt32BE(1);
      if (pending.length < length + 1) return;
      if (pending[0] === 0x51) {
        const text = pending.subarray(5, length).toString('utf8').replace(/\0$/, '');
        if (/^\s*COMMIT\s*;?\s*$/i.test(text)) onCommit();
      }
      pending = pending.subarray(length + 1);
    }
  };
}

/** Reads a client's messages and calls `onWrite` for each write it sends. */
export type WriteWatcher = (onWrite: () => void) => (chunk: Buffer) => void;

/** The URL setting of every ClickHouse write, and of nothing else (`writeSettings`). */
const CLICKHOUSE_WRITE_MARK = /[?&]wait_end_of_query=1(?:&|$)/;

/**
 * Reads a client's HTTP/1.1 requests and calls `onWrite` when one is a ClickHouse write. A request
 * is a head that ends with an empty line, then a body of `Content-Length` bytes or of chunks
 * (`Transfer-Encoding: chunked`). The client can send several requests on one socket.
 */
export function clickhouseWriteWatcher(onWrite: () => void): (chunk: Buffer) => void {
  let pending = Buffer.alloc(0);
  /** The body bytes still to skip, `chunked`, or null when a head comes next. */
  let body: number | 'chunked' | null = null;
  return (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    for (;;) {
      if (body === null) {
        const end = pending.indexOf('\r\n\r\n');
        if (end < 0) return;
        const [line = '', ...headers] = pending.subarray(0, end).toString('latin1').split('\r\n');
        pending = pending.subarray(end + 4);
        if (CLICKHOUSE_WRITE_MARK.test(line.split(' ')[1] ?? '')) onWrite();
        const header = (name: string) =>
          headers
            .find((h) => h.toLowerCase().startsWith(`${name}:`))
            ?.slice(name.length + 1)
            .trim();
        body = /chunked/i.test(header('transfer-encoding') ?? '')
          ? 'chunked'
          : Number(header('content-length') ?? 0);
        continue;
      }
      if (body === 'chunked') {
        const lineEnd = pending.indexOf('\r\n');
        if (lineEnd < 0) return;
        const size = Number.parseInt(pending.subarray(0, lineEnd).toString('latin1'), 16);
        if (size === 0) {
          // The last chunk, then no trailer or some, then an empty line.
          const end = pending.indexOf('\r\n\r\n', lineEnd);
          if (end < 0) return;
          pending = pending.subarray(end + 4);
          body = null;
          continue;
        }
        const next = lineEnd + 2 + size + 2;
        if (pending.length < next) return;
        pending = pending.subarray(next);
        continue;
      }
      if (pending.length < body) {
        body -= pending.length;
        pending = Buffer.alloc(0);
        return;
      }
      pending = pending.subarray(body);
      body = null;
    }
  };
}

/**
 * Starts the proxy on a loopback port in front of `target`: `listenPort`, or a free one. `when`
 * says whether a write now loses its reply; absent, every one does. A case whose earlier steps
 * commit on a metadata client (a grid apply's read and prepare) turns it on later. `watcher` finds
 * the writes: PostgreSQL's COMMIT by default, or `clickhouseWriteWatcher`.
 */
export function startCommitDropProxy(
  target: { host: string; port: number },
  listenPort = 0,
  when: () => boolean = () => true,
  watcher: WriteWatcher = commitWatcher
): Promise<CommitDropProxy> {
  let dropped = false;
  const sockets = new Set<Socket>();
  const server: Server = createServer((client) => {
    const upstream = connect(target);
    sockets.add(client);
    sockets.add(upstream);
    let armed = false;
    const watch = watcher(() => {
      if (when()) armed = true;
    });
    client.on('data', (chunk: Buffer) => {
      watch(chunk);
      upstream.write(chunk);
    });
    upstream.on('data', (chunk: Buffer) => {
      if (!armed) {
        client.write(chunk);
        return;
      }
      // The server has the write; its reply never reaches the client.
      dropped = true;
      client.destroy();
      upstream.end();
    });
    const closeBoth = () => {
      client.destroy();
      upstream.destroy();
    };
    client.on('error', closeBoth);
    upstream.on('error', closeBoth);
    client.on('close', () => upstream.end());
    upstream.on('close', () => client.destroy());
  });
  return new Promise((resolve, reject) => {
    // A port in use rejects, so the caller can say so.
    server.once('error', reject);
    server.listen(listenPort, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({
        port,
        dropped: () => dropped,
        close: () =>
          new Promise((done) => {
            for (const socket of sockets) socket.destroy();
            server.close(() => done());
          })
      });
    });
  });
}
