/**
 * Records the Redis reply server's replies from the Redis fixture: the exact bytes Redis 8 sends
 * for the harness's HELLO, the wrong password, every `DEBUG PROTOCOL` type, the COMMAND replies and
 * the reader's refused CONFIG GET, as base64 in `tests/fixtures/redis/reply-recordings.json`. Run
 * it again when the harness's commands or the fixture's Redis 8 change.
 *
 *   bun run test:redis:up && bun run scripts/harness/redis/record-replies.ts
 *
 * It speaks raw RESP over `node:net`, because our client decodes: each command is followed by a
 * PING, and the reply is the bytes before the trailing `+PONG`. HELLO's `id` changes each
 * connection, so HELLO is kept as the bytes before and after it. No password is written: HELLO's
 * reply holds none, and the reader's user name in its NOPERM text becomes `{USER}`.
 */
import { writeFileSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import {
  encodeCommand,
  RespReader
} from '../../../src/sidecar/providers/redis/client/redisReplies';
import { RD_FIXTURE_USERS, RD_SERVERS } from '../../../tests/helpers/servers/redisFixture';
import { RESP3_TYPES } from './checks';

const ROOT = resolve(import.meta.dir, '../../..');
const PONG = Buffer.from('+PONG\r\n');
const CRLF = Buffer.from('\r\n');

/** A raw connection: each `ask` answers the bytes of one command's reply. */
async function rawConnection(): Promise<{
  ask(args: string[]): Promise<Buffer>;
  askLine(args: string[]): Promise<Buffer>;
  end(): void;
}> {
  const socket: Socket = connect({ host: '127.0.0.1', port: RD_SERVERS.redis8.port });
  await new Promise<void>((done, fail) => {
    socket.once('connect', () => done());
    socket.once('error', fail);
  });
  let buffer = Buffer.alloc(0);
  let waiting: ((bytes: Buffer) => void) | null = null;
  let oneLine = false;
  socket.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    if (waiting && oneLine && buffer.includes(CRLF)) {
      const done = waiting;
      waiting = null;
      const end = buffer.indexOf(CRLF) + 2;
      const bytes = buffer.subarray(0, end);
      buffer = Buffer.from(buffer.subarray(end));
      done(Buffer.from(bytes));
      return;
    }
    if (waiting && buffer.length >= PONG.length && buffer.subarray(-PONG.length).equals(PONG)) {
      const done = waiting;
      waiting = null;
      const bytes = buffer.subarray(0, buffer.length - PONG.length);
      buffer = Buffer.alloc(0);
      done(Buffer.from(bytes));
    }
  });
  return {
    ask(args) {
      return new Promise<Buffer>((done) => {
        oneLine = false;
        waiting = done;
        socket.write(Buffer.concat([encodeCommand(args), encodeCommand(['PING'])]));
      });
    },
    // A refused login leaves the connection logged out, so a PING there answers NOAUTH: the
    // reply is the one error line.
    askLine(args) {
      return new Promise<Buffer>((done) => {
        oneLine = true;
        waiting = done;
        socket.write(encodeCommand(args));
      });
    },
    end: () => socket.destroy()
  };
}

/** The kinds a recording reads as, to check it is one whole reply. */
function kindsOf(bytes: Buffer): string[] {
  const reader = new RespReader();
  reader.push(bytes);
  const kinds: string[] = [];
  for (let reply = reader.next(); reply; reply = reader.next()) kinds.push(reply.kind);
  return kinds;
}

const admin = RD_FIXTURE_USERS.admin;
const reader = RD_FIXTURE_USERS.reader;
const connection = await rawConnection();
const hello = await connection.ask(['HELLO', '3', 'AUTH', admin.user, admin.password]);
const idAt = hello.indexOf(Buffer.from('$2\r\nid\r\n:'));
if (idAt === -1) throw new Error('HELLO has no id');
const idEnd = hello.indexOf('\r\n', idAt + 9);
const recordings = {
  recordedFrom: `redis ${RD_SERVERS.redis8.version}`,
  hello: {
    head: hello.subarray(0, idAt + 9).toString('base64'),
    tail: hello.subarray(idEnd).toString('base64')
  },
  protocol: {} as Record<string, string>,
  commandInfo: '',
  commandCount: '',
  commandDocsGzip: '',
  configDatabases: '',
  wrongpass: '',
  noperm: ''
};
for (const type of [...RESP3_TYPES, 'attrib', 'push']) {
  const bytes = await connection.ask(['DEBUG', 'PROTOCOL', type]);
  const kinds = kindsOf(bytes);
  // A push frame comes with the reply that follows it; every other type is one reply.
  if (kinds.length !== (type === 'push' ? 2 : 1)) throw new Error(`${type}: ${kinds.join(' ')}`);
  recordings.protocol[type] = bytes.toString('base64');
}
recordings.commandInfo = (
  await connection.ask(['COMMAND', 'INFO', 'GET', 'SET', 'XREAD'])
).toString('base64');
recordings.commandCount = (await connection.ask(['COMMAND', 'COUNT'])).toString('base64');
const docs = await connection.ask(['COMMAND', 'DOCS']);
recordings.commandDocsGzip = gzipSync(docs).toString('base64');
recordings.configDatabases = (await connection.ask(['CONFIG', 'GET', 'databases'])).toString(
  'base64'
);
connection.end();

const wrong = await rawConnection();
const refused = await wrong.askLine(['HELLO', '3', 'AUTH', reader.user, 'not-the-password']);
if (!refused.toString('latin1').startsWith('-WRONGPASS')) throw new Error('no WRONGPASS');
recordings.wrongpass = refused.toString('base64');
await wrong.ask(['HELLO', '3', 'AUTH', reader.user, reader.password]);
const noperm = await wrong.ask(['CONFIG', 'GET', 'databases']);
if (!noperm.toString('latin1').startsWith('-NOPERM')) throw new Error('no NOPERM');
recordings.noperm = Buffer.from(
  noperm.toString('latin1').replaceAll(reader.user, '{USER}'),
  'latin1'
).toString('base64');
wrong.end();

writeFileSync(
  join(ROOT, 'tests/fixtures/redis/reply-recordings.json'),
  `${JSON.stringify(recordings, null, 2)}\n`
);
console.log(
  `recorded from ${recordings.recordedFrom}: COMMAND DOCS ${docs.length} bytes (${recordings.commandDocsGzip.length} as gzip base64)`
);
