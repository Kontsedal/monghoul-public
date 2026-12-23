import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { RedisProfileInput } from '@shared/providers/redis/redisProfile';
import { RedisConnection } from '@sidecar/providers/redis/client/redisConnection';
import { type RedisReply, replyText } from '@sidecar/providers/redis/client/redisReplies';
import { REDIS_UNKNOWN_TEXT } from '@sidecar/providers/redis/run/redisReceiptResult';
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

/**
 * On each fixture server: a profile's edit, its delete and the app's shutdown close the sockets of
 * its connections, through the real profile service and the runtime's dispose. One console holds
 * an `XREAD BLOCK` (a read) and one a `BLPOP` (a blocking write) on the server, and a third
 * console's `SET` waits in a proxy, so a write is in flight. `CLIENT LIST` on a direct admin
 * connection then shows which of the proxy's clients are left.
 *
 * - A delete and the shutdown close every socket at once and send no `CLIENT UNBLOCK` or `CLIENT
 *   KILL`. The sent writes are unknown.
 * - An edit is not "at once" for a write that went out, by design: the edit stops the read with
 *   the profile-changed reason (an unblock and a kill), and a sent write is stopped only on
 *   request, so it runs to its answer or its time limit and its outcome stays known
 *   (`setStopOnRequestOnly`). The old generation closes when its last lease returns
 *   (`redisConnections.ts`).
 *
 * Every key lives in database 7 under `kr46:` and goes after each case.
 */

const up = await redisFixtureUp();
const host = up ? rdFixtureHost() : '127.0.0.1';
const DB = 7;
/** The longest time from the action to the last socket gone: "at once". */
const AT_ONCE_MS = 1000;

let app: TestApp;
const opened: RedisConnection[] = [];
const proxies: RedisLossyProxy[] = [];
beforeEach(async () => {
  app = await createTestApp(`rd-kr46-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(async () => {
  await app.runtime.redisConnections.closeAll();
  await app.cleanup();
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

/** The clients the server lists now: each ID with its name. */
async function listed(raw: RedisConnection): Promise<Map<string, string>> {
  const clients = new Map<string, string>();
  for (const line of replyText(await raw.call(['CLIENT', 'LIST'])).split('\n')) {
    const id = /(?:^| )id=(\d+)/.exec(line)?.[1];
    if (id !== undefined) clients.set(id, /(?:^| )name=(\S*)/.exec(line)?.[1] ?? '');
  }
  return clients;
}

/** Waits until `done` holds, for at most five seconds, and answers the time it took. */
async function until(done: () => Promise<boolean>): Promise<number> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < 5000) {
    if (await done()) return Date.now() - startedAt;
    await Bun.sleep(10);
  }
  expect(await done()).toBe(true);
  return Date.now() - startedAt;
}

function profile(port: number): RedisProfileInput {
  const user = RD_FIXTURE_USERS.admin;
  return {
    providerId: 'redis',
    name: `Profile close ${Math.random().toString(36).slice(2, 8)}`,
    color: null,
    storeResultDocs: null,
    writeProtection: { enabled: false },
    savePassword: true,
    config: {
      version: 1,
      host: '127.0.0.1',
      port,
      database: 0,
      username: user.user,
      tls: { mode: 'disable' },
      connectTimeoutMs: 5000,
      queryTimeoutMs: 30_000,
      accessMode: 'read-write',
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

/** A console tab on database 7 of the profile. */
async function consoleOf(connectionId: string) {
  const { tab } = await app.caller.redisTabs.openConsole({ connectionId, database: DB });
  let revision = 1;
  return {
    async run(value: string, operationId = app.runtime.queryRunCoordinator.newOperationId()) {
      const saved = await app.caller.redisTabs.saveConsole({
        tabId: tab.id,
        expectedRequestRevision: revision,
        text: value
      });
      revision = saved.requestRevision;
      return app.caller.redisTabs.execute({
        tabId: tab.id,
        expectedRequestRevision: revision,
        selectionStart: 0,
        selectionEnd: value.length,
        cursorOffset: value.length,
        operationId
      });
    }
  };
}

describe.skipIf(!up)('a profile edit, delete and shutdown close its sockets', () => {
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
        prefix = `kr46:${Math.random().toString(36).slice(2, 8)}:`;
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

      /**
       * A saved profile through a proxy that holds each `SET`, a key browser and three consoles:
       * a held `XREAD BLOCK`, a held `BLPOP` and a `SET` that waits in the proxy. It answers when
       * the server lists the three runs' clients and the browse connection.
       */
      async function heldRuns() {
        const proxy = await startRedisProxy(
          { host, port: RD_SERVERS[server].port },
          { mode: 'hold', hold: /\r\nSET\r\n/ }
        );
        proxies.push(proxy);
        const input = profile(proxy.port);
        const { id } = await app.caller.providerProfiles.create({ profile: input });
        await app.caller.redisTabs.open({ connectionId: id, database: DB });
        const ops = {
          read: app.runtime.queryRunCoordinator.newOperationId(),
          blpop: app.runtime.queryRunCoordinator.newOperationId(),
          set: app.runtime.queryRunCoordinator.newOperationId()
        };
        const runs = {
          read: (await consoleOf(id)).run(`XREAD BLOCK 0 STREAMS ${key('s')} $`, ops.read),
          blpop: (await consoleOf(id)).run(`BLPOP ${key('q')} 0`, ops.blpop),
          set: (await consoleOf(id)).run(`SET ${key('w')} v`, ops.set)
        };
        /** The names of the proxy's clients that the server lists now. */
        const ours = async () => {
          const clients = await listed(raw);
          return proxy.clientIds.flatMap((one) => {
            const name = clients.get(one);
            return name === undefined ? [] : [name];
          });
        };
        await until(async () => {
          const names = await ours();
          return (
            proxy.held() === 1 &&
            Object.values(ops).every((op) => names.includes(`monghoul-run-${op}`)) &&
            names.includes('monghoul-browse')
          );
        });
        const clientCommands = () => proxy.commands.filter((name) => name === 'CLIENT').length;
        return { proxy, id, input, ops, runs, ours, clientCommands };
      }

      it('a delete closes every socket at once and sends no kill', async () => {
        const held = await heldRuns();
        const before = held.clientCommands();
        const deleting = app.caller.providerProfiles.delete({
          connectionId: held.id,
          favorites: 'keep'
        });
        const tookMs = await until(async () => (await held.ours()).length === 0);
        await deleting;
        expect(tookMs).toBeLessThan(AT_ONCE_MS);
        expect(held.proxy.open()).toBe(0);
        // No CLIENT UNBLOCK and no CLIENT KILL: the sockets closed with no wait for a kill.
        expect(held.clientCommands()).toBe(before);
        const read = await held.runs.read;
        expect(read.status).toBe('cancelled');
        expect(read.result.cancellation).toEqual({
          reason: 'closed',
          confirmation: 'client-disconnected'
        });
        // The writes went out with no reply after them: unknown, never sent again.
        for (const op of ['blpop', 'set'] as const) {
          const answer = await held.runs[op];
          expect(answer.status).toBe('unknown');
          expect(answer.result.error?.message).toBe(REDIS_UNKNOWN_TEXT);
          expect(app.runtime.writeReceipts.get(held.ops[op])?.phase).toBe('unknown');
        }
        expect(held.proxy.commands.filter((name) => name === 'SET')).toHaveLength(1);
        expect(text(await raw.call(['EXISTS', key('w')]))).toBe('0');
      });

      it('an edit stops the read; the old generation closes when the sent writes answer', async () => {
        const held = await heldRuns();
        const before = held.clientCommands();
        const old = [...held.proxy.clientIds];
        const view = await app.caller.providerProfiles.get({ connectionId: held.id });
        const { input } = held;
        const startedAt = Date.now();
        await app.caller.providerProfiles.update({
          connectionId: held.id,
          expectedConfigRevision: view.configRevision,
          profile: {
            ...input,
            config: { ...input.config, connectTimeoutMs: 6000 },
            secrets: { password: { action: 'keep' }, sshPassword: { action: 'keep' } }
          }
        });
        // The read stops with the edit's reason: the edit's Stop unblocks and kills its client.
        const read = await held.runs.read;
        expect(read.status).toBe('cancelled');
        expect(read.result.cancellation).toEqual({
          reason: 'profile-change',
          confirmation: 'server-confirmed'
        });
        await until(async () => !(await held.ours()).includes(`monghoul-run-${held.ops.read}`));
        expect(Date.now() - startedAt).toBeLessThan(AT_ONCE_MS);
        expect(held.clientCommands()).toBeGreaterThan(before);
        // A sent write stops only on request (by design): its client and the browse connection
        // stay until it answers.
        await Bun.sleep(300);
        const during = await held.ours();
        expect(during).toContain(`monghoul-run-${held.ops.blpop}`);
        expect(during).toContain(`monghoul-run-${held.ops.set}`);
        expect(during).toContain('monghoul-browse');
        await raw.call(['RPUSH', key('q'), 'x']);
        held.proxy.release();
        for (const op of ['blpop', 'set'] as const) {
          const answer = await held.runs[op];
          expect(answer.status).toBe('success');
          expect(answer.result.writeOutcome).toBe('committed');
          expect(app.runtime.writeReceipts.get(held.ops[op])?.phase).toBe('committed');
        }
        const answeredAt = Date.now();
        await until(async () => {
          const clients = await listed(raw);
          return old.every((one) => !clients.has(one));
        });
        expect(Date.now() - answeredAt).toBeLessThan(AT_ONCE_MS);
        expect(text(await raw.call(['GET', key('w')]))).toBe('v');
        expect(text(await raw.call(['EXISTS', key('q')]))).toBe('0');
        // The new revision opens a new generation with new clients.
        expect((await (await consoleOf(held.id)).run('PING')).status).toBe('success');
        expect(held.proxy.clientIds.length).toBeGreaterThan(old.length);
      });

      it('the shutdown closes every socket at once and sends no kill', async () => {
        const held = await heldRuns();
        const before = held.clientCommands();
        const startedAt = Date.now();
        await app.runtime.dispose();
        const tookMs = await until(async () => (await held.ours()).length === 0);
        expect(Date.now() - startedAt).toBeLessThan(AT_ONCE_MS);
        expect(tookMs).toBeLessThan(AT_ONCE_MS);
        expect(held.proxy.open()).toBe(0);
        expect(held.clientCommands()).toBe(before);
        const read = await held.runs.read;
        expect(read.status).toBe('cancelled');
        expect(read.result.cancellation).toEqual({
          reason: 'closed',
          confirmation: 'client-disconnected'
        });
        for (const op of ['blpop', 'set'] as const) {
          const answer = await held.runs[op];
          expect(answer.status).toBe('unknown');
          expect(answer.result.error?.message).toBe(REDIS_UNKNOWN_TEXT);
        }
        expect(held.proxy.commands.filter((name) => name === 'SET')).toHaveLength(1);
        expect(text(await raw.call(['EXISTS', key('w')]))).toBe('0');
      });
    });
  }
});
