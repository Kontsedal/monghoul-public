import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { RedisProfileInput } from '@shared/providers/redis/redisProfile';
import { rejection } from '@tests/helpers/rejection';
import {
  RD_FIXTURE_USERS,
  RD_SERVER_NAMES,
  RD_SERVERS,
  type RdFixtureServer,
  rdFixtureHost,
  redisFixtureUp
} from '@tests/helpers/servers/redisFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The console's routes on each fixture server: open, save, and Run through `redisTabs.execute`,
 * with the tab's stored result and no run mark after. Run with `bun run test:redis`.
 */

const up = await redisFixtureUp();
const host = up ? rdFixtureHost() : '127.0.0.1';

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`rd-console-tab-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(async () => {
  await app.runtime.redisConnections.closeAll();
  app.cleanup();
});

function profile(server: RdFixtureServer): RedisProfileInput {
  return {
    providerId: 'redis',
    name: `Console tab ${server}`,
    color: null,
    storeResultDocs: null,
    writeProtection: null,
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

describe.skipIf(!up)('the console routes on each fixture server', () => {
  for (const server of RD_SERVER_NAMES) {
    it(`${server}: saves, runs a read and a refusal, and keeps the result on the tab`, async () => {
      const { id } = await app.caller.providerProfiles.create({ profile: profile(server) });
      const { tab } = await app.caller.redisTabs.openConsole({ connectionId: id, database: 0 });
      const text = 'GET str:counter\nHGETALL hash:user\nKEYS *';
      const saved = await app.caller.redisTabs.saveConsole({
        tabId: tab.id,
        expectedRequestRevision: 1,
        text
      });
      expect(saved).toEqual({ status: 'saved', requestRevision: 2 });
      const execute = (cursorOffset: number, operationId: string) =>
        app.caller.redisTabs.execute({
          tabId: tab.id,
          expectedRequestRevision: 2,
          selectionStart: cursorOffset,
          selectionEnd: cursorOffset,
          cursorOffset,
          operationId
        });
      const counter = await execute(0, app.runtime.queryRunCoordinator.newOperationId());
      expect(counter.status).toBe('success');
      expect(counter.result.reply).toMatchObject({ kind: 'bulk' });
      const hash = await execute(
        text.indexOf('HGETALL'),
        app.runtime.queryRunCoordinator.newOperationId()
      );
      expect(hash.result).toMatchObject({
        status: 'success',
        command: 'HGETALL',
        requestRevision: 2
      });
      expect(hash.statement).toEqual({
        startUtf16: text.indexOf('HGETALL'),
        endUtf16: text.indexOf('\nKEYS')
      });
      const keys = await execute(text.length, app.runtime.queryRunCoordinator.newOperationId());
      expect(keys.status).toBe('rejected');
      expect(keys.result.error?.code).toBe('STATEMENT_NOT_SUPPORTED');
      // The tab holds the last result and no run mark.
      const stored = await app.caller.tab.get({ id: tab.id });
      expect(stored).toMatchObject({
        type: 'redis',
        result: { error: { code: 'STATEMENT_NOT_SUPPORTED' } }
      });
      expect((stored as { execution?: unknown }).execution).toBeUndefined();
      // A stale revision is refused before anything runs.
      const stale = await rejection(
        app.caller.redisTabs.execute({
          tabId: tab.id,
          expectedRequestRevision: 1,
          selectionStart: 0,
          selectionEnd: 0,
          cursorOffset: 0,
          operationId: app.runtime.queryRunCoordinator.newOperationId()
        })
      );
      expect((stale as { code?: string }).code).toBe('CONFLICT');
    });
  }
});
