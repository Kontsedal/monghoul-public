/**
 * The Redis reply server. The Windows CI runner has no Redis server, so the Windows target runs the
 * compiled harness against this server instead, as the ClickHouse reply server does for
 * ClickHouse. It answers the harness's commands over plain TCP and TLS:
 *
 * - **Recorded:** HELLO (the bytes before and after its `id`), the wrong password, every
 *   `DEBUG PROTOCOL` type, the COMMAND replies, CONFIG GET and the reader's NOPERM, as Redis 8 sent
 *   them (`scripts/harness/redis/record-replies.ts`, `tests/fixtures/redis/reply-recordings.json`).
 * - **By rule:** PING, SELECT, SET, GET, DEL, EXISTS with byte keys; SCAN over the seed's 200,000
 *   keys of database 1, made by the seed's formula, and over the keys a run set; CLIENT ID, LIST,
 *   KILL, UNBLOCK and NO-TOUCH; blocking reads that answer nothing until a kill or an unblock; and
 *   MULTI ... EXEC with `DEBUG SLEEP 0.5`, which holds every connection, as a real server's one
 *   thread does, so a kill waits behind it.
 *
 * It proves the compiled binary's transport on Windows (the socket, TLS with a CA and the saved
 * host, the codec on recorded bytes, Stop's commands). The real-server checks run against the
 * fixture. It cannot show a module type, a real server's finish after a kill, mutual TLS or the
 * HELLO fallbacks.
 *
 *   bun run scripts/harness/redis/reply-server.ts [--port 28468] [--certs docker/redis/certs]
 *
 * TLS listens on the next port. It takes the users from the harness's variables
 * (HARNESS_REDIS_USER and HARNESS_REDIS_PASSWORD, HARNESS_REDIS_READER_USER and
 * HARNESS_REDIS_READER_PASSWORD) and holds no credential of its own. A command matches a rule only
 * by its whole word list: anything else answers an unknown command, so a changed check fails here
 * as it would on the server. It imports the RESP reader only, so it runs from a checkout with no
 * `node_modules`. It is a test tool and never ships.
 */
import { readFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { join, resolve } from 'node:path';
import { createServer as createTlsServer } from 'node:tls';
import { gunzipSync } from 'node:zlib';
import { RespReader } from '../../../src/sidecar/providers/redis/client/redisReplies';

const ROOT = resolve(import.meta.dir, '../../..');
const RECORDINGS = join(ROOT, 'tests/fixtures/redis/reply-recordings.json');

interface Recordings {
  hello: { head: string; tail: string };
  protocol: Record<string, string>;
  commandInfo: string;
  commandCount: string;
  commandDocsGzip: string;
  configDatabases: string;
  wrongpass: string;
  noperm: string;
}

/** The ten prefixes of the seed's database 1 (`tests/fixtures/redis/seed.redis`, its last line). */
export const SEED_PREFIXES = [
  'user',
  'order',
  'cart',
  'session',
  'product',
  'cache',
  'queue',
  'lock',
  'metric',
  'event'
];
const SEED_KEYS = 200_000;

/** The seed's key `i` of database 1, by its formula: `p[(i % 10) + 1] .. ':' .. i`. */
const seedKey = (i: number): string => `${SEED_PREFIXES[i % 10]}:${i}`;

export interface ReplyServer {
  readonly port: number;
  readonly tlsPort: number;
  stop(): void;
}

interface Client {
  id: number;
  socket: Socket;
  db: number;
  name: string;
  user: string | null;
  blocked: boolean;
  multi: Buffer[][] | null;
}

const enc = (text: string) => Buffer.from(text, 'latin1');
const simple = (text: string) => enc(`+${text}\r\n`);
const integer = (value: number) => enc(`:${value}\r\n`);
const bulk = (bytes: Buffer) => Buffer.concat([enc(`$${bytes.length}\r\n`), bytes, enc('\r\n')]);
const NULL = enc('_\r\n');
const array = (items: Buffer[]) => Buffer.concat([enc(`*${items.length}\r\n`), ...items]);

/** A glob of a literal start and one trailing `*`: the only form the harness sends. */
function matches(key: Buffer, pattern: Buffer): boolean {
  if (pattern[pattern.length - 1] !== 0x2a) return key.equals(pattern);
  const start = pattern.subarray(0, -1);
  return start.indexOf(0x2a) === -1 && key.subarray(0, start.length).equals(start);
}

/** Starts the server; the users come from `env`. */
export function startReplyServer(
  env: Record<string, string | undefined>,
  options: { port?: number; certs?: string } = {}
): Promise<ReplyServer> {
  const recorded = JSON.parse(readFileSync(RECORDINGS, 'utf8')) as Recordings;
  const b64 = (text: string) => Buffer.from(text, 'base64');
  const docs = gunzipSync(b64(recorded.commandDocsGzip));
  const users = new Map<string, { password: string; reader: boolean }>();
  if (env['HARNESS_REDIS_USER']) {
    users.set(env['HARNESS_REDIS_USER'], {
      password: env['HARNESS_REDIS_PASSWORD'] ?? '',
      reader: false
    });
  }
  if (env['HARNESS_REDIS_READER_USER']) {
    users.set(env['HARNESS_REDIS_READER_USER'], {
      password: env['HARNESS_REDIS_READER_PASSWORD'] ?? '',
      reader: true
    });
  }
  const clients = new Map<number, Client>();
  const stores = new Map<number, Map<string, Buffer>>();
  const storeOf = (db: number) => {
    let store = stores.get(db);
    if (!store) {
      store = new Map();
      stores.set(db, store);
    }
    return store;
  };
  let nextId = 1;
  // One thread, as the server's: a command waits while MULTI's DEBUG SLEEP holds it.
  let busy: Promise<void> = Promise.resolve();

  const unknown = (words: Buffer[]) => {
    const text = words.map((word) => word.toString('latin1'));
    console.error(`Redis reply server: no rule for ${JSON.stringify(text)}`);
    const args = text
      .slice(1, 4)
      .map((word) => `'${word}'`)
      .join(' ');
    return enc(`-ERR unknown command '${text[0] ?? ''}', with args beginning with: ${args}\r\n`);
  };

  /** The answer to one command, or null for a blocking read that answers later. */
  async function answer(client: Client, words: Buffer[]): Promise<Buffer | null> {
    const text = words.map((word) => word.toString('latin1'));
    const [name = '', ...rest] = text;
    const word = name.toUpperCase();
    const is = (...want: string[]) =>
      text.length === want.length && want.every((w, i) => w === '*' || w === text[i]);
    if (word === 'HELLO') {
      // `HELLO 3 AUTH user password [SETNAME name]`, the forms our client sends.
      const shape =
        (text.length === 5 || (text.length === 7 && rest[4] === 'SETNAME')) &&
        rest[0] === '3' &&
        rest[1] === 'AUTH';
      if (!shape) return unknown(words);
      const user = users.get(rest[2] ?? '');
      if (!user || user.password !== rest[3]) return b64(recorded.wrongpass);
      client.user = rest[2] ?? null;
      if (text.length === 7) client.name = rest[5] ?? '';
      return Buffer.concat([
        b64(recorded.hello.head),
        enc(String(client.id)),
        b64(recorded.hello.tail)
      ]);
    }
    if (client.user === null) return enc('-NOAUTH Authentication required.\r\n');
    if (client.multi && word !== 'EXEC') {
      if (!(is('DEBUG', 'SLEEP', '0.5') || (word === 'SET' && text.length === 3))) {
        return unknown(words);
      }
      client.multi.push(words);
      return simple('QUEUED');
    }
    const reader = users.get(client.user)?.reader === true;
    if (is('PING')) return simple('PONG');
    if (is('SELECT', '*') && /^(?:[0-9]|1[0-5])$/.test(rest[0] ?? '')) {
      client.db = Number(rest[0]);
      return simple('OK');
    }
    if (word === 'DEBUG' && text.length === 3 && rest[0] === 'PROTOCOL') {
      const reply = recorded.protocol[rest[1] ?? ''];
      return reply ? b64(reply) : unknown(words);
    }
    const store = storeOf(client.db);
    if (word === 'SET' && text.length === 3) {
      store.set((words[1] as Buffer).toString('hex'), words[2] as Buffer);
      return simple('OK');
    }
    if (word === 'GET' && text.length === 2) {
      const value = store.get((words[1] as Buffer).toString('hex'));
      return value ? bulk(value) : NULL;
    }
    if ((word === 'DEL' || word === 'EXISTS') && text.length === 2) {
      const key = (words[1] as Buffer).toString('hex');
      const had = store.has(key);
      if (word === 'DEL') store.delete(key);
      return integer(had ? 1 : 0);
    }
    if (word === 'SCAN') return scan(client, words, text);
    if (is('CLIENT', 'ID')) return integer(client.id);
    if (is('CLIENT', 'NO-TOUCH', 'ON') || is('CLIENT', 'NO-TOUCH', 'OFF')) return simple('OK');
    if (is('CLIENT', 'LIST', 'ID', '*')) {
      const found = clients.get(Number(rest[2]));
      return bulk(
        enc(found ? `id=${found.id} addr=127.0.0.1:0 name=${found.name} db=${found.db}\n` : '')
      );
    }
    if (is('CLIENT', 'KILL', 'ID', '*')) {
      const target = clients.get(Number(rest[2]));
      if (!target) return integer(0);
      clients.delete(target.id);
      target.socket.destroy();
      return integer(1);
    }
    if (is('CLIENT', 'UNBLOCK', '*', 'ERROR')) {
      const target = clients.get(Number(rest[1]));
      if (!target?.blocked) return integer(0);
      target.blocked = false;
      target.socket.write(enc('-UNBLOCKED client unblocked via CLIENT UNBLOCK\r\n'));
      return integer(1);
    }
    if (is('XREAD', 'BLOCK', '0', 'STREAMS', '*', '$') || is('BLPOP', '*', '0')) {
      client.blocked = true;
      return null;
    }
    if (is('MULTI')) {
      client.multi = [];
      return simple('OK');
    }
    if (is('EXEC') && client.multi) {
      const queued = client.multi;
      client.multi = null;
      // The block holds every connection until its reply is out, as a real server's one thread
      // answers EXEC before it reads the next client's command.
      let release = () => {};
      busy = new Promise<void>((done) => {
        release = done;
      });
      const replies: Buffer[] = [];
      for (const command of queued) {
        if (command[0]?.toString('latin1') === 'DEBUG') {
          await Bun.sleep(500);
        } else {
          store.set((command[1] as Buffer).toString('hex'), command[2] as Buffer);
        }
        replies.push(simple('OK'));
      }
      if (!client.socket.destroyed) client.socket.write(array(replies));
      release();
      return null;
    }
    if (is('COMMAND', 'INFO', 'GET', 'SET', 'XREAD')) return b64(recorded.commandInfo);
    if (is('COMMAND', 'DOCS')) return docs;
    if (is('COMMAND', 'COUNT')) return b64(recorded.commandCount);
    if (is('COMMAND', 'GETKEYS', 'SET', 'k1', 'v')) return array([bulk(enc('k1'))]);
    if (is('CONFIG', 'GET', 'databases')) {
      if (!reader) return b64(recorded.configDatabases);
      return enc(b64(recorded.noperm).toString('latin1').replaceAll('{USER}', client.user));
    }
    return unknown(words);
  }

  /** SCAN cursor MATCH p COUNT n [TYPE string], with the cursor as a blob string. */
  function scan(client: Client, words: Buffer[], text: string[]): Buffer {
    const typed = text.length === 8 && text[6] === 'TYPE' && text[7] === 'string';
    if (!(text.length === 6 || typed) || text[2] !== 'MATCH' || text[4] !== 'COUNT') {
      return unknown(words);
    }
    const cursor = Number(text[1]);
    const count = Number(text[5]);
    const pattern = words[3] as Buffer;
    if (!Number.isInteger(cursor) || !Number.isInteger(count) || count < 1) return unknown(words);
    // Database 1 holds the seed's keys; the others hold what a run set. A page looks at `count`
    // keys and keeps the matching ones, as Redis does, so a walk takes about 200 calls.
    const keys: Buffer[] =
      client.db === 1
        ? Array.from({ length: Math.min(count, SEED_KEYS - cursor) }, (_, i) =>
            enc(seedKey(cursor + i + 1))
          )
        : [...storeOf(client.db).keys()]
            .slice(cursor, cursor + count)
            .map((hex) => Buffer.from(hex, 'hex'));
    const total = client.db === 1 ? SEED_KEYS : storeOf(client.db).size;
    const next = cursor + count >= total ? 0 : cursor + count;
    const found = keys.filter((key) => matches(key, pattern)).map(bulk);
    return array([bulk(enc(String(next))), array(found)]);
  }

  function accept(socket: Socket): void {
    const client: Client = {
      id: nextId++,
      socket,
      db: 0,
      name: '',
      user: null,
      blocked: false,
      multi: null
    };
    clients.set(client.id, client);
    const reader = new RespReader();
    let chain: Promise<void> = Promise.resolve();
    socket.on('data', (chunk: Buffer) => {
      reader.push(chunk);
      for (let command = reader.next(); command; command = reader.next()) {
        const words =
          command.kind === 'array'
            ? command.items.map((item) => Buffer.from('bytes' in item ? item.bytes : []))
            : [];
        chain = chain.then(async () => {
          await busy;
          const reply = await answer(client, words);
          if (reply && !socket.destroyed) socket.write(reply);
        });
      }
    });
    socket.on('close', () => clients.delete(client.id));
    socket.on('error', () => clients.delete(client.id));
  }

  const port = options.port ?? 28468;
  const certs = options.certs ?? join(ROOT, 'docker/redis/certs');
  const plain = createServer(accept);
  const secure = createTlsServer(
    {
      cert: readFileSync(join(certs, 'server.crt'), 'utf8'),
      key: readFileSync(join(certs, 'server.key'), 'utf8')
    },
    accept
  );
  const listen = (server: Server, at: number) =>
    new Promise<number>((done) =>
      server.listen(at, '127.0.0.1', () => done((server.address() as { port: number }).port))
    );
  return (async () => {
    const plainPort = await listen(plain, port);
    const tlsPort = await listen(secure, port === 0 ? 0 : port + 1);
    return {
      port: plainPort,
      tlsPort,
      stop() {
        for (const client of clients.values()) client.socket.destroy();
        plain.close();
        secure.close();
      }
    };
  })();
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const option = (name: string) => {
    const at = args.indexOf(name);
    return at === -1 ? undefined : args[at + 1];
  };
  const port = option('--port');
  const certs = option('--certs');
  const server = await startReplyServer(process.env, {
    ...(port ? { port: Number(port) } : {}),
    ...(certs ? { certs: resolve(certs) } : {})
  });
  console.log(`Redis reply server: plain ${server.port}, tls ${server.tlsPort}`);
}
