import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { RedisProfileInput } from '@shared/providers/redis/redisProfile';
import { RedisConnection } from '@sidecar/providers/redis/client/redisConnection';
import { type RedisReply, replyText } from '@sidecar/providers/redis/client/redisReplies';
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
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import type { TRPCError } from '@trpc/server';

/**
 * Console writes on each fixture server: a write commits and shows the server's reply, a protected
 * profile asks first, a block runs as one unit, the destructive commands need the review, and a
 * token works once for its own text. Every key lives in database 13 under its own prefix and goes
 * after each case; databases 0 and 1 hold the seed counts, and 14 and 15 belong to other tests. Run
 * with `bun run test:redis`.
 */

const up = await redisFixtureUp();
const host = up ? rdFixtureHost() : '127.0.0.1';
const DB = 13;

let app: TestApp;
const opened: RedisConnection[] = [];
beforeEach(async () => {
  app = await createTestApp(`rd-writes-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(async () => {
  await app.runtime.redisConnections.closeAll();
  app.cleanup();
});

/** A raw admin connection on database 13, for the setup and the checks. */
async function admin(server: RdFixtureServer): Promise<RedisConnection> {
  const connection = await RedisConnection.open(rdEndpoint(server, 'admin'), {
    connectTimeoutMs: 5000,
    clientName: 'monghoul-test'
  });
  await connection.call(['SELECT', String(DB)]);
  opened.push(connection);
  return connection;
}
afterAll(() => {
  for (const connection of opened) connection.close();
});

const text = (reply: RedisReply) => (reply.kind === 'null' ? null : replyText(reply));
const reasonOf = (error: TRPCError) => (error.cause as { reason?: string } | undefined)?.reason;

function profile(server: RdFixtureServer, writeProtection: boolean): RedisProfileInput {
  return {
    providerId: 'redis',
    name: `Writes ${server} ${Math.random().toString(36).slice(2, 8)}`,
    color: null,
    storeResultDocs: null,
    writeProtection: { enabled: writeProtection },
    savePassword: true,
    config: {
      version: 1,
      host,
      port: RD_SERVERS[server].port,
      database: 0,
      username: RD_FIXTURE_USERS.admin.user,
      tls: { mode: 'disable' },
      connectTimeoutMs: 5000,
      queryTimeoutMs: 30_000,
      accessMode: 'read-write',
      keySeparator: ':',
      scanCount: 500,
      databaseFilter: 'with-keys'
    },
    secrets: {
      password: { action: 'set', value: RD_FIXTURE_USERS.admin.password, persist: true },
      sshPassword: { action: 'keep' }
    }
  };
}

/** A console on database 13: each Run saves its text first and runs all of it. */
async function console13(server: RdFixtureServer, writeProtection = false) {
  const { id } = await app.caller.providerProfiles.create({
    profile: profile(server, writeProtection)
  });
  const { tab } = await app.caller.redisTabs.openConsole({ connectionId: id, database: DB });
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
    id,
    tabId: tab.id,
    async run(value: string, writeReviewToken?: string) {
      await save(value);
      return app.caller.redisTabs.execute({
        ...place(value),
        operationId: app.runtime.queryRunCoordinator.newOperationId(),
        ...(writeReviewToken === undefined ? {} : { writeReviewToken })
      });
    },
    async prepare(value: string) {
      await save(value);
      return app.caller.redisTabs.prepareWriteReview(place(value));
    }
  };
}

describe.skipIf(!up)('console writes on each fixture server', () => {
  for (const server of RD_SERVER_NAMES) {
    describe(server, () => {
      let raw: RedisConnection;
      let prefix: string;
      const key = (name: string) => `${prefix}${name}`;
      beforeAll(async () => {
        raw = await admin(server);
        // A key left by an earlier run would break another test's database list.
        expect(text(await raw.call(['DBSIZE']))).toBe('0');
      });
      beforeEach(() => {
        prefix = `sq01:${Math.random().toString(36).slice(2, 8)}:`;
      });
      afterEach(async () => {
        const left: string[] = [];
        let cursor = '0';
        do {
          const page = await raw.call(['SCAN', cursor, 'MATCH', `${prefix}*`, 'COUNT', '500']);
          if (page.kind !== 'array') break;
          cursor = text(page.items[0] as RedisReply) ?? '0';
          const keys = page.items[1];
          if (keys?.kind === 'array') for (const one of keys.items) left.push(text(one) ?? '');
        } while (cursor !== '0');
        if (left.length > 0) await raw.call(['UNLINK', ...left]);
      });
      afterAll(async () => {
        expect(text(await raw.call(['DBSIZE']))).toBe('0');
      });

      it("a write commits and shows the server's reply; a 0 is the server's count", async () => {
        const c = await console13(server);
        const set = await c.run(`SET ${key('s')} v1`);
        expect(set.status).toBe('success');
        expect(set.result).toMatchObject({
          writeOutcome: 'committed',
          commandClass: 'write',
          command: 'SET',
          database: String(DB),
          reply: { kind: 'simple' }
        });
        expect(app.runtime.writeReceipts.get(set.operationId)).toMatchObject({
          phase: 'committed',
          command: 'SET',
          providerId: 'redis',
          targetDatabase: String(DB)
        });
        expect(text(await raw.call(['GET', key('s')]))).toBe('v1');
        expect((await c.run(`HSET ${key('h')} f v`)).result.reply).toEqual({
          kind: 'integer',
          text: '1'
        });
        const again = await c.run(`HSET ${key('h')} f w`);
        expect(again.result.reply).toEqual({ kind: 'integer', text: '0' });
        // 0 fields added, and the value changed all the same.
        expect(text(await raw.call(['HGET', key('h'), 'f']))).toBe('w');
      });

      it('a protected profile asks first; with no token nothing is sent', async () => {
        const c = await console13(server, true);
        const bare = await rejection<TRPCError>(c.run(`SET ${key('p')} v`));
        expect([bare.code, reasonOf(bare)]).toEqual(['BAD_REQUEST', 'write-review-required']);
        expect(text(await raw.call(['EXISTS', key('p')]))).toBe('0');
        const review = await c.prepare(`SET ${key('p')} v`);
        expect(review).toMatchObject({
          command: 'SET',
          commands: 1,
          keyCount: 1,
          reasons: [],
          writeProtected: true,
          connectionName: expect.stringMatching(new RegExp(`^Writes ${server} `)),
          database: String(DB),
          text: `SET ${key('p')} v`
        });
        // A review the user declines leaves the key as it was: the token just expires.
        expect(text(await raw.call(['EXISTS', key('p')]))).toBe('0');
        const run = await c.run(`SET ${key('p')} v`, review.token);
        expect(run.result.writeOutcome).toBe('committed');
        expect(text(await raw.call(['GET', key('p')]))).toBe('v');
        // A read on a protected profile asks nothing.
        expect((await c.run(`GET ${key('p')}`)).status).toBe('success');
      });

      it('a block runs as one unit; a failed command shows each reply and the notice', async () => {
        const c = await console13(server);
        await raw.call(['SET', key('x'), 'not-a-number']);
        const block = `MULTI\nSET ${key('a')} 1\nINCR ${key('x')}\nSET ${key('b')} 2\nEXEC`;
        const run = await c.run(block);
        expect(run.result).toMatchObject({
          status: 'success',
          writeOutcome: 'committed',
          command: 'MULTI',
          reply: {
            kind: 'array',
            items: [{ kind: 'simple' }, { kind: 'error' }, { kind: 'simple' }]
          }
        });
        expect(run.result.notices?.map((notice) => notice.code)).toContain('block-failed');
        expect([
          text(await raw.call(['GET', key('a')])),
          text(await raw.call(['GET', key('b')]))
        ]).toEqual(['1', '2']);
        expect(app.runtime.writeReceipts.get(run.operationId)?.phase).toBe('committed');
        // A command with the wrong arguments breaks the block when it is queued: nothing ran.
        const aborted = await c.run(`MULTI\nSET ${key('c')} 1\nSET ${key('d')}\nEXEC`);
        expect(aborted.result).toMatchObject({ status: 'error', error: { prefix: 'ERR' } });
        expect(aborted.result.error?.message).toContain('Command 2 of the block failed');
        expect(text(await raw.call(['EXISTS', key('c')]))).toBe('0');
        expect(app.runtime.writeReceipts.get(aborted.operationId)?.phase).toBe('rolled-back');
        // A refused or a waiting command refuses the whole block before anything is sent.
        for (const bad of [
          `MULTI\nSET ${key('e')} 1\nKEYS *\nEXEC`,
          `MULTI\nSET ${key('e')} 1\nBLPOP ${key('q')} 1\nEXEC`
        ]) {
          const refused = await c.run(bad);
          expect(refused.status).toBe('rejected');
          expect(refused.result.error?.code).toBe('STATEMENT_NOT_SUPPORTED');
          expect(app.runtime.writeReceipts.get(refused.operationId)).toBeNull();
        }
        expect(text(await raw.call(['EXISTS', key('e')]))).toBe('0');
      });

      it('the destructive commands need the review; a review not run changes nothing', async () => {
        const c = await console13(server);
        await raw.call(['MSET', key('a'), '1', key('b'), '2', key('t'), '3']);
        await raw.call(['RPUSH', key('l'), '1', '2', '3']);
        await raw.call(['XADD', key('x'), '1-0', 'f', 'v']);
        await raw.call(['XADD', key('x'), '2-0', 'f', 'v']);
        const dump = await raw.send(['DUMP', key('a')]);
        if (dump.kind !== 'bulk') throw new Error('no DUMP payload');
        const payload = [...dump.bytes].map((byte) => `\\x${byte.toString(16).padStart(2, '0')}`);
        const cases: [string, string, string[]][] = [
          [`DEL ${key('a')} ${key('b')}`, 'del-many', []],
          [`RENAME ${key('a')} ${key('t')}`, 'rename-existing', []],
          [`XTRIM ${key('x')} MAXLEN 1`, 'xtrim', []],
          [`LTRIM ${key('l')} 0 0`, 'ltrim', []],
          [`RESTORE ${key('t')} 0 "${payload.join('')}" REPLACE`, 'restore-replace', []]
        ];
        for (const [command, reason] of cases) {
          const bare = await rejection<TRPCError>(c.run(command));
          expect([command, reasonOf(bare)]).toEqual([command, 'write-review-required']);
          const review = await c.prepare(command);
          expect([command, review.reasons as string[]]).toEqual([command, [reason]]);
          expect(review.reasonLabels).toHaveLength(1);
        }
        // Each one Cancel left as it was.
        expect(text(await raw.call(['DBSIZE']))).toBe('5');
        expect(text(await raw.call(['XLEN', key('x')]))).toBe('2');
        expect(text(await raw.call(['LLEN', key('l')]))).toBe('3');
        expect(text(await raw.call(['GET', key('t')]))).toBe('3');
        // DEL of one key and RENAME onto a free key need no review.
        expect((await c.run(`RENAME ${key('b')} ${key('free')}`)).result.writeOutcome).toBe(
          'committed'
        );
        expect((await c.run(`DEL ${key('free')}`)).result.reply).toEqual({
          kind: 'integer',
          text: '1'
        });
        // With the review the destructive command runs.
        const review = await c.prepare(`DEL ${key('a')} ${key('t')}`);
        const run = await c.run(`DEL ${key('a')} ${key('t')}`, review.token);
        expect(run.result.reply).toEqual({ kind: 'integer', text: '2' });
      });

      // Redis 7.4 runs no JSON module in the fixture, so the case skips there.

      it.skipIf(server === 'redis74')(
        'JSON.DEL of the whole document needs the review where JSON is',
        async () => {
          const c = await console13(server);
          // Redis 8 removes a document that a path delete leaves empty, so it keeps a second field.
          await raw.call(['JSON.SET', key('j'), '$', '{"a":1,"b":2}']);
          const bare = await rejection<TRPCError>(c.run(`JSON.DEL ${key('j')}`));
          expect(reasonOf(bare)).toBe('write-review-required');
          expect((await c.prepare(`JSON.DEL ${key('j')} $`)).reasons).toEqual(['json-root']);
          expect((await c.run(`JSON.DEL ${key('j')} $.a`)).result.writeOutcome).toBe('committed');
          expect(text(await raw.call(['JSON.GET', key('j')]))).toBe('{"b":2}');
        }
      );

      it('a token works once, for its own text, tab and revision only', async () => {
        const c = await console13(server, true);
        const other = await console13(server, true);
        const review = await c.prepare(`SET ${key('k')} 1`);
        // Another tab cannot spend it, and the try spends it.
        const foreign = await rejection<TRPCError>(other.run(`SET ${key('k')} 1`, review.token));
        expect(reasonOf(foreign)).toBe('write-review-invalid');
        expect(reasonOf(await rejection<TRPCError>(c.run(`SET ${key('k')} 1`, review.token)))).toBe(
          'write-review-invalid'
        );
        const second = await c.prepare(`SET ${key('k')} 1`);
        expect((await c.run(`SET ${key('k')} 1`, second.token)).result.writeOutcome).toBe(
          'committed'
        );
        // A used token is refused.
        const used = await rejection<TRPCError>(c.run(`SET ${key('k')} 1`, second.token));
        expect(reasonOf(used)).toBe('write-review-invalid');
        // A text changed after the review is a new request: the old token does not cover it.
        const third = await c.prepare(`SET ${key('k')} 2`);
        const changed = await rejection<TRPCError>(c.run(`SET ${key('k')} 3`, third.token));
        expect(reasonOf(changed)).toBe('write-review-invalid');
        expect(text(await raw.call(['GET', key('k')]))).toBe('1');
        // A command that needs no review has no token to ask for.
        const plain = await console13(server);
        const none = await rejection<TRPCError>(plain.prepare(`SET ${key('k')} 4`));
        expect([none.code, none.message]).toEqual([
          'BAD_REQUEST',
          'This command needs no confirmation now. Run it again.'
        ]);
      });
    });
  }
});
