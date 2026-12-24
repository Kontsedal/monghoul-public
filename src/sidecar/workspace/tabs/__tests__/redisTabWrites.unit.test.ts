import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { RedisTab } from '@shared/types';
import { subscribe } from '@sidecar/platform/eventBus';
import type { CommandRunInput } from '@sidecar/providers/command/commandProviders';
import { redisCommandAdaptersOf } from '@sidecar/providers/command/redisCommandAdapter';
import {
  createProviderRegistry,
  MONGODB_PROVIDER,
  providerRegistry
} from '@sidecar/providers/providerRegistry';
import { TabUnavailableError } from '@sidecar/providers/providerUnavailable';
import { createRedisTabsRouter } from '@sidecar/query/redisTabs/redisTabs';
import { NO_COMMAND_TEXT } from '@sidecar/query/redisTabs/redisTabsRun';
import { createCallerFactory } from '@sidecar/trpc';
import { RedisTabNotFoundError } from '@sidecar/workspace/tabs/redisTabWrites';
import { searchTabs } from '@sidecar/workspace/tabs/tabSearch';
import { WorkspaceModel } from '@sidecar/workspace/workspaceModel';
import { WorkspaceRepository } from '@sidecar/workspace/workspaceRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';
import { rejection } from '@tests/helpers/rejection';

/**
 * The Redis key browser tab's writes and routes: one keys tab a database, focused by a second open;
 * the filter bar's four fields merged into the stored row; no route takes keys or a cursor; a build
 * or a profile with no Redis makes no tab.
 */

let dbPath: string;
let sqlite: ReturnType<typeof createTestDatabase>['sqlite'];
let repo: WorkspaceRepository;
let model: WorkspaceModel;
let db: ReturnType<typeof createTestDatabase>['db'];

beforeEach(() => {
  const ctx = createTestDatabase('redis-tab-writes');
  dbPath = ctx.path;
  sqlite = ctx.sqlite;
  db = ctx.db;
  repo = new WorkspaceRepository(ctx.db);
  model = new WorkspaceModel(repo);
  const layout = JSON.stringify({ type: 'panel', panelId: 'p1' });
  ctx.sqlite.exec(`
    INSERT INTO workspace (id, layout, active_panel_id, created_at, updated_at)
    VALUES (1, '${layout}', 'p1', ${Date.now()}, ${Date.now()});
    INSERT INTO panels (id, name, active_tab_id, created_at, updated_at)
    VALUES ('p1', NULL, NULL, ${Date.now()}, ${Date.now()});
  `);
});

afterEach(() => {
  cleanupTestDatabase(dbPath);
});

const rowData = (tabId: string) =>
  JSON.parse(
    (sqlite.query('SELECT data FROM tabs WHERE id = ?').get(tabId) as { data: string }).data
  ) as Record<string, unknown>;

describe('openRedisKeysTab', () => {
  it('adds a keys tab with the default filter, and a second open of its database focuses it', async () => {
    const first = await model.redisTabs.openKeys({ connectionId: 'r1', database: 3 });
    expect(first.existed).toBe(false);
    expect(first.tab).toMatchObject({
      type: 'redis',
      title: 'db3 keys',
      connectionId: 'r1',
      providerId: 'redis',
      database: '3',
      view: 'keys',
      keys: { pattern: '*', listMode: 'list' }
    });
    const again = await model.redisTabs.openKeys({ connectionId: 'r1', database: 3 });
    expect(again).toMatchObject({ existed: true, tab: { id: first.tab.id } });
    // Another database, or another profile, is a tab of its own.
    const other = await model.redisTabs.openKeys({ connectionId: 'r1', database: 4 });
    const profile = await model.redisTabs.openKeys({ connectionId: 'r2', database: 3 });
    expect(new Set([first.tab.id, other.tab.id, profile.tab.id]).size).toBe(3);
  });

  it('a console tab of the database, a closed keys tab and an unreadable row are not reused', async () => {
    const now = Date.now();
    const console = JSON.stringify({
      version: 1,
      connectionId: 'r1',
      providerId: 'redis',
      database: '0',
      view: 'console',
      console: { text: 'PING', requestRevision: 1 }
    });
    const keys = JSON.stringify({
      version: 1,
      connectionId: 'r1',
      providerId: 'redis',
      database: '0',
      view: 'keys'
    });
    const unreadable = JSON.stringify({ version: 9, connectionId: 'r1', database: '0' });
    sqlite.exec(`
      INSERT INTO tabs (id, type, title, "order", panel_id, data, closed_at, created_at, updated_at)
      VALUES
        ('c1', 'redis', 'Console', 0, 'p1', '${console}', NULL, ${now}, ${now}),
        ('k-closed', 'redis', 'Closed', 1, 'p1', '${keys}', ${now}, ${now}, ${now}),
        ('bad', 'redis', 'Bad', 2, 'p1', '${unreadable}', NULL, ${now}, ${now});
    `);
    const opened = await model.redisTabs.openKeys({ connectionId: 'r1', database: 0 });
    expect(opened.existed).toBe(false);
    expect(['c1', 'k-closed', 'bad']).not.toContain(opened.tab.id);
  });
});

describe('saveRedisKeysView', () => {
  it('merges the four fields into the stored row and drops a type or a separator left out', async () => {
    const { tab } = await model.redisTabs.openKeys({ connectionId: 'r1', database: 0 });
    await model.redisTabs.saveKeysView(tab.id, {
      pattern: 'user:*',
      typeFilter: 'hash',
      listMode: 'grouped',
      separator: ':'
    });
    expect(rowData(tab.id)['keys']).toEqual({
      pattern: 'user:*',
      typeFilter: 'hash',
      listMode: 'grouped',
      separator: ':'
    });
    // A field a newer build stored stays; the patch decides the four.
    sqlite.exec(
      `UPDATE tabs SET data = json_set(data, '$.keys.newer', 'kept') WHERE id = '${tab.id}'`
    );
    await model.redisTabs.saveKeysView(tab.id, { pattern: '*', listMode: 'list' });
    expect(rowData(tab.id)['keys']).toEqual({ pattern: '*', listMode: 'list', newer: 'kept' });
    const read = (await repo.getTab(tab.id)) as RedisTab;
    expect(read.keys).toEqual({ pattern: '*', listMode: 'list' });
  });

  it('refuses a gone tab, an unreadable row and a SQL draft', async () => {
    expect(
      await rejection(model.redisTabs.saveKeysView('none', { pattern: '*', listMode: 'list' }))
    ).toBeInstanceOf(RedisTabNotFoundError);
    const now = Date.now();
    const unreadable = JSON.stringify({ version: 9, connectionId: 'r1', database: '0' });
    sqlite.exec(`
      INSERT INTO tabs (id, type, title, "order", panel_id, data, closed_at, created_at, updated_at)
      VALUES
        ('bad', 'redis', 'Bad', 0, 'p1', '${unreadable}', NULL, ${now}, ${now}),
        ('sql', 'provider-query', 'SQL', 1, 'p1', '{}', NULL, ${now}, ${now});
    `);
    expect(
      await rejection(model.redisTabs.saveKeysView('bad', { pattern: '*', listMode: 'list' }))
    ).toBeInstanceOf(TabUnavailableError);
    expect(rowData('bad')).toEqual(JSON.parse(unreadable));
    expect(
      await rejection(model.redisTabs.saveKeysView('sql', { pattern: '*', listMode: 'list' }))
    ).toBeInstanceOf(RedisTabNotFoundError);
  });
});

describe('the redisTabs routes', () => {
  const callerOf = (
    providerOf: (id: string) => Promise<string | undefined>,
    registry?: ReturnType<typeof createProviderRegistry>
  ) =>
    createCallerFactory(
      createRedisTabsRouter({
        workspaceModel: model,
        providerOf,
        ...(registry ? { registry } : {})
      })
    )({});

  it('opens a Redis profile only, and a build with no Redis opens none', async () => {
    const redis = callerOf(async (id) =>
      id === 'pg' ? 'postgresql' : id === 'r1' ? 'redis' : undefined
    );
    expect((await redis.open({ connectionId: 'r1', database: 0 })).tab.view).toBe('keys');
    expect((await rejection(redis.open({ connectionId: 'pg', database: 0 }))).message).toContain(
      'is not a Redis connection'
    );
    expect((await rejection(redis.open({ connectionId: 'gone', database: 0 }))).message).toContain(
      'not found'
    );
    const mongoOnly = callerOf(async () => 'redis', createProviderRegistry([MONGODB_PROVIDER]));
    await rejection(mongoOnly.open({ connectionId: 'r1', database: 1 }));
    expect(sqlite.query("SELECT COUNT(*) AS n FROM tabs WHERE type = 'redis'").get()).toEqual({
      n: 1
    });
  });

  it('the filter bar takes its four fields and never a key or a cursor', async () => {
    const caller = callerOf(async () => 'redis');
    const { tab } = await caller.open({ connectionId: 'r1', database: 0 });
    await caller.updateKeys({ tabId: tab.id, keys: { pattern: 'a*', listMode: 'list' } });
    expect(rowData(tab.id)['keys']).toEqual({ pattern: 'a*', listMode: 'list' });
    await rejection(
      caller.updateKeys({
        tabId: tab.id,
        keys: { pattern: '*', listMode: 'list', cursor: '42' } as never
      })
    );
    // A separator the grouped list cannot split on is refused.
    await rejection(
      caller.updateKeys({
        tabId: tab.id,
        keys: { pattern: '*', listMode: 'grouped', separator: '::' as never }
      })
    );
    // A type the saved row would refuse is refused at the route.
    await rejection(
      caller.updateKeys({
        tabId: tab.id,
        keys: { pattern: '*', listMode: 'list', typeFilter: 'a b' }
      })
    );
    expect(
      (
        await rejection(
          caller.updateKeys({ tabId: 'none', keys: { pattern: '*', listMode: 'list' } })
        )
      ).message
    ).toContain('not found');
  });
});

describe('the console writes', () => {
  it('each open adds a console at revision 1, titled by its database', async () => {
    const first = await model.redisTabs.openConsole({ connectionId: 'r1', database: 3 });
    const second = await model.redisTabs.openConsole({ connectionId: 'r1', database: 3 });
    expect(first.id).not.toBe(second.id);
    expect([first.title, first.view, first.console]).toEqual([
      'db3 console',
      'console',
      { text: '', requestRevision: 1 }
    ]);
    expect(first).not.toHaveProperty('origin');
  });

  it("a favorite's console holds its link; a database change keeps a given title", async () => {
    const linked = await model.redisTabs.openConsole({
      connectionId: 'r1',
      database: 0,
      text: 'GET a',
      title: 'Session lookup',
      favoriteId: 'fav-1'
    });
    expect(await model.getTab(linked.id)).toMatchObject({
      title: 'Session lookup',
      favoriteId: 'fav-1',
      console: { text: 'GET a', requestRevision: 1 }
    });
    await model.redisTabs.saveConsole(linked.id, 1, 'GET a', '4');
    expect(await model.getTab(linked.id)).toMatchObject({
      title: 'Session lookup',
      database: '4'
    });
  });

  it("an assistant's console holds its text, its title and the origin mcp", async () => {
    const tab = await model.redisTabs.openConsole({
      connectionId: 'r1',
      database: 2,
      text: 'HGETALL "user:42"',
      title: 'MCP Command',
      origin: 'mcp'
    });
    const stored = await model.getTab(tab.id);
    expect(stored).toMatchObject({
      title: 'MCP Command',
      origin: 'mcp',
      database: '2',
      console: { text: 'HGETALL "user:42"', requestRevision: 1 }
    });
  });

  it('a text save raises the revision once; an old revision conflicts with the stored text', async () => {
    const tab = await model.redisTabs.openConsole({ connectionId: 'r1', database: 0 });
    expect(await model.redisTabs.saveConsole(tab.id, 1, 'GET a')).toEqual({
      status: 'saved',
      requestRevision: 2
    });
    // The same text saves nothing new.
    expect(await model.redisTabs.saveConsole(tab.id, 2, 'GET a')).toEqual({
      status: 'saved',
      requestRevision: 2
    });
    expect(await model.redisTabs.saveConsole(tab.id, 1, 'GET b')).toEqual({
      status: 'conflict',
      code: 'REQUEST_CONFLICT',
      requestRevision: 2,
      text: 'GET a',
      database: '0'
    });
    expect(rowData(tab.id)['console']).toEqual({ text: 'GET a', requestRevision: 2 });
  });

  it('a database change clears the result, renames the tab and answers the run to stop', async () => {
    const tab = await model.redisTabs.openConsole({ connectionId: 'r1', database: 0 });
    await model.redisTabRuns.setExecuting(tab.id, 'op-1');
    sqlite
      .query('INSERT INTO tab_results (tab_id, result, updated_at) VALUES (?, ?, ?)')
      .run(tab.id, '{"version":1}', Date.now());
    expect(await model.redisTabs.saveConsole(tab.id, 1, '', '5')).toEqual({
      status: 'saved',
      requestRevision: 2,
      runToStop: 'op-1'
    });
    const row = sqlite.query('SELECT title, data FROM tabs WHERE id = ?').get(tab.id) as {
      title: string;
      data: string;
    };
    expect([row.title, JSON.parse(row.data).database]).toEqual(['db5 console', '5']);
    expect(
      sqlite.query('SELECT COUNT(*) AS n FROM tab_results WHERE tab_id = ?').get(tab.id)
    ).toEqual({ n: 0 });
  });

  it('a text save sends the whole console and reads nothing again; a database change does', async () => {
    const tab = await model.redisTabs.openConsole({ connectionId: 'r1', database: 0 });
    await model.redisTabs.saveConsoleView(tab.id, { resultView: 'chart' });
    const events: { type: string; payload: unknown }[] = [];
    const stop = subscribe((event) => events.push(event as never));
    try {
      await model.redisTabs.saveConsole(tab.id, 1, 'GET a');
      expect(events.map((event) => event.type)).toEqual(['workspace:tab-updated']);
      expect(events[0]?.payload).toEqual({
        tabId: tab.id,
        changes: { console: { text: 'GET a', requestRevision: 2, resultView: 'chart' } }
      });
      events.length = 0;
      await model.redisTabs.saveConsole(tab.id, 2, 'GET a', '3');
      expect(events.map((event) => event.type)).toEqual([
        'workspace:tab-updated',
        'tab:invalidate'
      ]);
      expect(events[0]?.payload).toMatchObject({
        changes: { title: 'db3 console', database: '3', console: { requestRevision: 3 } }
      });
    } finally {
      stop();
    }
  });

  it('a run of the database the tab left ends its mark and stores no result', async () => {
    const tab = await model.redisTabs.openConsole({ connectionId: 'r1', database: 0 });
    await model.redisTabs.saveConsole(tab.id, 1, 'GET a');
    await model.redisTabRuns.setExecuting(tab.id, 'op-1');
    await model.redisTabs.saveConsole(tab.id, 2, 'GET a', '4');
    const old = {
      version: 1,
      providerId: 'redis',
      operationId: 'op-1',
      requestDigest: 'd',
      status: 'success',
      executedAt: '2026-11-02T00:00:00.000Z',
      executionTimeMs: 1,
      connectionTimeMs: 1,
      database: '0',
      requestRevision: 2,
      commandClass: 'read',
      reply: { kind: 'null' },
      completeness: { complete: true, reason: 'complete' }
    } as const;
    expect(await model.redisTabRuns.setResult(tab.id, old, { operationId: 'op-1' })).toBe(true);
    expect(rowData(tab.id)['execution']).toBeUndefined();
    expect(
      sqlite.query('SELECT COUNT(*) AS n FROM tab_results WHERE tab_id = ?').get(tab.id)
    ).toEqual({ n: 0 });
    // A run of the new database stores.
    await model.redisTabRuns.setResult(
      tab.id,
      { ...old, operationId: 'op-2', database: '4', requestRevision: 3 },
      { operationId: 'op-2' }
    );
    expect(
      sqlite.query('SELECT COUNT(*) AS n FROM tab_results WHERE tab_id = ?').get(tab.id)
    ).toEqual({ n: 1 });
  });

  it('a view save keeps the text and a field a newer build wrote; a keys tab takes no console write', async () => {
    const tab = await model.redisTabs.openConsole({ connectionId: 'r1', database: 0 });
    sqlite.query('UPDATE tabs SET data = ? WHERE id = ?').run(
      JSON.stringify({
        ...rowData(tab.id),
        console: { text: 'GET a', requestRevision: 1, newer: 1 }
      }),
      tab.id
    );
    await model.redisTabs.saveConsoleView(tab.id, { resultView: 'tree', editorSplitSize: 40 });
    expect(rowData(tab.id)['console']).toEqual({
      text: 'GET a',
      requestRevision: 1,
      newer: 1,
      resultView: 'tree',
      editorSplitSize: 40
    });
    const { tab: keys } = await model.redisTabs.openKeys({ connectionId: 'r1', database: 0 });
    expect(await rejection(model.redisTabs.saveConsole(keys.id, 1, 'GET a'))).toBeInstanceOf(
      RedisTabNotFoundError
    );
    expect(
      await rejection(model.redisTabs.saveConsoleView(keys.id, { resultView: 'raw' }))
    ).toBeInstanceOf(RedisTabNotFoundError);
  });

  it('the tab search finds a console by its text and its database', async () => {
    const tab = await model.redisTabs.openConsole({ connectionId: 'r1', database: 7 });
    await model.redisTabs.saveConsole(tab.id, 1, 'HGETALL user:42');
    const found = await searchTabs(db, { query: 'user:42' });
    expect(found.map((row) => row.id)).toEqual([tab.id]);
    expect((await searchTabs(db, { dbName: '7' })).map((row) => row.id)).toContain(tab.id);
  });
});

describe('the console routes', () => {
  const ran: CommandRunInput[] = [];
  const stopped: string[] = [];
  let pending = false;
  const profile = {
    id: 'r1',
    providerId: 'redis',
    name: 'Cache',
    target: { connectionId: 'r1', revision: 2, config: { queryTimeoutMs: 9000 } },
    writeProtection: false,
    storeResultDocs: 'on'
  };
  const [adapter] = redisCommandAdaptersOf(providerRegistry, {
    profile: async () => profile as never,
    run: async (input) => {
      ran.push(input);
      return {
        state: 'completed',
        operationId: input.operationId,
        status: 'success',
        result: { status: 'success' },
        published: true
      } as never;
    }
  });
  const callerOf = (
    providerOf: (id: string) => Promise<string | undefined> = async () => 'redis'
  ) =>
    createCallerFactory(
      createRedisTabsRouter({
        workspaceModel: model,
        providerOf,
        commandProviders: { of: () => adapter },
        stopRun: (operationId) => {
          stopped.push(operationId);
          return true;
        },
        approvalBroker: {
          findByTabId: () => (pending ? ({ status: 'pending' } as never) : undefined)
        }
      })
    )({});
  beforeEach(() => {
    ran.length = 0;
    stopped.length = 0;
    pending = false;
  });

  async function consoleWith(text: string) {
    const caller = callerOf();
    const { tab } = await caller.openConsole({ connectionId: 'r1', database: 4 });
    await caller.saveConsole({ tabId: tab.id, expectedRequestRevision: 1, text });
    return { caller, tab };
  }
  const run = (
    over: Partial<Parameters<ReturnType<typeof callerOf>['execute']>[0]> & { tabId: string }
  ) =>
    callerOf().execute({
      expectedRequestRevision: 2,
      selectionStart: 0,
      selectionEnd: 0,
      cursorOffset: 0,
      operationId: 'op-run',
      ...over
    });

  it('opens a console of a Redis profile only', async () => {
    const caller = callerOf(async (id) => (id === 'pg' ? 'postgresql' : 'redis'));
    expect((await caller.openConsole({ connectionId: 'r1', database: 0 })).tab.view).toBe(
      'console'
    );
    expect(
      (await rejection(caller.openConsole({ connectionId: 'pg', database: 0 }))).message
    ).toContain('is not a Redis connection');
  });

  it('stores the chart view and its configuration (SO.S07d3b)', async () => {
    const { caller, tab } = await consoleWith('HGETALL h');
    const chart = {
      chartType: 'bar',
      xAxisField: 'entry',
      yAxisField: 'value',
      aggregation: 'sum'
    } as const;
    await caller.updateConsoleView({ tabId: tab.id, patch: { resultView: 'chart', chart } });
    const stored = (await model.getTab(tab.id)) as { console?: Record<string, unknown> };
    expect(stored.console).toMatchObject({ resultView: 'chart', chart });
  });

  it('a database change stops the run in flight', async () => {
    const caller = callerOf();
    const { tab } = await caller.openConsole({ connectionId: 'r1', database: 0 });
    await model.redisTabRuns.setExecuting(tab.id, 'op-9');
    expect(
      await caller.saveConsole({
        tabId: tab.id,
        expectedRequestRevision: 1,
        text: '',
        database: '2'
      })
    ).toEqual({ status: 'saved', requestRevision: 2 });
    expect(stopped).toEqual(['op-9']);
  });

  it('runs the command under the caret, on the tab database, with no argument in the policy', async () => {
    const { tab } = await consoleWith('GET a\nHGETALL secret-key');
    const answer = await run({ tabId: tab.id, cursorOffset: 8 });
    expect(answer).toEqual({
      operationId: 'op-run',
      status: 'success',
      result: { status: 'success' } as never,
      statement: { startUtf16: 6, endUtf16: 24 }
    });
    const [input] = ran;
    expect(input?.request).toEqual({
      version: 1,
      providerId: 'redis',
      kind: 'command',
      database: '4',
      text: 'HGETALL secret-key'
    });
    expect(input?.policy).toEqual({
      commandClass: 'read',
      command: 'HGETALL',
      logOrigin: 'user',
      requestRevision: 2
    });
    expect(input?.executionOptions.timeoutMs).toBe(9000);
    expect(input?.tabId).toBe(tab.id);
  });

  it('a refused text still reaches the run, named by a known command word, with no argument', async () => {
    const { tab } = await consoleWith('KEYS secret*');
    await run({ tabId: tab.id });
    expect([ran[0]?.request.text, ran[0]?.policy]).toEqual([
      'KEYS secret*',
      // `refused`: the executor refuses it even if its own plan takes the text.
      {
        commandClass: 'read',
        command: 'KEYS',
        logOrigin: 'user',
        requestRevision: 2,
        refused: true
      }
    ]);
    // A first word the table does not know may be a password: the run is named "Redis".
    const other = await consoleWith('hunter2 secret');
    await run({ tabId: other.tab.id, operationId: 'op-other' });
    expect(ran[1]?.policy).toEqual({
      commandClass: 'read',
      command: 'Redis',
      logOrigin: 'user',
      requestRevision: 2,
      refused: true
    });
  });

  it('refuses a stale revision, offsets past the text, no command, a review and a keys tab', async () => {
    const { tab } = await consoleWith('GET a');
    expect((await rejection(run({ tabId: tab.id, expectedRequestRevision: 1 }))).message).toContain(
      'revision'
    );
    expect((await rejection(run({ tabId: tab.id, cursorOffset: 99 }))).message).toContain(
      'inside the saved text'
    );
    const blank = await consoleWith('   ');
    expect((await rejection(run({ tabId: blank.tab.id }))).message).toBe(NO_COMMAND_TEXT);
    pending = true;
    await rejection(run({ tabId: tab.id }));
    pending = false;
    const { tab: keys } = await callerOf().open({ connectionId: 'r1', database: 0 });
    expect((await rejection(run({ tabId: keys.id }))).message).toContain('not found');
    expect(ran).toEqual([]);
  });

  it('a build with no Redis run refuses', async () => {
    const { tab } = await consoleWith('GET a');
    const none = createCallerFactory(
      createRedisTabsRouter({
        workspaceModel: model,
        providerOf: async () => 'redis',
        commandProviders: { of: () => undefined }
      })
    )({});
    const error = await rejection(
      none.execute({
        tabId: tab.id,
        expectedRequestRevision: 2,
        selectionStart: 0,
        selectionEnd: 0,
        cursorOffset: 0,
        operationId: 'op-x'
      })
    );
    expect(error.message).toContain('does not run Redis commands');
  });
});
