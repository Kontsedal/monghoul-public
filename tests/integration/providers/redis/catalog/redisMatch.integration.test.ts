import { afterAll, describe, expect, it } from 'bun:test';
import { globMatches, globParts, matchIsLinear } from '@sidecar/providers/redis/catalog/redisMatch';
import { batchOf } from '@sidecar/providers/redis/catalog/redisScan';
import { RedisConnection } from '@sidecar/providers/redis/client/redisConnection';
import { replyText } from '@sidecar/providers/redis/client/redisReplies';
import {
  RD_SERVER_NAMES,
  type RdFixtureServer,
  rdEndpoint,
  redisFixtureUp
} from '@tests/helpers/servers/redisFixture';

/**
 * Monghoul's glob against the server's own `SCAN MATCH`: for each pattern, the keys the server
 * keeps are the keys `globMatches` keeps. The fixture servers all have the fix, so `matchIsLinear`
 * reads their HELLO as linear.
 */

const up = await redisFixtureUp();
const DB = 9;
const PREFIX = 'rdmatch:';
const KEYS = [
  'user:1',
  'user:12',
  'User:1',
  'app:cart:9',
  'app:carts',
  'hello',
  'hallo',
  'hillo',
  'a*b',
  'a\\b',
  'k]',
  'kb',
  'aaaaaaaab',
  'café',
  '!',
  'Z',
  'ÿ',
  ''
];
const PATTERNS = [
  'user:*',
  '*:cart:*',
  'h?llo',
  'h[ae]llo',
  'h[^e]llo',
  'k[a-c]',
  'k[c-a]',
  'k[\\]]',
  'a\\*b',
  'a\\\\b',
  '*a*a*b',
  '**',
  'caf?',
  'caf*',
  'k[ab',
  // Bytes over 0x7f in a class range are signed on the server.
  '*[A-é]*',
  '*[^a-é]*'
];

const opened: RedisConnection[] = [];
afterAll(async () => {
  for (const connection of opened) {
    await connection.call(['FLUSHDB']).catch(() => undefined);
    connection.close();
  }
});

async function admin(server: RdFixtureServer): Promise<RedisConnection> {
  const connection = await RedisConnection.open(rdEndpoint(server, 'admin'), {
    connectTimeoutMs: 5000,
    clientName: 'monghoul-test'
  });
  await connection.call(['SELECT', String(DB)]);
  opened.push(connection);
  return connection;
}

/** Every key of the database that `pattern` keeps, by a whole SCAN with MATCH. */
async function serverKeeps(connection: RedisConnection, pattern: string): Promise<string[]> {
  const out: string[] = [];
  let cursor = '0';
  do {
    const batch = batchOf(
      await connection.call(['SCAN', cursor, 'MATCH', `${PREFIX}${pattern}`, 'COUNT', '1000'])
    );
    cursor = batch.cursor;
    for (const key of batch.keys) out.push(Buffer.from(key).toString('utf8'));
  } while (cursor !== '0');
  return out.map((key) => key.slice(PREFIX.length)).sort();
}

describe.skipIf(!up)('globMatches against SCAN MATCH', () => {
  for (const server of RD_SERVER_NAMES) {
    it(`${server}: every pattern keeps the keys the server keeps, and HELLO reads linear`, async () => {
      const connection = await admin(server);
      await connection.call(['FLUSHDB']);
      for (const key of KEYS) await connection.call(['SET', `${PREFIX}${key}`, '1']);
      expect(matchIsLinear(connection.hello)).toBe(true);
      for (const pattern of PATTERNS) {
        const parts = globParts(`${PREFIX}${pattern}`);
        const ours = KEYS.filter((key) =>
          globMatches(parts, new TextEncoder().encode(`${PREFIX}${key}`))
        ).sort();
        expect({ pattern, keys: ours }).toEqual({
          pattern,
          keys: await serverKeeps(connection, pattern)
        });
      }
      expect(replyText(await connection.call(['DBSIZE']))).toBe(String(KEYS.length));
    });
  }
});
