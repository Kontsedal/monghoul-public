import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { connectionRows } from '@tests/helpers/app/connectionLogs';
import {
  RD_FIXTURE_USERS,
  RD_SERVERS,
  rdFixtureHost,
  redisFixtureUp
} from '@tests/helpers/servers/redisFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The open rows of Redis on the fixture: a console run on a cold profile is one `connection.open`
 * child of its query row, with its connect step. Each lease opens a new connection, but a lease
 * inside a live generation writes no row, so three runs make one. The sidebar's Connect (a read on
 * the browse connection) and Disconnect are the user's rows from the sidebar. A refused password is
 * one `error` row with the `auth` stage and no user or password in it. Run with `bun run
 * test:redis`.
 */

const up = await redisFixtureUp();
const host = up ? rdFixtureHost() : '127.0.0.1';
const RUN = crypto.randomUUID().slice(0, 8);

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`rd-open-log-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(async () => {
  await app.runtime.redisConnections.closeAll();
  app.cleanup();
});

async function profile(password: string = RD_FIXTURE_USERS.admin.password): Promise<string> {
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'redis',
      name: 'Open log',
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host,
        port: RD_SERVERS.redis74.port,
        database: 0,
        username: RD_FIXTURE_USERS.admin.user ?? '',
        tls: { mode: 'disable' },
        connectTimeoutMs: 5000,
        queryTimeoutMs: 30_000,
        accessMode: 'read-write',
        keySeparator: ':',
        scanCount: 500,
        databaseFilter: 'with-keys'
      },
      secrets: {
        password: { action: 'set', value: password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

/** A console on database 0 with `PING`, and a run of it. */
async function consoleOf(connectionId: string) {
  const { tab } = await app.caller.redisTabs.openConsole({ connectionId, database: 0 });
  await app.caller.redisTabs.saveConsole({
    tabId: tab.id,
    expectedRequestRevision: 1,
    text: 'PING'
  });
  return async () => {
    const operationId = app.runtime.queryRunCoordinator.newOperationId();
    const answer = await app.caller.redisTabs.execute({
      tabId: tab.id,
      expectedRequestRevision: 2,
      selectionStart: 0,
      selectionEnd: 0,
      cursorOffset: 0,
      operationId
    });
    return { operationId, answer };
  };
}

describe.skipIf(!up)('the open rows of Redis', () => {
  it('a cold run has one open child; the next leases of the live generation have none', async () => {
    const connectionId = await profile();
    const run = await consoleOf(connectionId);
    const first = await run();
    expect(first.answer.status).toBe('success');
    expect((await run()).answer.status).toBe('success');
    expect((await run()).answer.status).toBe('success');

    const rows = await connectionRows(app.caller);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: 'open',
      state: 'success',
      origin: 'user',
      source: 'editor',
      connectionId,
      parentOperationId: first.operationId
    });
    expect(rows[0]?.steps.map((step) => step.phase)).toContain('connect');
    expect(rows[0]?.steps.every((step) => step.outcome === 'success')).toBe(true);
  });

  it("the sidebar's Connect and Disconnect are the user's rows from the sidebar", async () => {
    const connectionId = await profile();
    await app.caller.providerProfiles.connect({ connectionId });
    await app.caller.providerProfiles.disconnect({ connectionId });

    const rows = await connectionRows(app.caller);
    expect(rows.map((row) => [row.action, row.state, row.origin, row.source]).sort()).toEqual([
      ['disconnect', 'success', 'user', 'sidebar'],
      ['open', 'success', 'user', 'sidebar']
    ]);
  });

  it('a refused password is one error row with the auth stage and no secret', async () => {
    const wrong = `wrong-${RUN}`;
    const connectionId = await profile(wrong);
    const run = await consoleOf(connectionId);
    expect((await run()).answer.status).toBe('error');

    const rows = await connectionRows(app.caller);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: 'open', state: 'error' });
    expect(rows[0]?.text).toContain('"auth"');
    expect(rows[0]?.text).not.toContain(wrong);
  });
});
