import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  RedisConnection,
  type RedisEndpoint
} from '@sidecar/providers/redis/client/redisConnection';
import {
  RedisConnectionError,
  RedisServerError
} from '@sidecar/providers/redis/client/redisErrors';
import { type RedisReply, replyText } from '@sidecar/providers/redis/client/redisReplies';
import { rejection } from '@tests/helpers/rejection';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { freePort, PrivateContainers, waitUntil } from '@tests/helpers/servers/privateContainers';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import {
  checkRedisDemo,
  REDIS_DEMO_ENDPOINT,
  REDIS_DEMO_KEYS,
  seedRedisDemo
} from '../../../../scripts/lib/demoSeeds/redisDemo';

/**
 * The Redis demo seed on a real server. The test starts a container of its own from the compose
 * service's image and arguments, on a free port, and removes it after: the demo set the user runs
 * (`monghoul-*-demo`) is never in reach. On it the seed runs twice and the check passes, the counts
 * are the seed's, the reader may read and not write, and a login with no user is refused. A deleted
 * key and a stray database each fail the check.
 */

const ROOT = REPO_ROOT;

const dockerUp = (() => {
  try {
    execFileSync('docker', ['info'], { timeout: 20_000, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
if (!dockerUp && process.env['MONGHOUL_RD_REQUIRED'] === '1') {
  throw new Error('The Redis demo test needs Docker, and MONGHOUL_RD_REQUIRED is set.');
}

/** The compose service's image and its command, read from the file, so the test runs the same. */
function composeService(): { image: string; command: string[] } {
  const text = readFileSync(join(ROOT, 'docker/docker-compose.demo.yml'), 'utf8');
  const block = text.slice(text.indexOf('  redis-demo:'), text.indexOf('\nnetworks:'));
  const image = /image: (\S+)/.exec(block)?.[1] as string;
  const lines = block.slice(block.indexOf('command:')).split('\n').slice(1);
  const command: string[] = [];
  for (const line of lines) {
    const item = /^ {6}- (.*)$/.exec(line);
    if (!item) break;
    command.push((item[1] as string).replace(/^"(.*)"$/, '$1'));
  }
  return { image, command };
}

const containers = new PrivateContainers();
let endpoint: RedisEndpoint;

/** One command as `user` (the admin by default) in `database`. */
async function call(
  args: string[],
  database = 0,
  user: Pick<RedisEndpoint, 'username' | 'password'> = REDIS_DEMO_ENDPOINT
): Promise<RedisReply> {
  const connection = await RedisConnection.open(
    // Only the login: the default is the demo's endpoint, whose port is not this container's.
    { ...endpoint, username: user.username, password: user.password },
    { connectTimeoutMs: 5_000 }
  );
  try {
    const [, reply] = await connection.pipeline([['SELECT', String(database)], args]);
    return reply as RedisReply;
  } finally {
    connection.close();
  }
}

const quiet = () => spyOn(console, 'log').mockImplementation(() => {});

beforeAll(async () => {
  if (!dockerUp) return;
  containers.sweepStale();
  const port = await freePort();
  const { image, command } = composeService();
  const acl = join(ROOT, 'docker/redis-demo/users.acl').replace(/\\/g, '/');
  containers.start({
    image,
    name: 'rd-demo',
    ports: { [port]: 6379 },
    tmpfs: ['/data'],
    extraArgs: ['-v', `${acl}:/demo/users.acl:ro`],
    command
  });
  endpoint = { ...REDIS_DEMO_ENDPOINT, port };
  await waitUntil(async () => {
    const reply = await call(['PING']);
    if (replyText(reply) !== 'PONG') throw new Error('not yet');
  }, 60_000);
}, 120_000);

afterAll(() => containers.removeAll());

describe.skipIf(!dockerUp)('the Redis demo seed on a private server', () => {
  it('seeds, and the check passes; a second seed gives the same keys', async () => {
    const log = quiet();
    try {
      await seedRedisDemo(endpoint);
      expect(await checkRedisDemo(endpoint)).toBe(true);
      const first = [replyText(await call(['DBSIZE'], 0)), replyText(await call(['DBSIZE'], 1))];
      expect(first).toEqual([String(REDIS_DEMO_KEYS[0]), String(REDIS_DEMO_KEYS[1])]);
      await seedRedisDemo(endpoint);
      expect([replyText(await call(['DBSIZE'], 0)), replyText(await call(['DBSIZE'], 1))]).toEqual(
        first
      );
      expect(await checkRedisDemo(endpoint)).toBe(true);
    } finally {
      log.mockRestore();
    }
  }, 120_000);

  it("holds what the guide reads: the leaderboard's top, the groups, the JSON, the TTLs", async () => {
    const top = await call(['ZREVRANGE', 'leaderboard:global', '0', '2', 'WITHSCORES']);
    // RESP3 answers [member, score] pairs.
    const flat =
      top.kind === 'array'
        ? top.items.flatMap((item) => (item.kind === 'array' ? item.items : [item]))
        : [];
    expect(flat.map(replyText)).toEqual([
      'player:1',
      '99024',
      'player:2',
      '98048',
      'player:3',
      '97072'
    ]);
    const pending = await call(['XPENDING', 'stream:orders', 'billing']);
    expect(pending.kind === 'array' ? replyText(pending.items[0] as RedisReply) : '').toBe('12');
    const json = await call(['JSON.GET', 'json:settings']);
    expect(replyText(json)).toContain('9007199254740993');
    const ttl = Number(replyText(await call(['TTL', 'cache:page:1'], 1)));
    expect(ttl).toBeGreaterThan(7_776_000 - 600);
    expect(replyText(await call(['TYPE', 'vset:products']))).toBe('vectorset');
    expect(replyText(await call(['PFCOUNT', 'hll:visitors:2026-11-01']))).toMatch(/^\d+$/);
    expect(replyText(await call(['BITCOUNT', 'bits:flags']))).toBe('5');
  });

  it('the reader reads and may not write; a login with no user is refused', async () => {
    const reader = { username: 'demo_reader', password: 'monghoul-demo-reader' };
    expect(replyText(await call(['GET', 'str:greeting'], 0, reader))).toBe('hello');
    const write = await call(['SET', 'str:greeting', 'x'], 0, reader);
    expect(write.kind).toBe('error');
    expect(replyText(write)).toStartWith('NOPERM');
    const noUser = await rejection(call(['PING'], 0, { username: null, password: null }));
    expect(noUser instanceof RedisServerError || noUser instanceof RedisConnectionError).toBe(true);
  });

  it('a deleted key and a stray database each fail the check', async () => {
    const log = quiet();
    try {
      await call(['DEL', 'leaderboard:global']);
      expect(await checkRedisDemo(endpoint)).toBe(false);
      await seedRedisDemo(endpoint);
      await call(['SET', 'stray', '1'], 5);
      expect(await checkRedisDemo(endpoint)).toBe(false);
      // The seed flushes db0 and db1 only: the stray stays until the user removes it.
      await seedRedisDemo(endpoint);
      expect(replyText(await call(['GET', 'stray'], 5))).toBe('1');
      await call(['FLUSHDB'], 5);
      expect(await checkRedisDemo(endpoint)).toBe(true);
    } finally {
      log.mockRestore();
    }
  }, 120_000);
});

/** The guide's console lines: the reads, and the lines it says the console refuses. */
function guideLines(): { reads: string[]; refused: string[] } {
  const guide = readFileSync(join(ROOT, '.wiki/guides/demo-queries-redis.md'), 'utf8');
  const section = guide.slice(guide.indexOf('## Redis demo server'));
  const fences = (part: string) =>
    [...part.matchAll(/```redis\n([\s\S]*?)```/g)].flatMap((match) =>
      (match[1] as string).split('\n').filter((line) => line.trim() !== '')
    );
  const at = section.indexOf('### What the console refuses');
  return { reads: fences(section.slice(0, at)), refused: fences(section.slice(at)) };
}

describe.skipIf(!dockerUp)('the guide runs as written', () => {
  let app: TestApp | undefined;
  afterAll(async () => {
    await app?.runtime.redisConnections.closeAll();
    app?.cleanup();
  });

  it("runs each read of the guide's console section, and the console refuses each refused line", async () => {
    const log = quiet();
    try {
      await seedRedisDemo(endpoint);
    } finally {
      log.mockRestore();
    }
    app = await createTestApp(`rd-demo-guide-${Math.random().toString(36).slice(2, 8)}`);
    const { id } = await app.caller.providerProfiles.create({
      profile: {
        providerId: 'redis',
        name: 'Demo',
        color: null,
        storeResultDocs: null,
        writeProtection: null,
        savePassword: true,
        config: {
          version: 1,
          host: '127.0.0.1',
          port: endpoint.port,
          database: 0,
          username: 'monghoul_demo',
          tls: { mode: 'disable' },
          connectTimeoutMs: 5000,
          queryTimeoutMs: 30_000,
          accessMode: 'read-write',
          keySeparator: ':',
          scanCount: 500,
          databaseFilter: 'with-keys'
        },
        secrets: {
          password: { action: 'set', value: 'monghoul-demo', persist: true },
          sshPassword: { action: 'keep' }
        }
      }
    });
    const { tab } = await app.caller.redisTabs.openConsole({ connectionId: id, database: 0 });
    let revision = 1;
    const run = async (line: string) => {
      const saved = await app?.caller.redisTabs.saveConsole({
        tabId: tab.id,
        expectedRequestRevision: revision,
        text: line
      });
      revision = (saved as { requestRevision: number }).requestRevision;
      return (app as TestApp).caller.redisTabs.execute({
        tabId: tab.id,
        expectedRequestRevision: revision,
        selectionStart: 0,
        selectionEnd: 0,
        cursorOffset: 0,
        operationId: (app as TestApp).runtime.queryRunCoordinator.newOperationId()
      });
    };
    const { reads, refused } = guideLines();
    expect(reads.length).toBeGreaterThanOrEqual(18);
    // SET runs since Redis writes, so the guide refuses FLUSHDB instead.
    expect(refused).toEqual(['KEYS *', 'SELECT 1', 'EVAL "return 1" 0', 'FLUSHDB']);
    for (const line of reads) {
      const answer = await run(line);
      expect({ line, status: answer.status, error: answer.result.error?.code }).toEqual({
        line,
        status: 'success',
        error: undefined
      });
    }
    for (const line of refused) {
      const answer = await run(line);
      expect({ line, status: answer.status }).toEqual({ line, status: 'rejected' });
    }
  }, 180_000);
});
