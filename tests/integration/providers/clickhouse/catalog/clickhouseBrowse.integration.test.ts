import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { ClickhouseProfileInput } from '@shared/providers/clickhouse/clickhouseProfile';
import type { ClickhouseObjectLocator } from '@shared/providers/providerTab';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { callTool } from '@tests/helpers/app/mcpV2';
import {
  CH_FIXTURE_DATABASE,
  CH_FIXTURE_USERS,
  CH_SERVERS,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * Browse of a ClickHouse object on the fixture: the draft holds the object's SELECT and its source,
 * nothing runs until the user runs it, its Run reads the rows, and a restart keeps both. A draft
 * saved as a favorite keeps its engine and reopens after a restart, and MCP can edit it. Run with
 * `bun run test:clickhouse`.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`ch-browse-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

async function profile(): Promise<string> {
  const input: ClickhouseProfileInput = {
    providerId: 'clickhouse',
    name: `ch-browse-${Math.random().toString(36).slice(2, 6)}`,
    color: null,
    storeResultDocs: null,
    writeProtection: null,
    savePassword: true,
    config: {
      version: 1,
      host,
      port: CH_SERVERS.ch268.port,
      database: CH_FIXTURE_DATABASE,
      username: CH_FIXTURE_USERS.reader.user,
      tls: { mode: 'disable' },
      connectTimeoutMs: 5000,
      queryTimeoutMs: 30_000,
      resultCap: 1000,
      accessMode: 'read-only'
    },
    secrets: {
      password: { action: 'set', value: CH_FIXTURE_USERS.reader.password, persist: true },
      sshPassword: { action: 'keep' }
    }
  };
  return (await app.caller.providerProfiles.create({ profile: input })).id;
}

const at = (kind: ClickhouseObjectLocator['kind'], name: string): ClickhouseObjectLocator => ({
  version: 1,
  providerId: 'clickhouse',
  kind,
  database: CH_FIXTURE_DATABASE,
  name
});

describe.skipIf(!up)('Browse of a ClickHouse object', () => {
  it('each kind makes a draft of its SELECT; nothing runs until a Run reads its rows', async () => {
    const connectionId = await profile();
    for (const locator of [
      at('table', 'events'),
      at('view', 'big_buyers'),
      at('materialized-view', 'daily_counts_mv'),
      at('dictionary', 'user_names')
    ]) {
      const tab = await app.caller.providerTabs.create({ connectionId, browse: locator });
      expect(tab).toMatchObject({
        providerId: 'clickhouse',
        originResource: locator,
        title: locator.name,
        request: {
          providerId: 'clickhouse',
          database: CH_FIXTURE_DATABASE,
          schema: null,
          text: `SELECT * FROM \`${CH_FIXTURE_DATABASE}\`.\`${locator.name}\` LIMIT 100`,
          parameters: []
        }
      });
    }
    expect(app.operationsModel.getAll()).toEqual([]);
    // Each Browse described its object in the background and stored it.
    const deadline = Date.now() + 15_000;
    const count = () =>
      (
        app.sqlite
          .query('SELECT count(*) AS n FROM provider_descriptions WHERE connection_id = ?')
          .get(connectionId) as { n: number }
      ).n;
    while (count() < 4 && Date.now() < deadline) await Bun.sleep(25);
    expect(count()).toBe(4);
    const tab = await app.caller.providerTabs.create({
      connectionId,
      browse: at('table', 'events')
    });
    const answer = await app.caller.providerTabs.execute({
      tabId: tab.id,
      expectedRequestRevision: tab.requestRevision,
      selectionStart: 0,
      selectionEnd: 0,
      cursorOffset: 0,
      operationId: 'ch-browse-run'
    });
    expect(answer.status).toBe('success');
    expect((answer.result as SqlResult).payload?.kind).toBe('tabular');
  });

  it("a restart keeps the draft's SELECT and its source", async () => {
    const connectionId = await profile();
    const tab = await app.caller.providerTabs.create({
      connectionId,
      browse: at('dictionary', 'user_names')
    });
    const restarted = await createTestApp('ch-browse-restart', { storePath: app.dbPath });
    try {
      const after = await restarted.caller.tab.get({ id: tab.id });
      if (after?.type !== 'provider-query') throw new Error('the draft did not survive');
      expect(after.unavailable).toBeUndefined();
      expect(after.originResource).toEqual(at('dictionary', 'user_names'));
      expect(after.request).toEqual(tab.request);
    } finally {
      await restarted.cleanup();
    }
  });

  it('a draft saved as a favorite keeps its engine, syncs, and reopens after a restart', async () => {
    const connectionId = await profile();
    const tab = await app.caller.providerTabs.create({
      connectionId,
      browse: at('table', 'events')
    });
    const favorite = await app.caller.favoriteQueries.addFromTab({ tabId: tab.id, name: 'Events' });
    const saved = (await app.caller.favoriteQueries.getAll()).find((f) => f.id === favorite.id);
    expect(saved).toMatchObject({ providerId: 'clickhouse', request: tab.request });
    expect(saved?.unavailable).toBeUndefined();
    // A sync of the draft onto it writes the draft's request.
    await app.caller.providerTabs.updateRequest({
      tabId: tab.id,
      expectedRequestRevision: tab.requestRevision,
      request: { ...tab.request, text: 'SELECT count() FROM events' }
    });
    await app.caller.favoriteQueries.syncFromTab({ favoriteId: favorite.id, tabId: tab.id });
    // An edit of its text is checked by ClickHouse's schema.
    await app.caller.favoriteQueries.update({ id: favorite.id, code: 'SELECT 1' });
    const restarted = await createTestApp('ch-browse-fav-restart', { storePath: app.dbPath });
    try {
      const reread = (await restarted.caller.favoriteQueries.getAll()).find(
        (f) => f.id === favorite.id
      );
      expect(reread).toMatchObject({
        providerId: 'clickhouse',
        code: 'SELECT 1',
        request: { providerId: 'clickhouse', database: CH_FIXTURE_DATABASE, text: 'SELECT 1' }
      });
      expect(reread?.unavailable).toBeUndefined();
      // It opens as a ClickHouse draft.
      const opened = await restarted.caller.providerTabs.create({
        connectionId,
        request: reread?.request as never,
        favoriteId: favorite.id
      });
      expect(opened.providerId).toBe('clickhouse');
    } finally {
      await restarted.cleanup();
    }
  });

  it('MCP edits a Browse draft by its revision', async () => {
    const connectionId = await profile();
    const tab = await app.caller.providerTabs.create({
      connectionId,
      browse: at('table', 'events')
    });
    const mcp = await app.connectMCP({ enableAll: true });
    const answer = await callTool(mcp, 'workspace_update', {
      tabId: tab.id,
      code: 'SELECT 1',
      expectedRevision: tab.requestRevision
    });
    expect(answer.isError).toBe(false);
    expect(answer.json).toMatchObject({ updated: true, revision: tab.requestRevision + 1 });
    const after = await app.caller.tab.get({ id: tab.id });
    expect(after?.type === 'provider-query' && after.request).toMatchObject({
      providerId: 'clickhouse',
      schema: null,
      text: 'SELECT 1'
    });
  });
});
