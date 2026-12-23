import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { RedisChangePlan } from '@shared/providers/redis/redisChangePlans';
import { redisCheckDraftText, redisWrittenKeys } from '@shared/providers/redis/redisCheckDraft';
import type { RedisKeyPlan, RedisPlan } from '@shared/providers/redis/redisKeyPlans';
import type { RedisProfileInput } from '@shared/providers/redis/redisProfile';
import { tokenizeRedisText } from '@shared/providers/redis/redisTokens';
import { RedisConnection } from '@sidecar/providers/redis/client/redisConnection';
import { type RedisReply, replyText } from '@sidecar/providers/redis/client/redisReplies';
import { LATE_CONFLICT_TEXT } from '@sidecar/providers/redis/run/redisConsoleRun';
import { READ_ONLY_TEXT } from '@sidecar/providers/sql/writes/sqlWriteRules';
import { createWriteReceipts } from '@sidecar/providers/writes/providerWriteReceiptsModel';
import { rejection } from '@tests/helpers/rejection';
import {
  RD_FIXTURE_USERS,
  RD_SERVER_NAMES,
  RD_SERVERS,
  type RdFixtureServer,
  rdEndpoint,
  rdFixtureHost,
  redisFixtureUp
} from '@tests/helpers/servers/redisFixture';
import { type RedisLossyProxy, startRedisProxy } from '@tests/helpers/servers/redisLossyProxy';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import type { TRPCError } from '@trpc/server';

/**
 * Write safety on each fixture server: a read-only profile refuses every write with no connection
 * opened, the server's NOPERM shows as it is, write protection sends no write before its token, a
 * lost reply is an unknown outcome that is never sent again, and the writes commit on RESP2 too. A
 * loopback proxy counts the connections and the commands, loses a reply, refuses HELLO, or holds a
 * block until a second client wrote the key (the late conflict). Every key lives in database 10
 * under its own prefix and goes after each case.
 */

const up = await redisFixtureUp();
const host = up ? rdFixtureHost() : '127.0.0.1';
const DB = 10;

let app: TestApp;
const opened: RedisConnection[] = [];
const proxies: RedisLossyProxy[] = [];
beforeEach(async () => {
  app = await createTestApp(`rd-safety-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(async () => {
  await app.runtime.redisConnections.closeAll();
  app.cleanup();
  for (const proxy of proxies.splice(0)) await proxy.close();
});
afterAll(() => {
  for (const connection of opened) connection.close();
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

const text = (reply: RedisReply) => (reply.kind === 'null' ? null : replyText(reply));
const b64 = (value: string) => Buffer.from(value).toString('base64');
const reasonOf = (error: TRPCError) => (error.cause as { reason?: string } | undefined)?.reason;

async function proxyOf(
  server: RdFixtureServer,
  mode: 'pass' | 'lose-reply' | 'resp2' | 'hold',
  match?: RegExp
) {
  const proxy = await startRedisProxy(
    { host, port: RD_SERVERS[server].port },
    { mode, ...(match ? (mode === 'hold' ? { hold: match } : { lose: match }) : {}) }
  );
  proxies.push(proxy);
  return proxy;
}

function profile(
  port: number,
  options: { user?: 'admin' | 'readonly'; readOnly?: boolean; protect?: boolean; on?: string } = {}
): RedisProfileInput {
  const user = RD_FIXTURE_USERS[options.user ?? 'admin'];
  return {
    providerId: 'redis',
    name: `Safety ${Math.random().toString(36).slice(2, 8)}`,
    color: null,
    storeResultDocs: null,
    writeProtection: { enabled: options.protect === true },
    savePassword: true,
    config: {
      version: 1,
      host: options.on ?? host,
      port,
      database: 0,
      username: user.user,
      tls: { mode: 'disable' },
      connectTimeoutMs: 5000,
      queryTimeoutMs: 30_000,
      accessMode: options.readOnly ? 'read-only' : 'read-write',
      keySeparator: ':',
      scanCount: 500,
      databaseFilter: 'with-keys'
    },
    secrets: {
      password: { action: 'set', value: user.password, persist: true },
      sshPassword: { action: 'keep' }
    }
  };
}

/** A console and a key browser on database 10 of one profile. */
async function tabsOf(input: RedisProfileInput) {
  const { id } = await app.caller.providerProfiles.create({ profile: input });
  const { tab } = await app.caller.redisTabs.openConsole({ connectionId: id, database: DB });
  const { tab: keys } = await app.caller.redisTabs.open({ connectionId: id, database: DB });
  let revision = 1;
  let saved = '';
  const save = async (value: string) => {
    if (value === saved) return;
    const answer = await app.caller.redisTabs.saveConsole({
      tabId: tab.id,
      expectedRequestRevision: revision,
      text: value
    });
    revision = answer.requestRevision;
    saved = value;
  };
  const place = (value: string) => ({
    tabId: tab.id,
    expectedRequestRevision: revision,
    selectionStart: 0,
    selectionEnd: value.length,
    cursorOffset: value.length
  });
  return {
    /** The console's ID and its saved revision, for a second app on the same store. */
    consoleId: tab.id,
    revision: () => revision,
    async run(value: string, operationId = app.runtime.queryRunCoordinator.newOperationId()) {
      await save(value);
      return app.caller.redisTabs.execute({ ...place(value), operationId });
    },
    apply: (
      plan: RedisPlan,
      operationId = app.runtime.queryRunCoordinator.newOperationId(),
      writeReviewToken?: string
    ) =>
      app.caller.redisTabs.applyPlan({
        tabId: keys.id,
        plan,
        operationId,
        ...(writeReviewToken === undefined ? {} : { writeReviewToken })
      }),
    prepare: (plan: RedisKeyPlan) => app.caller.redisTabs.prepareApply({ tabId: keys.id, plan })
  };
}

describe.skipIf(!up)('write safety on each fixture server', () => {
  for (const server of RD_SERVER_NAMES) {
    describe(server, () => {
      let raw: RedisConnection;
      let prefix: string;
      const key = (name: string) => `${prefix}${name}`;
      beforeAll(async () => {
        raw = await admin(server);
        expect(text(await raw.call(['DBSIZE']))).toBe('0');
      });
      beforeEach(() => {
        prefix = `sq04:${Math.random().toString(36).slice(2, 8)}:`;
      });
      afterEach(async () => {
        const page = await raw.call(['SCAN', '0', 'MATCH', `${prefix}*`, 'COUNT', '1000']);
        const keys =
          page.kind === 'array' && page.items[1]?.kind === 'array' ? page.items[1].items : [];
        const names = keys.map((one) => text(one) ?? '');
        if (names.length > 0) await raw.call(['UNLINK', ...names]);
      });
      afterAll(async () => {
        expect(text(await raw.call(['DBSIZE']))).toBe('0');
      });

      it('a read-only profile refuses every write and opens no connection', async () => {
        const proxy = await proxyOf(server, 'pass');
        const t = await tabsOf(profile(proxy.port, { readOnly: true, on: '127.0.0.1' }));
        for (const write of [
          `SET ${key('a')} v`,
          `DEL ${key('a')}`,
          `MULTI\nSET ${key('a')} v\nEXEC`
        ]) {
          const answer = await t.run(write).catch((error: unknown) => error);
          expect(JSON.stringify(answer)).toContain(READ_ONLY_TEXT);
        }
        const plan: RedisKeyPlan = { key: b64(key('a')), expect: 'string', type: 'delete' };
        expect((await t.apply(plan)).state).toBe('refused');
        expect(proxy.connections()).toBe(0);
        expect(text(await raw.call(['EXISTS', key('a')]))).toBe('0');
      });

      it("the server's NOPERM shows as it is, and nothing changed", async () => {
        const t = await tabsOf(profile(RD_SERVERS[server].port, { user: 'readonly' }));
        const answer = await t.run(`SET ${key('n')} v`);
        expect(answer.status).toBe('error');
        expect(answer.result.error?.message).toMatch(/^NOPERM/);
        // The SET went out and the server refused it.
        expect(app.runtime.writeReceipts.get(answer.operationId)?.phase).toBe('rolled-back');
        expect(text(await raw.call(['EXISTS', key('n')]))).toBe('0');
      });

      it('write protection sends no write before its token', async () => {
        const proxy = await proxyOf(server, 'pass');
        const t = await tabsOf(profile(proxy.port, { protect: true, on: '127.0.0.1' }));
        const bare = await rejection<TRPCError>(t.run(`SET ${key('p')} v`));
        expect(reasonOf(bare)).toBe('write-review-required');
        await raw.call(['SET', key('q'), 'v']);
        const plan: RedisKeyPlan = { key: b64(key('q')), expect: 'string', type: 'delete' };
        expect(reasonOf(await rejection<TRPCError>(t.apply(plan)))).toBe('write-review-required');
        for (const write of ['SET', 'MULTI', 'EXEC', 'UNLINK']) {
          expect(proxy.commands).not.toContain(write);
        }
        expect(text(await raw.call(['EXISTS', key('p')]))).toBe('0');
        expect(text(await raw.call(['EXISTS', key('q')]))).toBe('1');
      });

      it('a lost console reply is unknown, ran once, and is never sent again', async () => {
        const proxy = await proxyOf(server, 'lose-reply', /\r\nINCR\r\n/);
        const t = await tabsOf(profile(proxy.port, { on: '127.0.0.1' }));
        const operationId = app.runtime.queryRunCoordinator.newOperationId();
        const first = await t.run(`INCR ${key('n')}`, operationId);
        expect(first.status).toBe('unknown');
        expect(first.result.error?.code).toBe('WRITE_OUTCOME_UNKNOWN');
        expect(app.runtime.writeReceipts.get(operationId)?.phase).toBe('unknown');
        // The write ran: the reply was lost, not the command.
        expect(text(await raw.call(['GET', key('n')]))).toBe('1');
        const again = await t.run(`INCR ${key('n')}`, operationId);
        expect(again.status).toBe('unknown');
        expect(proxy.commands.filter((name) => name === 'INCR')).toHaveLength(1);
        expect(text(await raw.call(['GET', key('n')]))).toBe('1');
        // The read draft shows that the write landed.
        const draft = redisCheckDraftText(redisWrittenKeys(`INCR ${key('n')}`));
        const replies: (string | null)[] = [];
        for (const line of tokenizeRedisText(draft)) {
          if (line.ok && line.args.length > 0) replies.push(text(await raw.call(line.args)));
        }
        expect(replies).toEqual(['string', '-1', '1']);
      });

      it("the key browser shows the server's NOPERM, and nothing changed", async () => {
        const t = await tabsOf(profile(RD_SERVERS[server].port, { user: 'readonly' }));
        await raw.call(['SET', key('r'), 'v']);
        const answer = await t.apply({
          key: b64(key('r')),
          expect: 'string',
          type: 'expire',
          seconds: '60'
        });
        expect(answer.message).toMatch(/NOPERM/);
        expect(answer.state).not.toBe('committed');
        expect(text(await raw.call(['TTL', key('r')]))).toBe('-1');
      });

      it("a key action's lost reply is unknown, and the same ID sends nothing", async () => {
        const proxy = await proxyOf(server, 'lose-reply', /\r\nEXPIRE\r\n/);
        const t = await tabsOf(profile(proxy.port, { on: '127.0.0.1' }));
        await raw.call(['SET', key('e'), 'v']);
        const plan: RedisKeyPlan = {
          key: b64(key('e')),
          expect: 'string',
          type: 'expire',
          seconds: '600'
        };
        const operationId = app.runtime.queryRunCoordinator.newOperationId();
        expect((await t.apply(plan, operationId)).state).toBe('unknown');
        expect(Number(text(await raw.call(['TTL', key('e')])))).toBeGreaterThan(500);
        expect((await t.apply(plan, operationId)).state).toBe('unknown');
        expect(proxy.commands.filter((name) => name === 'EXPIRE')).toHaveLength(1);
      });

      it('a restart while a console write waits leaves it unknown, and the next app sends nothing', async () => {
        // The INCR waits at the proxy, so the write's receipt is `executing` when the app stops.
        const proxy = await proxyOf(server, 'hold', /\r\nINCR\r\n/);
        const t = await tabsOf(profile(proxy.port, { on: '127.0.0.1' }));
        const operationId = app.runtime.queryRunCoordinator.newOperationId();
        const waiting = t.run(`INCR ${key('n')}`, operationId).catch((error: unknown) => error);
        for (let wait = 0; proxy.held() === 0 && wait < 500; wait++) await Bun.sleep(10);
        expect(proxy.held()).toBe(1);
        expect(app.runtime.writeReceipts.get(operationId)?.phase).toBe('executing');

        // A second app on the same store runs the startup steps of `app.ts`.
        const next = await createTestApp(`rd-restart-${Math.random().toString(36).slice(2, 8)}`, {
          storePath: app.dbPath
        });
        try {
          const receipts = createWriteReceipts(next.db);
          next.mcpModels.workspaceModel.providerTabRuns.bindWriteReceipts(receipts);
          next.mcpModels.workspaceModel.redisTabRuns.bindWriteReceipts(receipts);
          await next.mcpModels.workspaceModel.clearStaleExecutingFlags();
          // The write may have run: unknown, never sent again.
          expect(receipts.get(operationId)?.phase).toBe('unknown');
          const text = `INCR ${key('n')}`;
          const again = await next.caller.redisTabs.execute({
            tabId: t.consoleId,
            expectedRequestRevision: t.revision(),
            selectionStart: 0,
            selectionEnd: text.length,
            cursorOffset: text.length,
            operationId
          });
          expect(again.status).toBe('unknown');
        } finally {
          await next.runtime.redisConnections.closeAll();
          next.cleanup();
        }
        // Only the first app's INCR reached the proxy, and the proxy never sent it on.
        expect(proxy.commands.filter((name) => name === 'INCR')).toHaveLength(1);
        await proxy.close();
        await waiting;
        expect(text(await raw.call(['GET', key('n')]))).toBeNull();
      });

      it('the late conflict: a write after the check makes EXEC null, rolled back', async () => {
        // The block waits at the proxy after the check passed, so a second client writes the key
        // between the compare and EXEC: WATCH makes EXEC answer null.
        const proxy = await proxyOf(server, 'hold', /\r\nMULTI\r\n/);
        const t = await tabsOf(profile(proxy.port, { on: '127.0.0.1' }));
        await raw.call(['HSET', key('h'), 'a', '1']);
        const plan: RedisChangePlan = {
          key: b64(key('h')),
          expect: 'hash',
          type: 'hash',
          fields: [{ field: b64('a'), before: b64('1'), after: b64('2') }]
        };
        const applying = t.apply(plan);
        for (let wait = 0; proxy.held() === 0 && wait < 500; wait++) await Bun.sleep(10);
        expect(proxy.held()).toBe(1);
        await raw.call(['HSET', key('h'), 'a', '9']);
        proxy.release();
        const answer = await applying;
        expect(answer).toMatchObject({ state: 'conflict', message: LATE_CONFLICT_TEXT });
        expect(app.runtime.writeReceipts.get(answer.operationId as string)?.phase).toBe(
          'rolled-back'
        );
        expect(text(await raw.call(['HGET', key('h'), 'a']))).toBe('9');
      });

      it("on RESP2: the inspector's plans compare their values and commit", async () => {
        const proxy = await proxyOf(server, 'resp2');
        const t = await tabsOf(profile(proxy.port, { on: '127.0.0.1' }));
        await raw.call(['HSET', key('h'), 'a', '1']);
        await raw.call(['ZADD', key('z'), '1.5', 'm']);
        await raw.call(['XADD', key('x'), '1-0', 'f', 'v']);
        await raw.call(['XADD', key('x'), '2-0', 'g', 'w']);
        const plans: RedisChangePlan[] = [
          {
            key: b64(key('h')),
            expect: 'hash',
            type: 'hash',
            fields: [{ field: b64('a'), before: b64('1'), after: b64('2') }]
          },
          {
            key: b64(key('z')),
            expect: 'zset',
            type: 'zset',
            members: [{ member: b64('m'), before: '1.5', after: '2' }]
          },
          {
            key: b64(key('x')),
            expect: 'stream',
            type: 'stream',
            add: [],
            del: [{ id: '1-0', before: [] }]
          }
        ];
        for (const plan of plans) expect((await t.apply(plan)).state).toBe('committed');
        expect(text(await raw.call(['HGET', key('h'), 'a']))).toBe('2');
        expect(text(await raw.call(['ZSCORE', key('z'), 'm']))).toBe('2');
        expect(text(await raw.call(['XLEN', key('x')]))).toBe('1');
        // A score the server sends as 2 is not the 2.0 the plan holds.
        const stale = await t.apply({
          key: b64(key('z')),
          expect: 'zset',
          type: 'zset',
          members: [{ member: b64('m'), before: '2.0', after: '3' }]
        });
        expect(stale.state).toBe('conflict');
        expect(proxy.commands).toContain('AUTH');
      });

      it("on RESP2: a 0 is the server's count, and the plans commit", async () => {
        const proxy = await proxyOf(server, 'resp2');
        const t = await tabsOf(profile(proxy.port, { on: '127.0.0.1' }));
        expect((await t.run(`HSET ${key('h')} f v`)).result.reply).toEqual({
          kind: 'integer',
          text: '1'
        });
        expect((await t.run(`HSET ${key('h')} f w`)).result.reply).toEqual({
          kind: 'integer',
          text: '0'
        });
        expect((await t.run(`SADD ${key('s')} m`)).status).toBe('success');
        expect((await t.run(`SADD ${key('s')} m`)).result.reply).toEqual({
          kind: 'integer',
          text: '0'
        });
        const expire: RedisKeyPlan = {
          key: b64(key('h')),
          expect: 'hash',
          type: 'expire',
          seconds: '600'
        };
        expect((await t.apply(expire)).state).toBe('committed');
        const create: RedisKeyPlan = {
          key: b64(key('z')),
          expect: 'zset',
          type: 'create',
          seconds: '600',
          content: { kind: 'zset', member: b64('m'), score: '1.5' }
        };
        expect((await t.apply(create)).state).toBe('committed');
        expect(text(await raw.call(['ZSCORE', key('z'), 'm']))).toBe('1.5');
        expect(proxy.commands).toContain('AUTH');
        // The exact integer past 2^53, and an infinite score, as text.
        await t.run(`SET ${key('c')} 9007199254740992`);
        expect((await t.run(`INCRBY ${key('c')} 1`)).result.reply).toEqual({
          kind: 'integer',
          text: '9007199254740993'
        });
        await t.run(`ZADD ${key('i')} inf m`);
        expect((await t.run(`ZINCRBY ${key('i')} 1 m`)).result.reply).toMatchObject({
          bytes: { base64: b64('inf') }
        });
        // Persist, Rename and Delete with its review commit on RESP2 too.
        const at = { key: b64(key('h')), expect: 'hash' };
        expect((await t.apply({ ...at, type: 'persist' })).state).toBe('committed');
        expect(
          (await t.apply({ ...at, type: 'rename', to: b64(key('h2')), replace: false })).state
        ).toBe('committed');
        const del: RedisKeyPlan = { key: b64(key('h2')), expect: 'hash', type: 'delete' };
        const review = await t.prepare(del);
        expect(
          (await t.apply(del, app.runtime.queryRunCoordinator.newOperationId(), review.token)).state
        ).toBe('committed');
        expect(text(await raw.call(['EXISTS', key('h2')]))).toBe('0');
      });
    });
  }
});
