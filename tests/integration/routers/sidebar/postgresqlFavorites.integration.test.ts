import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

/**
 * PostgreSQL favorites, under the quota across engines: a draft saves its request and view, syncs
 * them, opens again as a draft with its link and view, edits and moves keep the request the
 * authority, and a payload this build cannot read keeps its bytes. No PostgreSQL server is read: a
 * profile and a draft need none.
 */

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-favorites-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

async function postgresqlProfile(name = 'pg'): Promise<string> {
  const config: PostgresqlConfig = {
    version: 1,
    host: '127.0.0.1',
    port: 1,
    database: 'shop',
    username: 'reader',
    tls: { mode: 'disable' },
    connectTimeoutMs: 5000,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-only'
  };
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: false,
      config,
      secrets: { password: { action: 'keep' }, sshPassword: { action: 'keep' } }
    }
  });
  return id;
}

const request = (text = 'SELECT 1', patch: Partial<SqlRequest> = {}): SqlRequest => ({
  version: 1,
  providerId: 'postgresql',
  kind: 'sql',
  database: 'shop',
  schema: 'sales',
  text,
  parameters: [],
  ...patch
});

async function draft(connectionId: string, text = 'SELECT 1'): Promise<ProviderQueryTab> {
  return app.caller.providerTabs.create({ connectionId, request: request(text) });
}

const rowOf = (id: string) =>
  app.sqlite
    .query(
      'SELECT provider_id, provider_request, provider_view_state, code, db_name, name FROM favorite_queries WHERE id = ?'
    )
    .get(id) as {
    provider_id: string | null;
    provider_request: string | null;
    provider_view_state: string | null;
    code: string;
    db_name: string | null;
    name: string;
  };

describe('a PostgreSQL favorite', () => {
  it("saves a draft's request and view, with the mirrors, and links the draft", async () => {
    const connectionId = await postgresqlProfile();
    const tab = await draft(connectionId, 'SELECT id FROM orders');
    await app.caller.providerTabs.updateView({ tabId: tab.id, patch: { view: 'raw' } });
    const favorite = await app.caller.favoriteQueries.addFromTab({ tabId: tab.id, name: 'Orders' });
    expect(favorite).toMatchObject({
      type: 'query',
      name: 'Orders',
      providerId: 'postgresql',
      connectionId,
      dbName: 'shop',
      code: 'SELECT id FROM orders',
      request: request('SELECT id FROM orders'),
      providerView: { view: 'raw' }
    });
    expect(rowOf(favorite.id)).toMatchObject({ provider_id: 'postgresql', db_name: 'shop' });
    const linked = await app.caller.tab.get({ id: tab.id });
    expect(linked?.type === 'provider-query' && linked.favoriteId).toBe(favorite.id);
  });

  it('keeps the query parameters: the favorite, its draft opened formatted, and a clone', async () => {
    const connectionId = await postgresqlProfile();
    const parameters = [
      { name: '1', typeOid: null, text: 'shipped' },
      { name: '2', typeOid: null, text: null }
    ];
    const tab = await app.caller.providerTabs.create({
      connectionId,
      request: request('SELECT id FROM orders WHERE status = $1 OR note = $2', { parameters })
    });
    const favorite = await app.caller.favoriteQueries.addFromTab({ tabId: tab.id, name: 'Status' });
    expect((favorite.request as SqlRequest | undefined)?.parameters).toEqual(parameters);
    const listed = await app.caller.favoriteQueries.getAll();
    const saved = listed.find((each) => each.id === favorite.id)?.request as SqlRequest | undefined;
    expect(saved?.parameters).toEqual(parameters);
    // A favorite opens formatted: the text changes, the numbers and the values stay.
    const opened = await app.caller.providerTabs.create({
      connectionId,
      request: favorite.request as SqlRequest,
      favoriteId: favorite.id,
      format: true
    });
    expect(opened.request.text).toContain('$1');
    expect(opened.request.text).toContain('$2');
    expect(opened.request.parameters).toEqual(parameters);
    const clone = await app.caller.tab.clone({ id: opened.id });
    expect(clone.type === 'provider-query' && clone.request.parameters).toEqual(parameters);
  });

  it("a linked draft's rename renames its favorite, as a MongoDB tab's does", async () => {
    const connectionId = await postgresqlProfile();
    const tab = await draft(connectionId);
    const favorite = await app.caller.favoriteQueries.addFromTab({ tabId: tab.id, name: 'Old' });
    await app.caller.tab.updateTitle({ id: tab.id, title: 'New name' });
    const listed = (await app.caller.favoriteQueries.getAll()).find((f) => f.id === favorite.id);
    expect(listed?.name).toBe('New name');
    expect((await app.caller.tab.get({ id: tab.id }))?.title).toBe('New name');
  });

  it("keeps a draft's chart, and a bad stored chart reads as no view state", async () => {
    const connectionId = await postgresqlProfile();
    const tab = await draft(connectionId, 'SELECT region FROM orders');
    const chart = { chartType: 'pie', xAxisField: 'region', aggregation: 'count' } as const;
    await app.caller.providerTabs.updateView({ tabId: tab.id, patch: { view: 'chart', chart } });
    const favorite = await app.caller.favoriteQueries.addFromTab({ tabId: tab.id, name: 'Pie' });
    expect(favorite.providerView).toMatchObject({ view: 'chart', chart });
    // A sync writes the draft's chart again.
    const bars = { chartType: 'bar', xAxisField: 'region', aggregation: 'count' } as const;
    await app.caller.providerTabs.updateView({ tabId: tab.id, patch: { chart: bars } });
    await app.caller.favoriteQueries.syncFromTab({ favoriteId: favorite.id, tabId: tab.id });
    const synced = (await app.caller.favoriteQueries.getAll()).find((f) => f.id === favorite.id);
    expect(synced?.providerView).toMatchObject({ view: 'chart', chart: bars });
    const other = await draft(connectionId, 'SELECT 2');
    await app.caller.providerTabs.updateView({ tabId: other.id, patch: { view: 'raw' } });
    const second = await app.caller.favoriteQueries.addFromTab({ tabId: other.id, name: 'Raw' });
    expect(second.providerView).toMatchObject({ view: 'raw' });
    expect(second.providerView?.chart).toBeUndefined();
    app.sqlite
      .query('UPDATE favorite_queries SET provider_view_state = ? WHERE id = ?')
      .run(
        JSON.stringify({ view: 'chart', table: favorite.providerView?.table, chart: 1 }),
        favorite.id
      );
    const read = (await app.caller.favoriteQueries.getAll()).find((f) => f.id === favorite.id);
    expect(read?.request?.text).toBe('SELECT region FROM orders');
    expect(read?.providerView).toBeUndefined();
  });

  it("syncs a draft's changed request, and refuses another engine's tab or favorite", async () => {
    const connectionId = await postgresqlProfile();
    const tab = await draft(connectionId);
    const favorite = await app.caller.favoriteQueries.addFromTab({ tabId: tab.id, name: 'One' });
    await app.caller.providerTabs.updateRequest({
      tabId: tab.id,
      expectedRequestRevision: tab.requestRevision,
      request: request('SELECT 2', { schema: null, database: 'reports' })
    });
    await app.caller.favoriteQueries.syncFromTab({ favoriteId: favorite.id, tabId: tab.id });
    expect(await app.caller.favoriteQueries.getAll()).toContainEqual(
      expect.objectContaining({
        id: favorite.id,
        code: 'SELECT 2',
        dbName: 'reports',
        request: request('SELECT 2', { schema: null, database: 'reports' })
      })
    );
    // The mirrors follow the request.
    expect(rowOf(favorite.id)).toMatchObject({ code: 'SELECT 2', db_name: 'reports' });

    const mongoId = seedConnection(app, { name: 'mongo', uri: 'mongodb://127.0.0.1:1' });
    const mongoTab = await app.caller.tab.addQuery({
      connectionId: mongoId,
      dbName: 'db',
      code: 'db.x.find()',
      title: 'M'
    });
    const mongoFavorite = await app.caller.favoriteQueries.addFromTab({
      tabId: mongoTab.id,
      name: 'M'
    });
    expect(
      await rejection(
        app.caller.favoriteQueries.syncFromTab({ favoriteId: mongoFavorite.id, tabId: tab.id })
      )
    ).toMatchObject({ code: 'BAD_REQUEST' });
    expect(
      await rejection(
        app.caller.favoriteQueries.syncFromTab({ favoriteId: favorite.id, tabId: mongoTab.id })
      )
    ).toMatchObject({ code: 'BAD_REQUEST' });
    expect(rowOf(favorite.id).code).toBe('SELECT 2');

    // A draft this build cannot read saves nothing onto the favorite.
    app.sqlite.query('UPDATE tabs SET data = ? WHERE id = ?').run('{"version":99}', tab.id);
    expect(
      await rejection(
        app.caller.favoriteQueries.syncFromTab({ favoriteId: favorite.id, tabId: tab.id })
      )
    ).toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(rowOf(favorite.id).code).toBe('SELECT 2');
  });

  it('opens again as a draft with its link and its view, and runs nothing', async () => {
    const connectionId = await postgresqlProfile();
    const table = { columnOrder: ['c1', 'c0'], columnWidths: {}, pinnedColumns: [], pageSize: 50 };
    const opened = await app.caller.providerTabs.create({
      connectionId,
      request: request('SELECT 3'),
      title: 'Saved',
      favoriteId: 'fav-1',
      view: 'raw',
      table
    });
    expect(opened).toMatchObject({ title: 'Saved', favoriteId: 'fav-1', view: 'raw', table });
    expect(opened.result).toBeUndefined();
    expect(opened.execution).toBeUndefined();
  });

  it("edits a favorite's SQL in its request, and moves it with its database", async () => {
    const connectionId = await postgresqlProfile();
    const other = await postgresqlProfile('other');
    const tab = await draft(connectionId);
    const favorite = await app.caller.favoriteQueries.addFromTab({ tabId: tab.id, name: 'Edit' });
    await app.caller.favoriteQueries.update({ id: favorite.id, code: 'SELECT 9' });
    await app.caller.favoriteQueries.assignConnection({
      id: favorite.id,
      connectionId: other,
      dbName: 'analytics'
    });
    expect(JSON.parse(rowOf(favorite.id).provider_request ?? '{}')).toEqual(
      request('SELECT 9', { database: 'analytics' })
    );
    expect(rowOf(favorite.id)).toMatchObject({ code: 'SELECT 9', db_name: 'analytics' });
  });

  it('refuses an edit or a move that would make the request invalid, and a markdown sync', async () => {
    const connectionId = await postgresqlProfile();
    const other = await postgresqlProfile('other');
    const tab = await draft(connectionId);
    const favorite = await app.caller.favoriteQueries.addFromTab({ tabId: tab.id, name: 'Keep' });
    const before = rowOf(favorite.id);
    expect(
      await rejection(
        app.caller.favoriteQueries.assignConnection({
          id: favorite.id,
          connectionId: other,
          dbName: ''
        })
      )
    ).toMatchObject({ code: 'BAD_REQUEST' });
    expect(
      await rejection(
        app.caller.favoriteQueries.update({ id: favorite.id, code: 'x'.repeat(1_048_577) })
      )
    ).toMatchObject({ code: 'BAD_REQUEST' });
    const notes = await app.caller.tab.addMarkdown({ title: 'Notes', content: '# notes' });
    expect(
      await rejection(
        app.caller.favoriteQueries.syncFromTab({ favoriteId: favorite.id, tabId: notes.id })
      )
    ).toMatchObject({ code: 'BAD_REQUEST' });
    // Nothing changed, and the favorite still reads.
    expect(rowOf(favorite.id)).toMatchObject({
      code: before.code,
      db_name: before.db_name,
      provider_request: before.provider_request
    });
    const listed = (await app.caller.favoriteQueries.getAll()).find(
      (row) => row.id === favorite.id
    );
    expect(listed?.unavailable).toBeUndefined();
  });

  it('keeps a payload this build cannot read byte for byte, and opens nothing of it', async () => {
    const connectionId = await postgresqlProfile();
    const tab = await draft(connectionId);
    const favorite = await app.caller.favoriteQueries.addFromTab({ tabId: tab.id, name: 'Future' });
    const future = JSON.stringify({ version: 9, providerId: 'postgresql', shape: 'new' });
    app.sqlite
      .query('UPDATE favorite_queries SET provider_request = ? WHERE id = ?')
      .run(future, favorite.id);
    const listed = (await app.caller.favoriteQueries.getAll()).find(
      (row) => row.id === favorite.id
    );
    expect(listed).toMatchObject({ unavailable: 'version', code: 'SELECT 1' });
    expect(listed?.request).toBeUndefined();
    expect(
      await rejection(app.caller.favoriteQueries.update({ id: favorite.id, code: 'SELECT 2' }))
    ).toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(
      await rejection(
        app.caller.favoriteQueries.syncFromTab({ favoriteId: favorite.id, tabId: tab.id })
      )
    ).toMatchObject({ code: 'PRECONDITION_FAILED' });
    // A markdown tab writes no mirror of it.
    const notes = await app.caller.tab.addMarkdown({ title: 'Notes', content: '# notes' });
    expect(
      await rejection(
        app.caller.favoriteQueries.syncFromTab({ favoriteId: favorite.id, tabId: notes.id })
      )
    ).toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(rowOf(favorite.id)).toMatchObject({ code: 'SELECT 1', provider_request: future });
    // A move rewrites no payload either.
    expect(
      await rejection(
        app.caller.favoriteQueries.assignConnection({
          id: favorite.id,
          connectionId,
          dbName: 'reports'
        })
      )
    ).toMatchObject({ code: 'PRECONDITION_FAILED' });
    // A rename touches no payload.
    await app.caller.favoriteQueries.update({ id: favorite.id, name: 'Renamed' });
    expect(rowOf(favorite.id)).toMatchObject({ name: 'Renamed', provider_request: future });

    app.sqlite
      .query("UPDATE favorite_queries SET provider_id = 'cassandra' WHERE id = ?")
      .run(favorite.id);
    const unknown = (await app.caller.favoriteQueries.getAll()).find(
      (row) => row.id === favorite.id
    );
    expect(unknown?.unavailable).toBe('provider');
  });
});
