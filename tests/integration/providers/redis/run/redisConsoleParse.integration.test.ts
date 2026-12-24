import { afterAll, describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { tokenizeRedisLine } from '@shared/providers/redis/redisTokens';
import { RedisConnection } from '@sidecar/providers/redis/client/redisConnection';
import type { RedisReply } from '@sidecar/providers/redis/client/redisReplies';
import {
  RD_FIXTURE_USERS,
  RD_SERVER_NAMES,
  type RdFixtureServer,
  rdEndpoint,
  redisFixtureUp
} from '@tests/helpers/servers/redisFixture';

/**
 * The console's tokenizer against the fixture servers. The round trip: each quoted form, tokenized,
 * sent and read back with GET, is the same bytes on RESP3 and on RESP2. The oracle: the same lines
 * go to each server's own redis-cli (or valkey-cli) on its standard input, as `RPUSH`; a line the
 * CLI takes must store exactly the tokenizer's arguments, and a line it refuses must store nothing
 * and be an error to the tokenizer. So the rules are the CLI's own, not a reading of its source.
 * Database 14, keys `so05:*`, deleted at the end.
 */

const up = await redisFixtureUp();
const ADMIN = RD_FIXTURE_USERS.admin;
const CONTAINERS: Readonly<Record<RdFixtureServer, { name: string; cli: string }>> = {
  redis74: { name: 'monghoul-rdtest-7-4', cli: 'redis-cli' },
  redis8: { name: 'monghoul-rdtest-8', cli: 'redis-cli' },
  valkey8: { name: 'monghoul-rdtest-valkey-8', cli: 'valkey-cli' }
};
const opened: RedisConnection[] = [];
afterAll(() => {
  for (const connection of opened) connection.close();
});

async function open(server: RdFixtureServer, resp2 = false): Promise<RedisConnection> {
  const connection = await RedisConnection.open(rdEndpoint(server, 'admin'), {
    connectTimeoutMs: 5000,
    clientName: 'monghoul-test'
  });
  opened.push(connection);
  if (resp2) await connection.call(['HELLO', '2']);
  await connection.call(['SELECT', '14']);
  return connection;
}

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
const bytesOf = (reply: RedisReply) =>
  reply.kind === 'bulk' || reply.kind === 'simple' ? reply.bytes : null;

/** The argument forms of the round trip, each one argument. */
const FORMS = [
  'plain',
  '"with space"',
  '"\\"quoted\\" and \\\\ backslash"',
  '"\\n\\r\\t\\a\\b"',
  '"\\x00\\xff\\x7F\\xfE"',
  "'single \\' quote and \\\\ two'",
  '"\\q\\ \\x4\\xzz"',
  'é😀',
  '"\\xc3\\xa9"',
  '""',
  "''",
  'ab"c d"',
  "x'y z'"
];

/** The oracle's lines after `RPUSH key`: hostile forms, refused ones too. */
const ORACLE = [
  ...FORMS,
  'a b c',
  '\ta\t b',
  'a\vb c',
  'a\fb',
  '"a"b',
  "'a'b",
  '"a""b"',
  '"abc',
  "'abc",
  '"abc\\"',
  '"a\\"',
  'a\\x41 b\\n',
  '"\\x"',
  '"\\x4g"',
  '"tab\there" end',
  '"a" "b" \'c\'',
  'mid"dle"',
  'tr"ail"x',
  '""""',
  "'it''s'",
  '"\\\\x41"',
  "'\\x41'",
  '"é\\xe9"',
  'end\r',
  // isspace after a closing quote, and an escape before a surrogate pair.
  '"a"\vb',
  "'a'\fb",
  '"\\😀"'
];

describe.skipIf(!up)('the tokenizer on the fixture servers', () => {
  for (const server of RD_SERVER_NAMES) {
    it(`${server}: each quoted form arrives exact on RESP3 and RESP2`, async () => {
      for (const resp2 of [false, true]) {
        const connection = await open(server, resp2);
        // The keys go in a finally: a failed case must leave database 14 empty.
        try {
          for (const [index, form] of FORMS.entries()) {
            const line = `SET so05:rt:${index} ${form}`;
            const read = tokenizeRedisLine(line);
            if ('error' in read) throw new Error(`${form}: ${read.error.message}`);
            expect(read.args.length, form).toBe(3);
            await connection.call(read.args);
            const reply = await connection.call(['GET', `so05:rt:${index}`]);
            const got = bytesOf(reply);
            expect(got && hex(got), `${server} RESP${resp2 ? 2 : 3} ${form}`).toBe(
              hex(read.args[2] as Uint8Array)
            );
          }
        } finally {
          await connection.call(['DEL', ...FORMS.map((_, index) => `so05:rt:${index}`)]);
        }
      }
    }, 60_000);

    it(`${server}: the server's own CLI splits each line as the tokenizer does`, async () => {
      const { name, cli } = CONTAINERS[server];
      const keys = ORACLE.map((_, index) => `so05:oracle:${index}`);
      const connection = await open(server);
      await connection.call(['DEL', ...keys]);
      try {
        const input = ORACLE.map((form, index) => `RPUSH ${keys[index]} ${form}`).join('\n');
        execFileSync(
          'docker',
          [
            'exec',
            '-i',
            name,
            cli,
            '--user',
            ADMIN.user,
            '--pass',
            ADMIN.password,
            '--no-auth-warning',
            '-n',
            '14'
          ],
          { input: `${input}\n`, timeout: 30_000, stdio: ['pipe', 'pipe', 'pipe'] }
        );
        for (const [index, form] of ORACLE.entries()) {
          const read = tokenizeRedisLine(`RPUSH ${keys[index]} ${form}`);
          const reply = await connection.call(['LRANGE', keys[index] as string, '0', '-1']);
          const stored =
            reply.kind === 'array'
              ? reply.items.map((item) => hex(bytesOf(item) ?? new Uint8Array()))
              : [];
          const where = `${server} ${JSON.stringify(form)}`;
          if ('error' in read) expect(stored, where).toEqual([]);
          else expect(stored, where).toEqual(read.args.slice(2).map(hex));
        }
      } finally {
        await connection.call(['DEL', ...keys]);
      }
    }, 60_000);
  }
});
