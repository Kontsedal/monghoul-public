import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { RedisConfig } from '@shared/providers/redis/redisConfig';
import type { RedisProfileInput } from '@shared/providers/redis/redisProfile';
import type { RedisReplyJson } from '@shared/providers/redis/redisReply';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import type { CommandRun } from '@sidecar/providers/command/commandProviders';
import { RedisConnection } from '@sidecar/providers/redis/client/redisConnection';
import { replyText } from '@sidecar/providers/redis/client/redisReplies';
import {
  RD_FIXTURE_USERS,
  RD_SERVER_NAMES,
  RD_SERVERS,
  type RdFixtureServer,
  type RdFixtureUser,
  rdFixtureHost,
  redisFixtureUp
} from '@tests/helpers/servers/redisFixture';
import { type RedisLossyProxy, startRedisProxy } from '@tests/helpers/servers/redisLossyProxy';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The console's run on each fixture server, through the app's command table and coordinator: exact
 * kinds and numbers, the table of a flat reply, the caps, the COUNT cut, the server check that
 * sends nothing, the deadline, Stop, CONFIG GET hidden, and a block. The RESP2 forms are proven on
 * scripted replies (`redisConsoleReply.unit.test.ts`), because no fixture server answers HELLO 2 alone.
 * Run with `bun run test:redis`.
 */

const up = await redisFixtureUp();
const host = up ? rdFixtureHost() : '127.0.0.1';

let app: TestApp;
const proxies: RedisLossyProxy[] = [];
beforeEach(async () => {
  app = await createTestApp(`rd-console-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(async () => {
  await app.runtime.redisConnections.closeAll();
  app.cleanup();
  for (const proxy of proxies.splice(0)) await proxy.close();
});

function profile(
  server: RdFixtureServer,
  user: RdFixtureUser = 'admin',
  over: Partial<RedisConfig> = {}
): RedisProfileInput {
  return {
    providerId: 'redis',
    name: `Console ${server} ${user}`,
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    savePassword: true,
    config: {
      version: 1,
      host,
      port: RD_SERVERS[server].port,
      database: 0,
      username: RD_FIXTURE_USERS[user].user ?? '',
      tls: { mode: 'disable' },
      connectTimeoutMs: 5000,
      queryTimeoutMs: 30_000,
      accessMode: 'read-write',
      keySeparator: ':',
      scanCount: 500,
      databaseFilter: 'with-keys',
      ...over
    },
    secrets: {
      password: { action: 'set', value: RD_FIXTURE_USERS[user].password, persist: true },
      sshPassword: { action: 'keep' }
    }
  };
}

/** An admin connection of the test's own, for INFO, CLIENT LIST and CONFIG SET. */
function admin(server: RdFixtureServer): Promise<RedisConnection> {
  return RedisConnection.open(
    {
      dialHost: host,
      port: RD_SERVERS[server].port,
      serverName: host,
      tls: null,
      username: RD_FIXTURE_USERS.admin.user,
      password: RD_FIXTURE_USERS.admin.password
    },
    { connectTimeoutMs: 5000 }
  );
}

interface Console {
  id: string;
  run(
    text: string,
    options?: { timeoutMs?: number; operationId?: string; database?: string }
  ): Promise<{ status: string; result: RedisResult }>;
}

async function consoleOf(
  server: RdFixtureServer,
  user: RdFixtureUser = 'admin',
  over: Partial<RedisConfig> = {}
): Promise<Console> {
  const { id } = await app.caller.providerProfiles.create({ profile: profile(server, user, over) });
  const run = app.commandProviders.of('redis')?.run as CommandRun;
  return {
    id,
    async run(text, options = {}) {
      const database = options.database ?? '0';
      const plan = run.plan(text, { database, caller: 'user' });
      const runProfile = await run.profile(id);
      const outcome = await run.run({
        operationId: options.operationId ?? app.runtime.queryRunCoordinator.newOperationId(),
        profile: runProfile,
        configRevision: runProfile.target.revision,
        request: { version: 1, providerId: 'redis', kind: 'command', database, text },
        origin: 'user',
        owner: { kind: 'user' },
        policy: run.policyOf(plan, 'user'),
        authorization: { kind: 'user' },
        executionOptions: { resultLimit: 1000, timeoutMs: options.timeoutMs ?? 30_000 },
        publication: 'query-result'
      });
      if (outcome.state !== 'completed') throw new Error(`refused: ${outcome.message}`);
      return { status: outcome.status, result: outcome.result };
    }
  };
}

const textOf = (reply: RedisReplyJson | undefined) =>
  reply && 'bytes' in reply ? Buffer.from(reply.bytes.base64, 'base64').toString('utf8') : null;
const runClients = async (server: RdFixtureServer) => {
  const connection = await admin(server);
  try {
    const list = replyText(await connection.call(['CLIENT', 'LIST']));
    return list.split('\n').filter((line) => /name=monghoul-run-/.test(line));
  } finally {
    connection.close();
  }
};

describe.skipIf(!up)('the console run on each fixture server', () => {
  for (const server of RD_SERVER_NAMES) {
    describe(server, () => {
      it('stores each kind with its exact text, and a table only for a flat reply', async () => {
        const redis = await consoleOf(server);
        const counter = await redis.run('GET str:counter');
        expect(textOf(counter.result.reply)).toBe('9007199254740993');
        expect(counter.result).toMatchObject({ status: 'success', command: 'GET', database: '0' });
        const score = await redis.run('ZSCORE zset:scores big');
        // The seed adds 12345678901234567, but a score is a double on the server, which sends the
        // nearest one in 17 digits; the app keeps that text exactly.
        expect(score.result.reply).toEqual({ kind: 'double', text: '12345678901234568' });
        const range = await redis.run('ZRANGE zset:scores 0 -1 WITHSCORES');
        expect(JSON.stringify(range.result.reply)).toContain('"text":"inf"');
        expect(JSON.stringify(range.result.reply)).toContain('"text":"-inf"');
        expect((await redis.run('GET so06:none')).result.reply).toEqual({ kind: 'null' });
        expect((await redis.run('EXISTS str:counter')).result.reply).toEqual({
          kind: 'integer',
          text: '1'
        });
        const small = await redis.run('LRANGE list:small 0 -1');
        expect(small.result.table?.rows).toEqual([
          ['1', 'a'],
          ['2', 'b'],
          ['3', 'c']
        ]);
        expect((await redis.run('SCAN 0')).result.table).toBeUndefined();
        const block = await redis.run('MULTI\nGET str:counter\nTYPE list:small\nEXEC');
        expect(block.result.reply).toMatchObject({ kind: 'array' });
        expect(block.result.command).toBe('MULTI');
      });

      it('caps a huge list at 10,000 items and a long value at 1 MiB, and says so', async () => {
        const redis = await consoleOf(server);
        const list = await redis.run('LRANGE list:big 0 -1');
        expect(list.result.completeness).toEqual({ complete: false, reason: 'item-limit' });
        expect(list.result.reply).toMatchObject({ cut: { kept: 10_000, total: 100_000 } });
        const value = await redis.run('GET str:big');
        expect(value.result.completeness).toEqual({ complete: false, reason: 'value-limit' });
        expect(value.result.reply).toMatchObject({ bytes: { size: 1_100_000 } });
        // Each run's own connection closed with it.
        expect(await runClients(server)).toEqual([]);
      });

      it('cuts COUNT 100000 to 5000 and says so', async () => {
        const redis = await consoleOf(server);
        // Database 1 holds 200,000 keys: a COUNT of 100000 sent would bring back far more than 10,000.
        const scan = await redis.run('SCAN 0 COUNT 100000', { database: '1' });
        expect(scan.result.notices).toContainEqual({
          code: 'count-cut',
          text: 'COUNT 100000 was cut to 5000.'
        });
        const keys = scan.result.reply?.kind === 'array' ? scan.result.reply.items[1] : undefined;
        const count = keys && 'items' in keys ? keys.items.length : 0;
        expect(count).toBeGreaterThan(0);
        expect(count).toBeLessThan(10_000);
      });

      // Redis 8 has every command the table names, so it has none to refuse.
      it.skipIf(server === 'redis8')(
        'refuses a command the server lacks before it sends it',
        async () => {
          // A proxy counts this console's commands only: the server's INFO commandstats counts every
          // client of the shared fixture.
          const proxy = await startRedisProxy({ host, port: RD_SERVERS[server].port });
          proxies.push(proxy);
          const redis = await consoleOf(server, 'admin', { host: '127.0.0.1', port: proxy.port });
          const refused = await redis.run('VCARD so06:vectors');
          expect(refused.result).toMatchObject({
            status: 'error',
            error: { code: 'STATEMENT_NOT_SUPPORTED' }
          });
          // The console reached the server to read its commands, and sent no VCARD.
          expect(proxy.connections()).toBeGreaterThan(0);
          expect(proxy.commands).not.toContain('VCARD');
        }
      );

      it('a block with no end waits only the time left of the limit, and says so', async () => {
        const redis = await consoleOf(server);
        const started = Date.now();
        const wait = await redis.run('XREAD BLOCK 0 STREAMS stream:events $', { timeoutMs: 1500 });
        expect(wait.result).toMatchObject({ status: 'success', reply: { kind: 'null' } });
        expect(wait.result.notices?.map((notice) => notice.code)).toEqual(['block-cut']);
        expect(Date.now() - started).toBeLessThan(1500);
        expect(await runClients(server)).toEqual([]);
      });

      it('Stop ends a blocked read: server-confirmed as the admin, client gone as the reader', async () => {
        for (const [user, confirmation] of [
          ['admin', 'server-confirmed'],
          ['reader', 'client-disconnected'],
          ['writer', 'client-disconnected']
        ] as const) {
          const redis = await consoleOf(server, user);
          const operationId = app.runtime.queryRunCoordinator.newOperationId();
          const running = redis.run('XREAD BLOCK 0 STREAMS stream:events $', { operationId });
          let stopped = false;
          for (let i = 0; i < 100 && !stopped; i++) {
            await Bun.sleep(20);
            // Stop once the server holds the XREAD itself; a Stop before the send is not-dispatched.
            if ((await runClients(server)).some((line) => /cmd=xread/.test(line))) {
              stopped = app.runtime.queryRunCoordinator.stop(operationId);
            }
          }
          expect(stopped).toBe(true);
          const { result } = await running;
          expect(result).toMatchObject({ status: 'cancelled', cancellation: { confirmation } });
          await Bun.sleep(50);
          expect(await runClients(server)).toEqual([]);
        }
      });

      it('hides the value of a secret configuration in CONFIG GET', async () => {
        const connection = await admin(server);
        try {
          await connection.call(['CONFIG', 'SET', 'masteruser', 'so06-secret-user']);
          const redis = await consoleOf(server);
          const config = await redis.run('CONFIG GET masteruser');
          expect(JSON.stringify(config.result)).not.toContain(
            Buffer.from('so06-secret-user').toString('base64')
          );
          expect(JSON.stringify(config.result)).not.toContain('so06-secret-user');
          expect(JSON.stringify(config.result)).toContain(
            Buffer.from('hidden by Monghoul').toString('base64')
          );
        } finally {
          await connection.call(['CONFIG', 'SET', 'masteruser', '']);
          connection.close();
        }
      });
    });
  }
});
