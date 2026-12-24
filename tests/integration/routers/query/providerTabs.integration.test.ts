import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import { SQL_SOURCE_BYTES } from '@shared/providers/sql/sqlLimits';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import { transformer } from '@shared/transformer';
import { type broadcastEvent, subscribe } from '@sidecar/platform/eventBus';
import { createHttpServer } from '@sidecar/platform/httpServer';
import { analyzePostgresqlSql } from '@sidecar/providers/postgresql/statements/postgresqlAnalysis';
import { createProviderRegistry, MONGODB_PROVIDER } from '@sidecar/providers/providerRegistry';
import {
  CatalogParentError,
  StaleProfileRevisionError
} from '@sidecar/providers/providerUnavailable';
import {
  createProviderTabsRouter as createRouterOfTable,
  DRAFT_KEEPS_ITS_ENGINE
} from '@sidecar/query/providerTabs/providerTabs';
import { createCallerFactory, providerErrorCode } from '@sidecar/trpc';
import { deleteConnection } from '@tests/helpers/app/profileRoutes';
import { type LegacyTabsDeps, withSqlTable } from '@tests/helpers/app/sqlTable';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

/** The route over the SQL table the runtime would build from these deps. */
const createProviderTabsRouter = (deps: LegacyTabsDeps) => createRouterOfTable(withSqlTable(deps));

/**
 * The provider-query tab on the server: create, the request save with its revision, the view save,
 * restore after a restart with no connection and no SQL run, clone, the profile delete, the MongoDB
 * setters, and MCP. No case here needs a PostgreSQL server: the profile points at port 1, so any
 * connect would fail. Browse over the fixture is
 * `tests/integration/providers/postgresql/run/providerTabsBrowse.integration.test.ts`.
 */

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`provider-tabs-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

type TrpcError = { code: string; message: string; cause?: unknown };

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
  schema: 'public',
  text,
  parameters: [],
  ...patch
});

const dataOf = (tabId: string): Record<string, unknown> =>
  JSON.parse(
    (app.sqlite.query('SELECT data FROM tabs WHERE id = ?').get(tabId) as { data: string }).data
  );

const setData = (tabId: string, data: unknown) =>
  app.sqlite.query('UPDATE tabs SET data = ? WHERE id = ?').run(JSON.stringify(data), tabId);

async function providerTab(tabId: string): Promise<ProviderQueryTab> {
  const tab = await app.caller.tab.get({ id: tabId });
  if (tab?.type !== 'provider-query') throw new Error(`not a provider tab: ${tab?.type}`);
  return tab;
}

type Event = Parameters<typeof broadcastEvent>[0];

function events(): { seen: Event[]; stop: () => void } {
  const seen: Event[] = [];
  const stop = subscribe((event) => {
    seen.push(event);
  });
  return { seen, stop };
}

describe('providerTabs.create', () => {
  it('a draft at revision 1 with the defaults, announced, and never run', async () => {
    const connectionId = await postgresqlProfile();
    const watch = events();
    const tab = await app.caller.providerTabs.create({ connectionId, request: request() });
    watch.stop();
    expect(tab).toMatchObject({
      type: 'provider-query',
      title: 'SQL query',
      connectionId,
      providerId: 'postgresql',
      request: request(),
      requestRevision: 1,
      origin: 'user',
      resultLimit: 1000,
      view: 'table',
      table: { columnOrder: [], columnWidths: {}, pinnedColumns: [], pageSize: 100 }
    });
    expect(watch.seen.some((e) => e.type === 'workspace:tab-added')).toBe(true);
    expect(await providerTab(tab.id)).toMatchObject({ request: request(), requestRevision: 1 });
    expect(dataOf(tab.id)).toMatchObject({ version: 1, connectionId, requestRevision: 1 });
    const workspace = await app.caller.workspace.get();
    expect(workspace.tabs[tab.id]?.type).toBe('provider-query');
    // Nothing ran: no operation and no result row.
    expect(app.operationsModel.getAll()).toEqual([]);
    expect(app.sqlite.query('SELECT 1 FROM tab_results WHERE tab_id = ?').all(tab.id)).toEqual([]);
  });

  it('takes a title and a panel', async () => {
    const connectionId = await postgresqlProfile();
    const tab = await app.caller.providerTabs.create({
      connectionId,
      request: request(),
      title: 'Orders',
      panelId: app.defaultPanelId
    });
    expect(tab).toMatchObject({ title: 'Orders', panelId: app.defaultPanelId });
  });

  it('refuses a missing profile, a MongoDB profile and a request the schema refuses', async () => {
    const missing = await rejection<TrpcError>(
      app.caller.providerTabs.create({ connectionId: 'nope', request: request() })
    );
    expect(missing.code).toBe('NOT_FOUND');
    expect(providerErrorCode(missing.cause)).toBe('PROFILE_NOT_FOUND');
    const mongo = seedConnection(app, { name: 'm', uri: 'mongodb://localhost:27025' });
    const other = await rejection<TrpcError>(
      app.caller.providerTabs.create({ connectionId: mongo, request: request() })
    );
    expect(other.code).toBe('BAD_REQUEST');
    const connectionId = await postgresqlProfile();
    const bad = await rejection<TrpcError>(
      app.caller.providerTabs.create({ connectionId, request: request('x', { database: '' }) })
    );
    expect(bad.code).toBe('BAD_REQUEST');
    const sequence = await rejection<TrpcError>(
      app.caller.providerTabs.create({
        connectionId,
        browse: {
          version: 1,
          providerId: 'postgresql',
          kind: 'sequence',
          database: 'shop',
          schema: 'public',
          name: 'ids'
        } as never
      })
    );
    expect(sequence.code).toBe('BAD_REQUEST');
    expect(app.sqlite.query("SELECT 1 FROM tabs WHERE type = 'provider-query'").all()).toEqual([]);
  });

  it('a describe that fails in the background never stops the Browse', async () => {
    const locator = {
      version: 1,
      providerId: 'postgresql',
      kind: 'table',
      database: 'shop',
      schema: 'Sales',
      name: 'orders'
    } as const;
    for (const thrown of [
      new StaleProfileRevisionError('pg'),
      new CatalogParentError('denied', 'object'),
      new CatalogParentError('missing', 'object'),
      new Error('connect ECONNREFUSED 127.0.0.1:5432')
    ]) {
      const added: Array<{ request: { text: string; schema: string | null } }> = [];
      const caller = createCallerFactory(
        createProviderTabsRouter({
          workspaceModel: {
            addProviderTab: async (input: { request: { text: string; schema: string | null } }) => {
              added.push(input);
              return { id: 't-new' };
            }
          } as never,
          providerOf: async () => 'postgresql',
          postgresqlCatalog: {
            describe: async () => {
              throw thrown;
            },
            storedBrowse: async () => null,
            relationOf: async () => null,
            resultSources: async () => []
          }
        })
      )({});
      const tab = await caller.create({ connectionId: 'pg', browse: locator as never });
      expect(tab.id).toBe('t-new');
      expect(added[0]?.request).toMatchObject({
        text: 'SELECT * FROM "Sales"."orders"',
        schema: 'Sales'
      });
    }
  });

  it('refuses when the build does not register PostgreSQL', async () => {
    const caller = createCallerFactory(
      createProviderTabsRouter({
        workspaceModel: {} as never,
        providerOf: async () => 'postgresql',
        registry: createProviderRegistry([MONGODB_PROVIDER])
      })
    )({});
    const error = await rejection<TrpcError>(
      caller.create({ connectionId: 'pg', request: request() })
    );
    expect(error.code).toBe('PRECONDITION_FAILED');
    expect(providerErrorCode(error.cause)).toBe('PROVIDER_UNAVAILABLE');
  });

  it('a target change stops the run of the old target, after the save', async () => {
    const steps: string[] = [];
    const caller = createCallerFactory(
      createProviderTabsRouter({
        workspaceModel: {
          getTab: async () => ({
            type: 'provider-query',
            providerId: 'postgresql',
            connectionId: 'pg'
          }),
          saveProviderRequest: async () => {
            steps.push('save');
            return { status: 'saved', requestRevision: 2, runToStop: 'op-old' };
          }
        } as never,
        providerOf: async () => 'postgresql',
        stopRun: (operationId) => {
          steps.push(`stop ${operationId}`);
          return true;
        }
      })
    )({});
    expect(
      await caller.updateRequest({
        tabId: 't',
        expectedRequestRevision: 1,
        request: request()
      })
    ).toEqual({ status: 'saved', requestRevision: 2 });
    expect(steps).toEqual(['save', 'stop op-old']);
  });
});

describe('providerTabs.updateRequest', () => {
  it('a save raises the revision once and tells every window', async () => {
    const connectionId = await postgresqlProfile();
    const tab = await app.caller.providerTabs.create({ connectionId, request: request() });
    const watch = events();
    const saved = await app.caller.providerTabs.updateRequest({
      tabId: tab.id,
      expectedRequestRevision: 1,
      request: request('SELECT 2')
    });
    watch.stop();
    expect(saved).toEqual({ status: 'saved', requestRevision: 2 });
    expect(await providerTab(tab.id)).toMatchObject({
      request: request('SELECT 2'),
      requestRevision: 2
    });
    expect(watch.seen).toContainEqual({
      type: 'workspace:tab-updated',
      payload: { tabId: tab.id, changes: { request: request('SELECT 2'), requestRevision: 2 } }
    });
    // A result of revision 1 is a Previous result now.
    expect(watch.seen).toContainEqual({
      type: 'providerResults:stale',
      payload: { tabId: tab.id, requestRevision: 2 }
    });
  });

  it('the same request is no write, and announces nothing', async () => {
    const connectionId = await postgresqlProfile();
    const tab = await app.caller.providerTabs.create({ connectionId, request: request() });
    const watch = events();
    const same = await app.caller.providerTabs.updateRequest({
      tabId: tab.id,
      expectedRequestRevision: 1,
      request: request()
    });
    watch.stop();
    expect(same).toEqual({ status: 'saved', requestRevision: 1 });
    expect(
      watch.seen.filter(
        (e) => e.type === 'workspace:tab-updated' || e.type === 'providerResults:stale'
      )
    ).toEqual([]);
  });

  it('a stale revision is REQUEST_CONFLICT with the stored request, and writes nothing', async () => {
    const connectionId = await postgresqlProfile();
    const tab = await app.caller.providerTabs.create({ connectionId, request: request() });
    await app.caller.providerTabs.updateRequest({
      tabId: tab.id,
      expectedRequestRevision: 1,
      request: request('SELECT 2')
    });
    const stale = await app.caller.providerTabs.updateRequest({
      tabId: tab.id,
      expectedRequestRevision: 1,
      request: request('SELECT 3')
    });
    expect(stale).toEqual({
      status: 'conflict',
      code: 'REQUEST_CONFLICT',
      requestRevision: 2,
      request: request('SELECT 2')
    });
    expect((await providerTab(tab.id)).request.text).toBe('SELECT 2');
  });

  it('two saves at one revision: one wins, one conflicts', async () => {
    const connectionId = await postgresqlProfile();
    const tab = await app.caller.providerTabs.create({ connectionId, request: request() });
    const answers = await Promise.all(
      ['SELECT 2', 'SELECT 3'].map((text) =>
        app.caller.providerTabs.updateRequest({
          tabId: tab.id,
          expectedRequestRevision: 1,
          request: request(text)
        })
      )
    );
    expect(answers.map((a) => a.status).sort()).toEqual(['conflict', 'saved']);
    expect((await providerTab(tab.id)).requestRevision).toBe(2);
  });

  it('a new database or schema is a new revision', async () => {
    const connectionId = await postgresqlProfile();
    const tab = await app.caller.providerTabs.create({ connectionId, request: request() });
    const saved = await app.caller.providerTabs.updateRequest({
      tabId: tab.id,
      expectedRequestRevision: 1,
      request: request('SELECT 1', { database: 'archive', schema: null })
    });
    expect(saved).toEqual({ status: 'saved', requestRevision: 2 });
  });

  it('keeps the keys this build does not know', async () => {
    const connectionId = await postgresqlProfile();
    const tab = await app.caller.providerTabs.create({ connectionId, request: request() });
    setData(tab.id, { ...dataOf(tab.id), mcpReview: { approvalId: 'a1' }, future: [1, 2] });
    await app.caller.providerTabs.updateRequest({
      tabId: tab.id,
      expectedRequestRevision: 1,
      request: request('SELECT 2')
    });
    await app.caller.providerTabs.updateView({
      tabId: tab.id,
      patch: { editorState: { selectionStart: 1, selectionEnd: 2, scrollTop: 0 } }
    });
    expect(dataOf(tab.id)).toMatchObject({
      mcpReview: { approvalId: 'a1' },
      future: [1, 2],
      requestRevision: 2
    });
  });

  it('refuses a closed tab, a MongoDB tab and an unknown ID with NOT_FOUND', async () => {
    const connectionId = await postgresqlProfile();
    const tab = await app.caller.providerTabs.create({ connectionId, request: request() });
    await app.caller.tab.remove({ id: tab.id });
    const mongo = seedConnection(app, { name: 'm', uri: 'mongodb://localhost:27025' });
    const query = await app.caller.tab.addQuery({
      connectionId: mongo,
      dbName: 'db',
      code: '',
      title: 'q'
    });
    for (const tabId of [tab.id, query.id, 'nope']) {
      const error = await rejection<TrpcError>(
        app.caller.providerTabs.updateRequest({
          tabId,
          expectedRequestRevision: 1,
          request: request('SELECT 2')
        })
      );
      expect(error.code).toBe('NOT_FOUND');
    }
  });

  it('keeps a tab whose profile was deleted: its text saves, a move rescues it', async () => {
    const connectionId = await postgresqlProfile();
    const tab = await app.caller.providerTabs.create({
      connectionId,
      request: request('SELECT 9')
    });
    await deleteConnection(app.caller, { id: connectionId });
    expect(await providerTab(tab.id)).toMatchObject({
      request: request('SELECT 9'),
      connectionId
    });
    const workspace = await app.caller.workspace.get();
    expect(Object.values(workspace.panels).some((p) => p.tabIds.includes(tab.id))).toBe(true);
    // The text saves, as a MongoDB tab keeps its code; the view state too.
    expect(
      await app.caller.providerTabs.updateRequest({
        tabId: tab.id,
        expectedRequestRevision: 1,
        request: request('SELECT 2')
      })
    ).toEqual({ status: 'saved', requestRevision: 2 });
    await app.caller.providerTabs.updateView({ tabId: tab.id, patch: { view: 'raw' } });
    // A move to a missing profile is refused; a move to one that is there takes the draft.
    const missing = await rejection<TrpcError>(
      app.caller.providerTabs.updateRequest({
        tabId: tab.id,
        expectedRequestRevision: 2,
        request: request('SELECT 2'),
        connectionId: 'no-such-profile'
      })
    );
    expect(missing.code).toBe('NOT_FOUND');
    const other = await postgresqlProfile();
    expect(
      await app.caller.providerTabs.updateRequest({
        tabId: tab.id,
        expectedRequestRevision: 2,
        request: request('SELECT 2'),
        connectionId: other
      })
    ).toEqual({ status: 'saved', requestRevision: 3 });
    expect((await providerTab(tab.id)).connectionId).toBe(other);
  });

  it("a draft keeps its engine: another engine's request and a move to its profile are refused", async () => {
    const connectionId = await postgresqlProfile();
    const tab = await app.caller.providerTabs.create({
      connectionId,
      request: request('SELECT 9')
    });
    const clickhouse = await app.caller.providerProfiles.create({
      profile: {
        providerId: 'clickhouse',
        name: 'events',
        color: null,
        storeResultDocs: null,
        writeProtection: null,
        savePassword: false,
        config: {
          version: 1,
          host: '127.0.0.1',
          port: 1,
          database: 'default',
          username: 'reader',
          tls: { mode: 'disable' },
          connectTimeoutMs: 5000,
          queryTimeoutMs: 30_000,
          resultCap: 1000,
          accessMode: 'read-only'
        },
        secrets: { password: { action: 'keep' }, sshPassword: { action: 'keep' } }
      }
    });
    const chRequest = request('SELECT 1', { providerId: 'clickhouse', schema: null });
    for (const gone of [false, true]) {
      if (gone) await deleteConnection(app.caller, { id: connectionId });
      const refused = await rejection<TrpcError>(
        app.caller.providerTabs.updateRequest({
          tabId: tab.id,
          expectedRequestRevision: 1,
          request: chRequest
        })
      );
      expect({ gone, code: refused.code, message: refused.message }).toEqual({
        gone,
        code: 'BAD_REQUEST',
        message: DRAFT_KEEPS_ITS_ENGINE
      });
      const moved = await rejection<TrpcError>(
        app.caller.providerTabs.updateRequest({
          tabId: tab.id,
          expectedRequestRevision: 1,
          request: chRequest,
          connectionId: clickhouse.id
        })
      );
      expect(moved.code).toBe('BAD_REQUEST');
      // A PostgreSQL request with a move to the ClickHouse profile is not of that engine.
      const across = await rejection<TrpcError>(
        app.caller.providerTabs.updateRequest({
          tabId: tab.id,
          expectedRequestRevision: 1,
          request: request('SELECT 9'),
          connectionId: clickhouse.id
        })
      );
      expect(across.code).toBe('BAD_REQUEST');
    }
    // Nothing was written: the draft reads as it was.
    expect(await providerTab(tab.id)).toMatchObject({
      request: request('SELECT 9'),
      requestRevision: 1,
      connectionId
    });
  });

  it('a run of a tab whose profile was deleted is refused', async () => {
    const connectionId = await postgresqlProfile();
    const tab = await app.caller.providerTabs.create({
      connectionId,
      request: request('SELECT 9')
    });
    await deleteConnection(app.caller, { id: connectionId });
    const error = await rejection<TrpcError>(
      app.caller.providerTabs.execute({
        tabId: tab.id,
        expectedRequestRevision: 1,
        selectionStart: 0,
        selectionEnd: 0,
        cursorOffset: 0,
        operationId: '00000000-0000-4000-8000-0000000000aa'
      })
    );
    expect(error.code).toBe('NOT_FOUND');
    expect(providerErrorCode(error.cause)).toBe('PROFILE_NOT_FOUND');
  });
});

describe('an unavailable provider tab', () => {
  it('reads with its text, takes no data write, keeps its row, and still renames and closes', async () => {
    const connectionId = await postgresqlProfile();
    const tab = await app.caller.providerTabs.create({ connectionId, request: request() });
    const newer = { ...dataOf(tab.id), version: 2, request: { text: 'SELECT newer()' } };
    setData(tab.id, newer);
    expect(await providerTab(tab.id)).toMatchObject({
      unavailable: 'version',
      request: { text: 'SELECT newer()' }
    });
    for (const call of [
      app.caller.providerTabs.updateRequest({
        tabId: tab.id,
        expectedRequestRevision: 1,
        request: request('SELECT 2')
      }),
      app.caller.providerTabs.updateView({
        tabId: tab.id,
        patch: { editorState: { selectionStart: 0, selectionEnd: 0, scrollTop: 0 } }
      }),
      app.caller.tab.clone({ id: tab.id })
    ]) {
      const error = await rejection<TrpcError>(call);
      expect(error.code).toBe('PRECONDITION_FAILED');
      expect(providerErrorCode(error.cause)).toBe('TAB_UNAVAILABLE');
    }
    await app.caller.tab.updateTitle({ id: tab.id, title: 'Kept' });
    expect(dataOf(tab.id)).toEqual(newer);
    await app.caller.tab.remove({ id: tab.id });
    expect(dataOf(tab.id)).toEqual(newer);
  });
});

describe('providerTabs.updateView', () => {
  it('keeps fullscreen, and null leaves it; a bad stored value reads as none', async () => {
    const connectionId = await postgresqlProfile();
    const tab = await app.caller.providerTabs.create({ connectionId, request: request() });
    expect((await providerTab(tab.id)).resultFullscreen).toBeUndefined();
    await app.caller.providerTabs.updateView({ tabId: tab.id, patch: { resultFullscreen: 'tab' } });
    expect(await providerTab(tab.id)).toMatchObject({ resultFullscreen: 'tab', view: 'table' });
    await app.caller.providerTabs.updateView({
      tabId: tab.id,
      patch: { resultFullscreen: 'window' }
    });
    expect((await providerTab(tab.id)).resultFullscreen).toBe('window');
    // A clone takes the view state, fullscreen with it.
    const clone = await app.caller.tab.clone({ id: tab.id });
    expect(dataOf(clone.id)['resultFullscreen']).toBe('window');
    await app.caller.providerTabs.updateView({ tabId: tab.id, patch: { resultFullscreen: null } });
    expect(dataOf(tab.id)).not.toHaveProperty('resultFullscreen');
    expect((await providerTab(tab.id)).resultFullscreen).toBeUndefined();
    const refused = await rejection<TrpcError>(
      app.caller.providerTabs.updateView({
        tabId: tab.id,
        patch: { resultFullscreen: 'screen' } as never
      })
    );
    expect(refused.code).toBe('BAD_REQUEST');
    setData(tab.id, { ...dataOf(tab.id), resultFullscreen: 'screen' });
    expect((await providerTab(tab.id)).resultFullscreen).toBeUndefined();
  });

  it('writes the table and the editor state, and leaves the request and its revision', async () => {
    const connectionId = await postgresqlProfile();
    const tab = await app.caller.providerTabs.create({ connectionId, request: request() });
    const table = {
      columnOrder: ['b', 'a'],
      columnWidths: { a: 120 },
      pinnedColumns: ['a'],
      pageSize: 50
    };
    setData(tab.id, {
      ...dataOf(tab.id),
      table: { ...(dataOf(tab.id)['table'] as object), sort: 'a' }
    });
    const watch = events();
    await app.caller.providerTabs.updateView({ tabId: tab.id, patch: { table } });
    watch.stop();
    expect(await providerTab(tab.id)).toMatchObject({
      table,
      request: request(),
      requestRevision: 1
    });
    // A table key a newer build stored stays, and other windows learn.
    expect(dataOf(tab.id)['table']).toMatchObject({ sort: 'a', pageSize: 50 });
    expect(watch.seen).toContainEqual({
      type: 'workspace:tab-updated',
      payload: { tabId: tab.id, changes: { table } }
    });
    const empty = await rejection<TrpcError>(
      app.caller.providerTabs.updateView({ tabId: tab.id, patch: {} })
    );
    expect(empty.code).toBe('BAD_REQUEST');
    // The view and the cap the client shows.
    await app.caller.providerTabs.updateView({
      tabId: tab.id,
      patch: { view: 'raw', resultLimit: 5000 }
    });
    expect(await providerTab(tab.id)).toMatchObject({ view: 'raw', resultLimit: 5000 });
    for (const patch of [{ view: 'plan' }, { resultLimit: 0 }, { resultLimit: 10_001 }]) {
      const refused = await rejection<TrpcError>(
        app.caller.providerTabs.updateView({ tabId: tab.id, patch: patch as never })
      );
      expect(refused.code).toBe('BAD_REQUEST');
    }
    // A stored view this build does not know falls back to the table, alone.
    setData(tab.id, { ...dataOf(tab.id), view: 'plan' });
    expect(await providerTab(tab.id)).toMatchObject({ view: 'table', resultLimit: 5000 });
    // Strict and bounded.
    for (const patch of [
      { table: { ...table, sort: 'x' } },
      { table: { ...table, pageSize: 20_000 } },
      { table: { ...table, columnOrder: Array.from({ length: 1601 }, (_, i) => `c${i}`) } },
      { editorState: { selectionStart: 0, selectionEnd: 0, scrollTop: 0, extra: 1 } }
    ]) {
      const refused = await rejection<TrpcError>(
        app.caller.providerTabs.updateView({ tabId: tab.id, patch: patch as never })
      );
      expect(refused.code).toBe('BAD_REQUEST');
    }
    const title = await rejection<TrpcError>(
      app.caller.providerTabs.create({ connectionId, request: request(), title: 'x'.repeat(501) })
    );
    expect(title.code).toBe('BAD_REQUEST');
  });

  it('the chart view and its configuration keep', async () => {
    const connectionId = await postgresqlProfile();
    const tab = await app.caller.providerTabs.create({ connectionId, request: request() });
    const chart = { chartType: 'bar', xAxisField: 'region', aggregation: 'count' } as const;
    // Each half writes alone: the configuration, then the view that shows it.
    await app.caller.providerTabs.updateView({ tabId: tab.id, patch: { chart } });
    expect(await providerTab(tab.id)).toMatchObject({ view: 'table', chart });
    await app.caller.providerTabs.updateView({ tabId: tab.id, patch: { view: 'chart' } });
    expect(await providerTab(tab.id)).toMatchObject({ view: 'chart', chart });
    // Both in one patch.
    const both = await app.caller.providerTabs.create({ connectionId, request: request() });
    await app.caller.providerTabs.updateView({ tabId: both.id, patch: { view: 'chart', chart } });
    expect(await providerTab(both.id)).toMatchObject({ view: 'chart', chart });
    // Another view keeps the chart for a return to Chart.
    await app.caller.providerTabs.updateView({ tabId: tab.id, patch: { view: 'table' } });
    expect(await providerTab(tab.id)).toMatchObject({ view: 'table', chart });
    // A bad stored chart reads as none, alone.
    setData(tab.id, { ...dataOf(tab.id), chart: { chartType: 'donut' } });
    const read = await providerTab(tab.id);
    expect(read.chart).toBeUndefined();
    expect(read.view).toBe('table');
    // A draft opens on a chart, as a favorite of one opens.
    const opened = await app.caller.providerTabs.create({
      connectionId,
      request: request(),
      view: 'chart',
      chart
    });
    expect(await providerTab(opened.id)).toMatchObject({ view: 'chart', chart });
  });

  it('the table state keeps its column signature key; another form is refused', async () => {
    const connectionId = await postgresqlProfile();
    const tab = await app.caller.providerTabs.create({ connectionId, request: request() });
    const table = {
      columnOrder: [],
      columnWidths: { c0: 222 },
      pinnedColumns: [],
      pageSize: 100,
      columnSignature: '0123456789abcdef'
    };
    await app.caller.providerTabs.updateView({ tabId: tab.id, patch: { table } });
    expect((await providerTab(tab.id)).table).toEqual(table);
    for (const columnSignature of ['0123456789ABCDEF', '0123', 'x'.repeat(16)]) {
      const refused = await rejection<TrpcError>(
        app.caller.providerTabs.updateView({
          tabId: tab.id,
          patch: { table: { ...table, columnSignature } }
        })
      );
      expect(refused.code).toBe('BAD_REQUEST');
    }
  });
});

describe('restore, clone and the MongoDB setters', () => {
  it('a restart restores the draft with no connection and no SQL run', async () => {
    const connectionId = await postgresqlProfile();
    const tab = await app.caller.providerTabs.create({ connectionId, request: request() });
    await app.caller.providerTabs.updateRequest({
      tabId: tab.id,
      expectedRequestRevision: 1,
      request: request('SELECT 2')
    });
    const next = await createTestApp(
      `provider-tabs-next-${Math.random().toString(36).slice(2, 8)}`,
      {
        storePath: app.dbPath
      }
    );
    try {
      const workspace = await next.caller.workspace.get();
      expect(workspace.tabs[tab.id]).toMatchObject({
        type: 'provider-query',
        request: request('SELECT 2'),
        requestRevision: 2
      });
      expect(next.operationsModel.getAll()).toEqual([]);
    } finally {
      await next.cleanup();
    }
  });

  it('a clone gets a new ID and revision 1, and copies the request and the view', async () => {
    const connectionId = await postgresqlProfile();
    const tab = await app.caller.providerTabs.create({ connectionId, request: request() });
    await app.caller.providerTabs.updateRequest({
      tabId: tab.id,
      expectedRequestRevision: 1,
      request: request('SELECT 2')
    });
    const table = { columnOrder: ['a'], columnWidths: {}, pinnedColumns: [], pageSize: 25 };
    await app.caller.providerTabs.updateView({ tabId: tab.id, patch: { table } });
    const clone = await app.caller.tab.clone({ id: tab.id });
    expect(clone.id).not.toBe(tab.id);
    expect(await providerTab(clone.id)).toMatchObject({
      title: 'SQL query (copy)',
      request: request('SELECT 2'),
      requestRevision: 1,
      table,
      origin: 'user'
    });
    // The clone saves on its own revisions.
    expect(
      await app.caller.providerTabs.updateRequest({
        tabId: clone.id,
        expectedRequestRevision: 1,
        request: request('SELECT 3')
      })
    ).toEqual({ status: 'saved', requestRevision: 2 });
    expect((await providerTab(tab.id)).request.text).toBe('SELECT 2');
  });

  it('a MongoDB setter does not write a provider tab', async () => {
    const connectionId = await postgresqlProfile();
    const tab = await app.caller.providerTabs.create({ connectionId, request: request() });
    const before = dataOf(tab.id);
    expect(await app.caller.tab.setCode({ id: tab.id, code: 'db.x.find()' })).toEqual({
      status: 'missing'
    });
    await app.caller.tab.setViewType({ id: tab.id, viewType: 'tree' }).catch(() => {});
    await app.caller.tab.setContent({ id: tab.id, content: 'x' }).catch(() => {});
    expect(dataOf(tab.id)).toEqual(before);
    // The repository refuses a MongoDB merge on the row itself.
    const merge = await rejection<Error>(
      app.workspaceRepo.updateTab(tab.id, { code: 'db.x.find()', viewType: 'tree' } as never)
    );
    expect(merge.message).toContain('provider tab');
    expect(dataOf(tab.id)).toEqual(before);
  });
});

describe('MCP sees a provider tab', () => {
  it('lists it, reads its request and latest operation, and moves it like any tab', async () => {
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
    });
    const mcp = await app.connectMCP();
    const connectionId = await postgresqlProfile();
    const tab = await app.caller.providerTabs.create({
      connectionId,
      request: request('SELECT secret')
    });
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const result = (await mcp.callTool({ name, arguments: args })) as {
        content: Array<{ text?: string }>;
        isError?: boolean;
      };
      return { text: result.content[0]?.text ?? '', isError: result.isError === true };
    };
    const workspace = JSON.parse((await call('workspace_get')).text);
    expect(workspace.tabs[tab.id]).toMatchObject({
      type: 'provider-query',
      connectionId,
      requestRevision: tab.requestRevision
    });
    // No run yet, so no operation, and no MongoDB revision field.
    expect(workspace.tabs[tab.id].latestOperationId).toBeUndefined();
    expect(workspace.tabs[tab.id].codeRevision).toBeUndefined();
    const got = await call('tab_get', { tabId: tab.id });
    expect(got.isError).toBe(false);
    expect(JSON.parse(got.text)).toMatchObject({
      id: tab.id,
      type: 'provider-query',
      request: { text: 'SELECT secret' }
    });
    const all = await call('tab_search', { status: 'all' });
    expect(all.text).toContain(tab.id);
    // The query tab tools answer as for any tab that is not a query tab.
    for (const [name, args] of [
      ['tab_set_split', { editorSplitSize: 50 }],
      ['tab_set_fullscreen', { mode: 'tab' }]
    ] as const) {
      const answer = await call(name, { tabId: tab.id, ...args });
      expect({ name, ...answer }).toEqual({ name, text: 'Not a query tab', isError: true });
    }
    // `workspace_update` saves a draft's SQL by its revision; the same text keeps
    // the revision.
    const updated = await call('workspace_update', {
      tabId: tab.id,
      code: 'SELECT secret',
      expectedRevision: tab.requestRevision
    });
    expect(JSON.parse(updated.text)).toEqual({ updated: true, revision: tab.requestRevision });
    expect((await call('tab_activate', { tabId: tab.id })).isError).toBe(false);
    const reorder = await call('tab_reorder', { panelId: app.defaultPanelId, tabIds: [tab.id] });
    expect(reorder.isError).toBe(false);
    expect(reorder.text).toContain(tab.id);
    expect((await call('window_detach', { tabId: tab.id })).isError).toBe(false);
    expect((await call('window_list')).text).toContain(tab.id);
    expect((await call('window_reattach', { tabId: tab.id })).isError).toBe(false);
    const clone = await call('tab_clone', { tabId: tab.id });
    expect(clone.isError).toBe(false);
    expect(JSON.parse(clone.text)).toMatchObject({ type: 'provider-query' });
    expect((await call('tab_close', { tabId: tab.id })).text).toBe('Tab removed');
    expect((await call('tab_restore', { tabId: tab.id })).isError).toBe(false);
    // The tab keeps its request through all of it.
    expect((await providerTab(tab.id)).request.text).toBe('SELECT secret');
  });

  it('refuses a draft whose database is out of scope', async () => {
    const mcp = await app.connectMCP();
    const connectionId = await postgresqlProfile();
    const tab = await app.caller.providerTabs.create({
      connectionId,
      request: request('SELECT 1')
    });
    await app.caller.mcp.updateSettings({
      scope: { mode: 'selected', connections: [{ connectionId, databases: ['another'] }] }
    });
    const result = (await mcp.callTool({ name: 'tab_get', arguments: { tabId: tab.id } })) as {
      content: Array<{ text?: string }>;
      isError?: boolean;
    };
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('Out of MCP scope');
    const workspace = (await mcp.callTool({ name: 'workspace_get', arguments: {} })) as {
      content: Array<{ text?: string }>;
    };
    expect(workspace.content[0]?.text).not.toContain(tab.id);
    await app.caller.mcp.updateSettings({ scope: { mode: 'all', connections: [] } });
  });
});

describe('providerTabs.analyzeSql', () => {
  const at = (offset: number) => ({
    selectionStart: offset,
    selectionEnd: offset,
    cursorOffset: offset
  });

  it('answers the analysis with no profile and no connection', async () => {
    const text = 'SELECT 1; SHOW search_path';
    const analysis = await app.caller.providerTabs.analyzeSql({
      providerId: 'postgresql',
      text,
      requestRevision: 3,
      ...at(text.length)
    });
    expect(analysis.requestRevision).toBe(3);
    expect(analysis.statements.map((s) => [s.command, s.statementClass])).toEqual([
      ['SELECT', 'read'],
      ['SHOW', 'read']
    ]);
    expect(analysis.selection).toMatchObject({
      state: 'statement',
      statement: { command: 'SHOW' }
    });
  });

  it("answers ClickHouse's analysis through the same route", async () => {
    const text = "SELECT ';'; SET max_threads = 1";
    const analysis = await app.caller.providerTabs.analyzeSql({
      providerId: 'clickhouse',
      text,
      requestRevision: 2,
      ...at(text.length)
    });
    expect(analysis.statements.map((s) => [s.command, s.allowed, s.reasonCode])).toEqual([
      ['SELECT', true, undefined],
      ['SET', false, 'session-setting']
    ]);
    expect(analysis.selection).toMatchObject({ state: 'statement', statement: { command: 'SET' } });
  });

  it('refuses offsets outside the text and text over 1 MiB of UTF-8', async () => {
    const outside = await rejection<TrpcError>(
      app.caller.providerTabs.analyzeSql({
        providerId: 'postgresql',
        text: 'SELECT 1',
        requestRevision: 1,
        ...at(9)
      })
    );
    expect(outside.code).toBe('BAD_REQUEST');
    const negative = await rejection<TrpcError>(
      app.caller.providerTabs.analyzeSql({
        providerId: 'postgresql',
        text: 'SELECT 1',
        requestRevision: 1,
        ...at(-1)
      })
    );
    expect(negative.code).toBe('BAD_REQUEST');
    const caretOutside = await rejection<TrpcError>(
      app.caller.providerTabs.analyzeSql({
        providerId: 'postgresql',
        text: 'SELECT 1',
        requestRevision: 1,
        selectionStart: 0,
        selectionEnd: 0,
        cursorOffset: 9
      })
    );
    expect(caretOutside.code).toBe('BAD_REQUEST');
    // 2-byte characters: half a mebibyte of them is one mebibyte, and one more is over.
    const text = `SELECT '${'é'.repeat(512 * 1024)}'`;
    const over = await rejection<TrpcError>(
      app.caller.providerTabs.analyzeSql({
        providerId: 'postgresql',
        text,
        requestRevision: 1,
        ...at(0)
      })
    );
    expect(over.code).toBe('BAD_REQUEST');
    // The control: the same length in 1-byte characters is inside the limit.
    const fits = await app.caller.providerTabs.analyzeSql({
      providerId: 'postgresql',
      text: `SELECT '${'e'.repeat(512 * 1024)}'`,
      requestRevision: 1,
      ...at(0)
    });
    expect(fits.statements).toHaveLength(1);
  });

  it('reads no tab and no profile', async () => {
    const caller = createCallerFactory(
      createProviderTabsRouter({
        workspaceModel: new Proxy(
          {},
          {
            get: () => {
              throw new Error('the route read the workspace');
            }
          }
        ) as never,
        providerOf: async () => {
          throw new Error('the route read a profile');
        },
        postgresqlAnalysis: { analyze: analyzePostgresqlSql }
      })
    )({});
    const analysis = await caller.analyzeSql({
      providerId: 'postgresql',
      text: 'SELECT 1',
      requestRevision: 1,
      ...at(0)
    });
    expect(analysis.statements).toHaveLength(1);
  });

  it('takes a text of exactly 1 MiB of UTF-8', async () => {
    const head = "SELECT '";
    const text = `${head}${'e'.repeat(SQL_SOURCE_BYTES - head.length - 1)}'`;
    expect(Buffer.byteLength(text, 'utf8')).toBe(SQL_SOURCE_BYTES);
    const analysis = await app.caller.providerTabs.analyzeSql({
      providerId: 'postgresql',
      text,
      requestRevision: 1,
      ...at(0)
    });
    expect(analysis.statements).toHaveLength(1);
  });

  it('takes a text over 16 KiB through the HTTP server: the text goes in the body', async () => {
    const server = createHttpServer({ authToken: 'route-token', router: app.router });
    try {
      const text = `SELECT 1 -- ${'😀'.repeat(10_000)}`;
      const response = await fetch(`http://127.0.0.1:${server.port}/trpc/providerTabs.analyzeSql`, {
        method: 'POST',
        headers: { authorization: 'Bearer route-token', 'content-type': 'application/json' },
        body: JSON.stringify(
          transformer.serialize({ providerId: 'postgresql', text, requestRevision: 1, ...at(0) })
        )
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as { result: { data: unknown } };
      const analysis = transformer.deserialize(body.result.data as never) as {
        statements: unknown[];
      };
      expect(analysis.statements).toHaveLength(1);
    } finally {
      server.stop(true);
    }
  });

  it('refuses when the build does not register PostgreSQL', async () => {
    const caller = createCallerFactory(
      createProviderTabsRouter({
        workspaceModel: {} as never,
        providerOf: async () => undefined,
        registry: createProviderRegistry([MONGODB_PROVIDER]),
        postgresqlAnalysis: { analyze: async () => ({}) as never }
      })
    )({});
    const error = await rejection<TrpcError>(
      caller.analyzeSql({
        providerId: 'postgresql',
        text: 'SELECT 1',
        requestRevision: 1,
        ...at(0)
      })
    );
    expect(error.code).toBe('PRECONDITION_FAILED');
  });

  it('a parser that did not load is PRECONDITION_FAILED with its bounded message', async () => {
    const failed = Object.assign(new Error('The PostgreSQL parser is unavailable (x).'), {
      code: 'PROVIDER_UNAVAILABLE'
    });
    const caller = createCallerFactory(
      createProviderTabsRouter({
        workspaceModel: {} as never,
        providerOf: async () => undefined,
        postgresqlAnalysis: {
          analyze: async () => {
            throw failed;
          }
        }
      })
    )({});
    const error = await rejection<TrpcError>(
      caller.analyzeSql({
        providerId: 'postgresql',
        text: 'SELECT 1',
        requestRevision: 1,
        ...at(0)
      })
    );
    expect([error.code, error.message]).toEqual([
      'PRECONDITION_FAILED',
      'The PostgreSQL parser is unavailable (x).'
    ]);
  });
});

describe('a provider tab reads its stored result', () => {
  const stored = {
    version: 1,
    providerId: 'postgresql',
    operationId: 'op-stored',
    requestDigest: 'digest',
    status: 'success',
    executedAt: '2026-10-21T00:00:00.000Z',
    executionTimeMs: 2,
    connectionTimeMs: 1,
    resultLimit: 1000,
    statementClass: 'read',
    command: 'SELECT',
    payload: {
      kind: 'tabular',
      columns: [
        {
          id: 'c0',
          ordinal: 0,
          name: 'n',
          typeOid: 20,
          typeName: 'int8',
          format: 'postgres-text',
          category: 'integer'
        }
      ],
      rows: [['9223372036854775807'], [null]],
      completeness: {
        rowsComplete: true,
        valuesComplete: true,
        reason: 'complete',
        continuation: null,
        rerunRequired: false
      }
    }
  };
  const store = (tabId: string, value: unknown) =>
    app.sqlite
      .query('INSERT INTO tab_results (tab_id, result, updated_at) VALUES (?, ?, ?)')
      .run(tabId, JSON.stringify(value), Date.now());
  const rowOf = (tabId: string) =>
    (
      app.sqlite.query('SELECT result FROM tab_results WHERE tab_id = ?').get(tabId) as {
        result: string;
      }
    ).result;

  it('tab.get carries the result with its exact values; the workspace shell does not', async () => {
    const connectionId = await postgresqlProfile();
    const tab = await app.caller.providerTabs.create({ connectionId, request: request() });
    store(tab.id, stored);
    expect((await providerTab(tab.id)).result).toEqual(stored as never);
    const workspace = await app.caller.workspace.get();
    const shell = workspace.tabs[tab.id] as unknown as { id: string; result?: unknown };
    // The value, not `'result' in`: the direct caller keeps a key set to `undefined`, and the
    // HTTP link drops it, so only the value says what a client receives.
    expect(shell.id).toBe(tab.id);
    expect(shell.result).toBeUndefined();
  });

  it('a result of another version or shape reads as unavailable, and its row stays', async () => {
    const connectionId = await postgresqlProfile();
    for (const [value, unavailable] of [
      [{ ...stored, version: 2 }, 'version'],
      [{ ...stored, statementClass: 'dml' }, 'invalid']
    ] as const) {
      const tab = await app.caller.providerTabs.create({ connectionId, request: request() });
      store(tab.id, value);
      const before = rowOf(tab.id);
      expect((await providerTab(tab.id)).result).toEqual({ unavailable });
      expect(rowOf(tab.id)).toBe(before);
    }
  });

  it('a clone holds no result, in the answer, the event and the disk', async () => {
    const connectionId = await postgresqlProfile();
    const tab = await app.caller.providerTabs.create({ connectionId, request: request() });
    store(tab.id, stored);
    const events: unknown[] = [];
    const off = subscribe((event) => {
      if (event.type === 'workspace:tab-added') events.push(event.payload);
    });
    try {
      const clone = await app.caller.tab.clone({ id: tab.id });
      expect((clone as { result?: unknown }).result).toBeUndefined();
      expect(events).toHaveLength(1);
      expect((events[0] as { tab: { result?: unknown } }).tab.result).toBeUndefined();
      expect((await providerTab((clone as { id: string }).id)).result).toBeUndefined();
      // The source keeps its own result.
      expect((await providerTab(tab.id)).result).toEqual(stored as never);
    } finally {
      off();
    }
  });

  it('a tab with no stored result has no result field', async () => {
    const connectionId = await postgresqlProfile();
    const tab = await app.caller.providerTabs.create({ connectionId, request: request() });
    expect((await providerTab(tab.id)).result).toBeUndefined();
  });
});

describe('providerTabs.sourceRelation', () => {
  const column = (id: string, relationOid?: string) => ({
    id,
    ordinal: Number(id.slice(1)),
    name: id,
    typeOid: 23,
    typeName: 'int4',
    format: 'postgres-text',
    category: 'integer',
    ...(relationOid ? { source: { relationOid, attributeNumber: 1 } } : {})
  });
  const tabWith = (columns: unknown[]) =>
    ({
      id: 'tab-1',
      type: 'provider-query',
      connectionId: 'pg',
      providerId: 'postgresql',
      request: request('SELECT 1', { database: 'run_db' }),
      requestRevision: 1,
      result: { operationId: 'op-1', payload: { kind: 'tabular', columns, rows: [] } }
    }) as unknown as ProviderQueryTab;
  const located = {
    version: 1,
    providerId: 'postgresql',
    kind: 'view',
    database: 'run_db',
    schema: 'public',
    name: 'v'
  } as const;
  function callerOf(
    tab: ProviderQueryTab,
    relationOf: (connectionId: string, database: string, oid: string) => Promise<unknown>,
    resultSources: (...args: unknown[]) => Promise<unknown> = async () => []
  ) {
    return createCallerFactory(
      createProviderTabsRouter({
        workspaceModel: { getTab: async () => tab } as never,
        providerOf: async () => 'postgresql',
        postgresqlCatalog: {
          describe: async () => ({}) as never,
          relationOf: relationOf as never,
          resultSources: resultSources as never
        }
      })
    )({});
  }

  it("resolves the columns' one OID in the request's database", async () => {
    const calls: unknown[] = [];
    const caller = callerOf(tabWith([column('c0', '42'), column('c1', '42')]), async (...args) => {
      calls.push(args);
      return located;
    });
    expect(await caller.sourceRelation({ tabId: 'tab-1', operationId: 'op-1' })).toEqual(located);
    expect(calls).toEqual([['pg', 'run_db', '42']]);
  });

  it('refuses another result, mixed or missing sources, and an OID the database lost', async () => {
    const found = async () => located;
    const cases = [
      [tabWith([column('c0', '42')]), 'op-2', found, 'CONFLICT'],
      [tabWith([column('c0', '42'), column('c1', '43')]), 'op-1', found, 'BAD_REQUEST'],
      [tabWith([column('c0', '42'), column('c1')]), 'op-1', found, 'BAD_REQUEST'],
      [tabWith([column('c0'), column('c1', '42')]), 'op-1', found, 'BAD_REQUEST'],
      [tabWith([]), 'op-1', found, 'BAD_REQUEST'],
      [tabWith([column('c0', '42')]), 'op-1', async () => null, 'NOT_FOUND']
    ] as const;
    for (const [tab, operationId, relationOf, code] of cases) {
      const error = await rejection<TrpcError>(
        callerOf(tab, relationOf).sourceRelation({ tabId: 'tab-1', operationId })
      );
      expect(error.code).toBe(code);
    }
    const unavailable = { ...tabWith([]), result: { unavailable: 'version' } } as never;
    const error = await rejection<TrpcError>(
      callerOf(unavailable, found).sourceRelation({ tabId: 'tab-1', operationId: 'op-1' })
    );
    expect(error.code).toBe('CONFLICT');
  });

  it('maps a refused or changed catalog read as Browse does', async () => {
    for (const [thrown, code] of [
      [new StaleProfileRevisionError('pg'), 'CONFLICT'],
      [new CatalogParentError('denied', 'database'), 'FORBIDDEN'],
      [new CatalogParentError('missing', 'database'), 'NOT_FOUND']
    ] as const) {
      const caller = callerOf(tabWith([column('c0', '42')]), async () => {
        throw thrown;
      });
      const error = await rejection<TrpcError>(
        caller.sourceRelation({ tabId: 'tab-1', operationId: 'op-1' })
      );
      expect(error.code).toBe(code);
    }
  });

  it('a build with no PostgreSQL or no catalog refuses', async () => {
    const tab = tabWith([column('c0', '42')]);
    const noPostgresql = createCallerFactory(
      createProviderTabsRouter({
        workspaceModel: { getTab: async () => tab } as never,
        providerOf: async () => 'postgresql',
        registry: createProviderRegistry([MONGODB_PROVIDER])
      })
    )({});
    const refused = await rejection<TrpcError>(
      noPostgresql.sourceRelation({ tabId: 'tab-1', operationId: 'op-1' })
    );
    expect(providerErrorCode(refused.cause)).toBe('PROVIDER_UNAVAILABLE');
    const noCatalog = createCallerFactory(
      createProviderTabsRouter({
        workspaceModel: { getTab: async () => tab } as never,
        providerOf: async () => 'postgresql'
      })
    )({});
    const error = await rejection<TrpcError>(
      noCatalog.sourceRelation({ tabId: 'tab-1', operationId: 'op-1' })
    );
    expect(providerErrorCode(error.cause)).toBe('CAPABILITY_UNAVAILABLE');
  });
});

describe('providerTabs.resultSources', () => {
  const column = (id: string, source?: [string, number]) => ({
    id,
    ordinal: Number(id.slice(1)),
    name: id,
    typeOid: 23,
    typeName: 'int4',
    format: 'postgres-text',
    category: 'integer',
    ...(source ? { source: { relationOid: source[0], attributeNumber: source[1] } } : {})
  });
  const tabWith = (columns: unknown[]) =>
    ({
      id: 'tab-1',
      type: 'provider-query',
      connectionId: 'pg',
      providerId: 'postgresql',
      request: request('SELECT 1', { database: 'run_db' }),
      requestRevision: 1,
      result: { operationId: 'op-1', payload: { kind: 'tabular', columns, rows: [] } }
    }) as unknown as ProviderQueryTab;
  function callerOf(
    tab: ProviderQueryTab,
    resultSources: (...args: unknown[]) => Promise<unknown>,
    readMoreThanOnce?: (text: string) => Promise<ReadonlySet<number> | null>
  ) {
    return createCallerFactory(
      createProviderTabsRouter({
        workspaceModel: { getTab: async () => tab } as never,
        providerOf: async () => 'postgresql',
        postgresqlCatalog: {
          describe: async () => ({}) as never,
          relationOf: async () => null,
          resultSources: resultSources as never,
          ...(readMoreThanOnce ? { readMoreThanOnce } : {})
        }
      })
    )({});
  }

  it('marks the sources of a relation the statement reads more than once', async () => {
    const found = [
      { relationOid: '42', attributeNumber: 1, schema: 'sales', name: 'orders', column: 'id' },
      { relationOid: '43', attributeNumber: 1, schema: 'sales', name: 'customers', column: 'id' }
    ];
    const ran = (requestRevision: number) =>
      ({
        ...tabWith([column('c0', ['42', 1]), column('c1', ['43', 1])]),
        request: request('SELECT 1', { database: 'run_db' }),
        result: {
          operationId: 'op-1',
          requestRevision,
          statement: { sourceStartUtf16: 0, sourceEndUtf16: 8 },
          payload: {
            kind: 'tabular',
            columns: [column('c0', ['42', 1]), column('c1', ['43', 1])],
            rows: []
          }
        }
      }) as unknown as ProviderQueryTab;
    const texts: string[] = [];
    const reader = async (text: string) => {
      texts.push(text);
      return new Set([0]);
    };
    expect(
      await callerOf(ran(1), async () => found, reader).resultSources({
        tabId: 'tab-1',
        operationId: 'op-1'
      })
    ).toEqual({
      c0: { collection: 'sales.orders', column: 'id', repeated: true },
      c1: { collection: 'sales.customers', column: 'id' }
    });
    expect(texts).toEqual(['SELECT 1']);
    // A text changed since the run, or one the reader cannot read, marks every source.
    for (const [tab, read] of [
      [ran(0), reader],
      [ran(1), async () => null]
    ] as const) {
      expect(
        await callerOf(tab, async () => found, read).resultSources({
          tabId: 'tab-1',
          operationId: 'op-1'
        })
      ).toEqual({
        c0: { collection: 'sales.orders', column: 'id', repeated: true },
        c1: { collection: 'sales.customers', column: 'id', repeated: true }
      });
    }
  });

  it("names each sourced column's map node and column, with one read of the distinct pairs", async () => {
    const calls: unknown[][] = [];
    const tab = tabWith([
      column('c0', ['42', 1]),
      column('c1', ['42', 2]),
      column('c2'),
      column('c3', ['42', 1]),
      column('c4', ['43', 1]),
      column('c5', ['44', 3])
    ]);
    const caller = callerOf(tab, async (...args) => {
      calls.push(args.slice(0, 3));
      return [
        { relationOid: '42', attributeNumber: 1, schema: 'sales', name: 'orders', column: 'id' },
        {
          relationOid: '42',
          attributeNumber: 2,
          schema: 'sales',
          name: 'orders',
          column: 'customer_id'
        },
        {
          relationOid: '43',
          attributeNumber: 1,
          schema: 'Reporting',
          name: 'Monthly Sales',
          column: 'Month'
        }
      ];
    });
    expect(await caller.resultSources({ tabId: 'tab-1', operationId: 'op-1' })).toEqual({
      c0: { collection: 'sales.orders', column: 'id' },
      c1: { collection: 'sales.orders', column: 'customer_id' },
      c3: { collection: 'sales.orders', column: 'id' },
      c4: { collection: '"Reporting"."Monthly Sales"', column: 'Month' }
    });
    expect(calls).toEqual([
      [
        'pg',
        'run_db',
        [
          { relationOid: '42', attributeNumber: 1 },
          { relationOid: '42', attributeNumber: 2 },
          { relationOid: '43', attributeNumber: 1 },
          { relationOid: '44', attributeNumber: 3 }
        ]
      ]
    ]);
  });

  it('a result with no source reads nothing; another result and a refused read are refused', async () => {
    let reads = 0;
    const counted = async () => {
      reads++;
      return [];
    };
    expect(
      await callerOf(tabWith([column('c0')]), counted).resultSources({
        tabId: 'tab-1',
        operationId: 'op-1'
      })
    ).toEqual({});
    expect(reads).toBe(0);
    const changed = await rejection<TrpcError>(
      callerOf(tabWith([column('c0', ['42', 1])]), counted).resultSources({
        tabId: 'tab-1',
        operationId: 'op-2'
      })
    );
    expect(changed.code).toBe('CONFLICT');
    const denied = await rejection<TrpcError>(
      callerOf(tabWith([column('c0', ['42', 1])]), async () => {
        throw new CatalogParentError('denied', 'database');
      }).resultSources({ tabId: 'tab-1', operationId: 'op-1' })
    );
    expect(denied.code).toBe('FORBIDDEN');
  });
});
