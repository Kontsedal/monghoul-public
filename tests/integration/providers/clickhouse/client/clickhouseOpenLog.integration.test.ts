import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { connectionRows } from '@tests/helpers/app/connectionLogs';
import {
  CH_FIXTURE_DATABASE,
  CH_FIXTURE_USERS,
  CH_SERVERS,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The open rows of ClickHouse on the fixture: a query on a cold profile is one `connection.open`
 * child of its query row, with its connect step (the probe, the generation's first HTTP request); a
 * second query makes none; the sidebar's Connect and Disconnect are the user's rows from the
 * sidebar; a refused password is one `error` row with the `auth` stage and no host, user or
 * password in it. Run with `bun run test:clickhouse`.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';
const READER = CH_FIXTURE_USERS.reader;
const RUN = crypto.randomUUID().slice(0, 8);
let operations = 0;

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`ch-open-log-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(async () => {
  await app.runtime.clickhouseContexts.closeAll();
  app.cleanup();
});

async function profile(password: string = READER.password): Promise<string> {
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'clickhouse',
      name: 'Open log',
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host,
        port: CH_SERVERS.ch268.port,
        database: CH_FIXTURE_DATABASE,
        username: READER.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: 5000,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: 'read-only'
      },
      secrets: {
        password: { action: 'set', value: password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

async function run(connectionId: string) {
  const tab = await app.caller.providerTabs.create({
    connectionId,
    request: {
      version: 1,
      providerId: 'clickhouse',
      kind: 'sql',
      database: CH_FIXTURE_DATABASE,
      schema: null,
      text: 'SELECT 1 AS one',
      parameters: []
    }
  });
  const operationId = `op-ch-open-${RUN}-${++operations}`;
  const answer = await app.caller.providerTabs.execute({
    tabId: tab.id,
    expectedRequestRevision: tab.requestRevision,
    selectionStart: 0,
    selectionEnd: 0,
    cursorOffset: 0,
    operationId
  });
  return { operationId, answer };
}

describe.skipIf(!up)('the open rows of ClickHouse', () => {
  it('a cold query has one open child with its connect step; a second query has none', async () => {
    const connectionId = await profile();
    const first = await run(connectionId);
    expect(first.answer.status).toBe('success');
    expect((await run(connectionId)).answer.status).toBe('success');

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
    expect(rows[0]?.steps).toEqual([{ phase: 'connect', outcome: 'success' }]);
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
    expect((await run(connectionId)).answer.status).toBe('error');

    const rows = await connectionRows(app.caller);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: 'open', state: 'error' });
    expect(rows[0]?.text).toContain('"auth"');
    for (const secret of [wrong, READER.user, host]) expect(rows[0]?.text).not.toContain(secret);
  });
});
