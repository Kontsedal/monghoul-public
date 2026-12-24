import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { RedisChangePlan } from '@shared/providers/redis/redisChangePlans';
import type { RedisProfileInput } from '@shared/providers/redis/redisProfile';
import { RedisConnection } from '@sidecar/providers/redis/client/redisConnection';
import { type RedisReply, replyText } from '@sidecar/providers/redis/client/redisReplies';
import {
  RD_SERVER_NAMES,
  RD_SERVERS,
  type RdFixtureServer,
  rdEndpoint,
  rdFixtureHost,
  redisFixtureUp
} from '@tests/helpers/servers/redisFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * An Edit Value of a hash field whose TTL the app cannot read. HSET clears a field's TTL on Redis
 * 7.4 and later, so the write reads `HPEXPIRETIME` first and sets each TTL again in the same block.
 * A user whose ACL refuses that read must get a refusal that changes nothing, never an edit that
 * drops the TTL. A server with no such command has no field TTL to drop, so the edit goes on there.
 * Each server gets a test-only ACL user, deleted after. Run with `bun run test:redis`.
 */

const up = await redisFixtureUp();
const host = up ? rdFixtureHost() : '127.0.0.1';
const DB = 12;
const USER = `monghoul_test_nottl_${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = `pw-${Math.random().toString(36).slice(2, 12)}`;

let app: TestApp;
const opened: RedisConnection[] = [];
beforeEach(async () => {
  app = await createTestApp(`rd-fieldttl-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(async () => {
  await app.runtime.redisConnections.closeAll();
  app.cleanup();
});
afterAll(async () => {
  for (const connection of opened) {
    await connection.call(['ACL', 'DELUSER', USER]).catch(() => undefined);
    connection.close();
  }
});

const text = (reply: RedisReply) => (reply.kind === 'null' ? null : replyText(reply));
const b64 = (value: string) => Buffer.from(value).toString('base64');

function profile(server: RdFixtureServer): RedisProfileInput {
  return {
    providerId: 'redis',
    name: `Field TTL ${server} ${Math.random().toString(36).slice(2, 8)}`,
    color: null,
    storeResultDocs: null,
    writeProtection: { enabled: false },
    savePassword: true,
    config: {
      version: 1,
      host,
      port: RD_SERVERS[server].port,
      database: 0,
      username: USER,
      tls: { mode: 'disable' },
      connectTimeoutMs: 5000,
      queryTimeoutMs: 30_000,
      accessMode: 'read-write',
      keySeparator: ':',
      scanCount: 500,
      databaseFilter: 'with-keys'
    },
    secrets: {
      password: { action: 'set', value: PASSWORD, persist: true },
      sshPassword: { action: 'keep' }
    }
  };
}

describe.skipIf(!up)('an Edit Value of a hash field whose TTL cannot be read', () => {
  for (const server of RD_SERVER_NAMES) {
    describe(server, () => {
      let raw: RedisConnection;
      /** Whether the server has field TTLs: Redis 7.4 and later, not Valkey 8. */
      let fieldTtls = false;
      let prefix: string;
      const key = (name: string) => `${prefix}${name}`;

      beforeAll(async () => {
        raw = await RedisConnection.open(rdEndpoint(server, 'admin'), {
          connectTimeoutMs: 5000,
          clientName: 'monghoul-test'
        });
        opened.push(raw);
        await raw.call(['SELECT', String(DB)]);
        const base = ['ACL', 'SETUSER', USER, 'reset', 'on', `>${PASSWORD}`, '~*', '&*', '+@all'];
        // A server that does not know the command cannot name it in a rule.
        fieldTtls = await raw.call([...base, '-hpexpiretime']).then(
          () => true,
          () => false
        );
        if (!fieldTtls) await raw.call(base);
      });
      beforeEach(() => {
        prefix = `fttl:${Math.random().toString(36).slice(2, 8)}:`;
      });
      afterEach(async () => {
        const page = await raw.call(['SCAN', '0', 'MATCH', `${prefix}*`, 'COUNT', '1000']);
        const keys =
          page.kind === 'array' && page.items[1]?.kind === 'array' ? page.items[1].items : [];
        const names = keys.map((one) => text(one) ?? '');
        if (names.length > 0) await raw.call(['UNLINK', ...names]);
      });

      it('refuses the edit and keeps the value and its TTL, or edits where no TTL exists', async () => {
        const { id } = await app.caller.providerProfiles.create({ profile: profile(server) });
        const { tab } = await app.caller.redisTabs.open({ connectionId: id, database: DB });
        await raw.call(['HSET', key('h'), 'a', '1']);
        if (fieldTtls) await raw.call(['HPEXPIRE', key('h'), '600000', 'FIELDS', '1', 'a']);
        const plan: RedisChangePlan = {
          key: b64(key('h')),
          expect: 'hash',
          type: 'hash',
          fields: [{ field: b64('a'), before: b64('1'), after: b64('5') }]
        };

        const done = await app.caller.redisTabs.applyPlan({
          tabId: tab.id,
          plan,
          operationId: app.runtime.queryRunCoordinator.newOperationId()
        });

        if (!fieldTtls) {
          // Valkey 8 answers "unknown command": it has no field TTL, so nothing is lost.
          expect(done.state).toBe('committed');
          expect(text(await raw.call(['HGET', key('h'), 'a']))).toBe('5');
          return;
        }
        expect(done.state).toBe('error');
        expect(done.message).toContain('HPEXPIRETIME');
        expect(done.message).toContain('NOPERM');
        expect(done.message).toContain('Nothing was written.');
        expect(text(await raw.call(['HGET', key('h'), 'a']))).toBe('1');
        const left = await raw.call(['HPTTL', key('h'), 'FIELDS', '1', 'a']);
        const ms = left.kind === 'array' && left.items[0] ? Number(text(left.items[0])) : -1;
        expect(ms).toBeGreaterThan(500_000);
        expect(app.runtime.writeReceipts.get(done.operationId as string)?.phase).toBe(
          'not-dispatched'
        );
      });
    });
  }
});
