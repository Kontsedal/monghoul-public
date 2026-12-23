import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { tabGetQuery } from '@renderer/data/queries/tab';
import {
  publishReviewedRequests,
  publishReviewedTabs,
  UNDER_REVIEW_RUN_HINT
} from '@renderer/features/aiActivity/reviewedTabs';
import {
  CONSOLE_ANALYSIS_MS,
  favoriteNameOf,
  type RedisConsoleApi
} from '@renderer/features/redis/console/redisConsole.controller';
import {
  loadRedisTabMembers,
  redisTabController
} from '@renderer/features/redis/redisTab.controller';
import { createAppEvents } from '@renderer/platform/events';
import type { SqlMarker, SqlStatementMark } from '@renderer/platform/services/platform';
import { chartViewParts } from '@renderer/results/views/chartView/chartView.load';
import { NO_CHECK_KEYS_TEXT } from '@renderer/workspace/providers/redis/openRedisCheck';
import type { RedisResult } from '@shared/providers/redis/redisResult';
import { writeConfirmationDigest } from '@shared/writeConfirmation';
import { fakeCommands } from '@tests/helpers/client/fakeCommands';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A Redis console's controller: the text and database through the console lane, a record from
 * elsewhere, a conflict, the run phase, Run and Stop through the Run action, the outcome and its
 * view, and the editor's marks.
 */

const result = (patch: Partial<RedisResult> = {}): RedisResult => ({
  version: 1,
  providerId: 'redis',
  operationId: 'op-0',
  requestDigest: 'd',
  status: 'success',
  executedAt: '2026-11-01T12:00:00.000Z',
  executionTimeMs: 1,
  connectionTimeMs: 1,
  database: '0',
  requestRevision: 2,
  command: 'GET',
  commandClass: 'read',
  reply: { kind: 'bulk', bytes: { base64: Buffer.from('v').toString('base64'), size: 1 } },
  completeness: { complete: true, reason: 'complete' },
  ...patch
});

function setup(patch: Record<string, unknown> = {}) {
  const tabId = `rc-${Math.random().toString(36).slice(2)}`;
  const stored = {
    id: tabId,
    type: 'redis',
    title: 'db0 console',
    connectionId: 'rd1',
    providerId: 'redis',
    database: '0',
    view: 'console',
    console: { text: 'GET a', requestRevision: 2 },
    ...patch
  } as Record<string, unknown>;
  const events = createAppEvents();
  const synced: string[] = [];
  events.editorCodeSync.on(({ code }) => synced.push(code));
  const buffer = new Map<string, string>();
  const markers: SqlMarker[][] = [];
  const statements: (readonly SqlStatementMark[] | null)[] = [];
  const saves: unknown[] = [];
  /** The order of the console's saves and the favorite writes. */
  const order: string[] = [];
  const views: unknown[] = [];
  const executes: unknown[] = [];
  const stops: unknown[] = [];
  const toast = { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() };
  const saveAnswers: unknown[] = [];
  const offsetListeners: Array<
    (offsets: { selectionStart: number; selectionEnd: number }) => void
  > = [];
  /** The range each execute answer names, and the editor's reveals. */
  const statement = { startUtf16: 0, endUtf16: 5 };
  const reveals: [number, number][] = [];
  const trpc = {
    tab: {
      get: { query: vi.fn(async () => ({ ...stored })) },
      stopOperation: { mutate: vi.fn(async (vars: unknown) => stops.push(vars)) }
    },
    providerProfiles: {
      list: {
        query: async () => [
          {
            id: 'rd1',
            providerId: 'redis',
            name: 'Sessions',
            color: '#e5484d',
            sortOrder: 0,
            configRevision: 1,
            availability: 'available'
          }
        ]
      }
    },
    operations: { listOperations: { query: async () => [] } },
    favoriteQueries: {
      addFromTab: {
        mutate: vi.fn(async () => {
          order.push('add');
          return { id: 'fav-1', name: 'db0 console', code: 'GET b' };
        })
      },
      syncFromTab: {
        mutate: vi.fn(async () => {
          order.push('sync');
          return {};
        })
      }
    },
    providerCatalog: {
      redisListDatabases: {
        query: vi.fn(async () => ({ items: [{ name: '3' }, { name: '0' }, { name: '12' }] }))
      }
    },
    redisTabs: {
      saveConsole: {
        mutate: vi.fn(async (vars: { expectedRequestRevision: number }) => {
          saves.push(vars);
          order.push('save');
          return (
            saveAnswers.shift() ?? {
              status: 'saved',
              requestRevision: vars.expectedRequestRevision + 1
            }
          );
        })
      },
      updateConsoleView: { mutate: vi.fn(async (vars: unknown) => views.push(vars)) },
      execute: {
        mutate: vi.fn(async (vars: { operationId: string }) => {
          executes.push(vars);
          return {
            operationId: vars.operationId,
            status: 'success',
            result: result(),
            statement: { ...statement }
          };
        })
      }
    }
  };
  const deps = {
    commands: fakeCommands(() => deps),
    events,
    toast,
    trpc,
    confirm: { ask: async () => true },
    passwordPrompt: {},
    tips: { show: () => {} },
    features: { isVisible: () => true },
    editorBuffer: {
      getCode: (id: string) => buffer.get(id),
      setCode: (id: string, code: string) => buffer.set(id, code),
      sqlOffsets: () => ({ selectionStart: 2, selectionEnd: 2, cursorOffset: 2 }),
      onSqlOffsets: (
        _id: string,
        listener: (offsets: { selectionStart: number; selectionEnd: number }) => void
      ) => {
        offsetListeners.push(listener);
        return () => {};
      },
      setSqlMarkers: (_id: string, next: SqlMarker[]) => markers.push(next),
      setSqlStatements: (_id: string, list: readonly SqlStatementMark[] | null) =>
        statements.push(list),
      sqlStatements: () => statements.at(-1) ?? null,
      querySelection: () => undefined,
      revealSqlRange: (_id: string, start: number, end: number) => {
        reveals.push([start, end]);
        return true;
      }
    }
  };
  const host = defineController((ctx) => {
    const tabs = ctx.collection({
      source: signal([tabId]),
      keyOf: (id: string) => id,
      controller: redisTabController,
      propsOf: (id: string) => ({ tabId: id, initialActive: true })
    });
    return { tabs };
  });
  const c = createTestController(host, { deps: deps as never, props: undefined as never });
  const tab = () => c.api.tabs.items.peek()[0]?.api;
  const console_ = () => tab()?.console.peek() as RedisConsoleApi | undefined;
  return {
    c,
    tabId,
    stored,
    tab,
    console: console_,
    events,
    synced,
    buffer,
    markers,
    statements,
    saves,
    order,
    saveAnswers,
    views,
    executes,
    stops,
    toast,
    trpc,
    offsetListeners,
    statement,
    reveals,
    deps
  };
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(0);
};

describe('the Redis console controller', () => {
  // The console's controller loads with the first Redis tab shown, on real timers.
  // The members, and the chart's chunk, which makes the console's chart documents
  // (`chartView.load.ts`).
  beforeAll(() => Promise.all([loadRedisTabMembers(), chartViewParts.load()]));
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('a console tab attaches a console and no browser; a keys tab no console', async () => {
    const t = setup();
    await settle();
    expect(t.console()).toBeDefined();
    expect(t.tab()?.browser.peek()).toBeUndefined();
    expect(t.console()?.text.peek()).toBe('GET a');
    expect(t.buffer.get(t.tabId)).toBe('GET a');
    t.c.dispose();
    const keys = setup({
      view: 'keys',
      console: undefined,
      keys: { pattern: '*', listMode: 'list' }
    });
    await settle();
    expect(keys.console()).toBeUndefined();
    keys.c.dispose();
  });

  it('saves a typed text through the lane after 250 ms, and a database change at once', async () => {
    const t = setup();
    await settle();
    t.console()?.setText('GET b');
    expect(t.console()?.text.peek()).toBe('GET b');
    await vi.advanceTimersByTimeAsync(250);
    await settle();
    expect(t.saves).toEqual([
      { tabId: t.tabId, expectedRequestRevision: 2, text: 'GET b', database: '0' }
    ]);
    t.console()?.setDatabase('4');
    await settle();
    expect(t.saves.at(-1)).toEqual({
      tabId: t.tabId,
      expectedRequestRevision: 3,
      text: 'GET b',
      database: '4'
    });
    t.c.dispose();
  });

  it('runs through the Run action with the editor offsets; Stop goes through it too', async () => {
    const t = setup();
    await settle();
    expect(t.console()?.canRun.peek()).toBe(true);
    expect(await t.console()?.run()).toBe('ran');
    expect(t.executes).toEqual([
      expect.objectContaining({
        tabId: t.tabId,
        expectedRequestRevision: 2,
        selectionStart: 2,
        cursorOffset: 2
      })
    ]);
    t.events.queryExecuteStart.emit({ tabId: t.tabId, operationId: 'op-live' });
    expect(t.console()?.phase.peek()).toBe('running');
    expect(t.console()?.canRun.peek()).toBe(false);
    t.console()?.stop();
    await settle();
    expect(t.stops).toEqual([{ operationId: 'op-live' }]);
    t.c.dispose();
  });

  it("an assistant's command under review runs nothing and keeps its database", async () => {
    const t = setup();
    await settle();
    publishReviewedTabs(new Set([t.tabId]));
    try {
      expect(await t.console()?.run()).not.toBe('ran');
      expect(t.executes).toEqual([]);
      expect(t.toast.info).toHaveBeenCalledWith(UNDER_REVIEW_RUN_HINT);
      expect(t.console()?.toolbar.runTitle.peek()).toBe(UNDER_REVIEW_RUN_HINT);
      t.console()?.setDatabase('4');
      await settle();
      expect(t.console()?.database.peek()).toBe('0');
      expect(t.saves).toEqual([]);
    } finally {
      publishReviewedTabs(new Set());
    }
    t.c.dispose();
  });

  it('tells an edit of the command under review by its digest, not by the redacted card', async () => {
    const t = setup();
    await settle();
    const reviewDigest = await writeConfirmationDigest({
      connectionId: 'rd1',
      configRevision: 3,
      database: '0',
      code: 'GET a'
    });
    publishReviewedRequests(new Map([[t.tabId, { reviewDigest, configRevision: 3 }]]));
    try {
      // The digest is WebCrypto's, which answers on real time.
      const edited = (value: boolean) =>
        vi.waitFor(() => expect(t.console()?.editedFromReview.peek()).toBe(value));
      await settle();
      await edited(false);
      t.console()?.setText('GET b');
      await settle();
      await edited(true);
      // Typed back to what the assistant sent: no edit, as the claim's digest says.
      t.console()?.setText('GET a');
      await settle();
      await edited(false);
    } finally {
      publishReviewedRequests(new Map());
    }
    // No review: no edit.
    t.console()?.setText('GET c');
    await settle();
    expect(t.console()?.editedFromReview.peek()).toBe(false);
    t.c.dispose();
  });

  it('saves a favorite after the console lane writes the text on screen', async () => {
    const t = setup();
    await settle();
    expect(t.console()?.toolbar.toolbarVisible.peek().favorites).toBe(true);
    t.console()?.setText('GET b');
    // The writes after the add (the tab's title, the lists) need more fakes than this case has.
    await t
      .console()
      ?.toolbar.onSaveFavorite()
      .catch(() => {});
    await settle();
    // The lane's save of GET b comes first, then the favorite takes the stored text.
    expect(t.order.slice(0, 2)).toEqual(['save', 'add']);
    expect(t.saves.at(0)).toMatchObject({ text: 'GET b' });
    // A console with its default title names the favorite by its first command.
    expect(t.trpc.favoriteQueries.addFromTab.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'GET b' })
    );
    t.c.dispose();
  });

  it('favoriteNameOf: a given title stays; a default title takes the first command, cut at 60', () => {
    expect(favoriteNameOf('Sessions', 'GET a')).toBe('Sessions');
    expect(favoriteNameOf('db3 console', '\n  HGETALL user:1  \nGET b')).toBe('HGETALL user:1');
    expect(favoriteNameOf('db0 console', '   ')).toBe('db0 console');
    expect(favoriteNameOf('db0 console', `GET ${'k'.repeat(80)}`)).toBe(
      `GET ${'k'.repeat(56)}\u2026`
    );
  });

  it('Run is off for an empty text and a stored mark reads as running', async () => {
    const empty = setup({ console: { text: '  ', requestRevision: 1 } });
    await settle();
    expect(empty.console()?.canRun.peek()).toBe(false);
    empty.c.dispose();
    const marked = setup({
      execution: { operationId: 'op-elsewhere', startedAt: '2026-11-01T12:00:00.000Z' }
    });
    await settle();
    expect(marked.console()?.phase.peek()).toBe('running');
    marked.c.dispose();
  });

  it('shows the stored result with its view, and marks a result of an older revision', async () => {
    const t = setup({
      console: { text: 'HGETALL h', requestRevision: 3 },
      result: result({
        reply: { kind: 'map', entries: [] },
        table: {
          kind: 'tabular',
          columns: [],
          rows: [],
          completeness: {
            rowsComplete: true,
            valuesComplete: true,
            reason: 'complete',
            continuation: null,
            rerunRequired: false
          }
        }
      })
    });
    await settle();
    const api = t.console();
    expect(api?.outcome.peek().kind).toBe('success');
    expect(api?.views.peek()).toEqual(['table', 'tree', 'raw', 'chart']);
    expect(api?.view.peek()).toBe('table');
    expect(api?.previous.peek()).toBe(true);
    api?.setView('raw');
    expect(api?.view.peek()).toBe('raw');
    expect(t.views).toEqual([{ tabId: t.tabId, patch: { resultView: 'raw' } }]);
    expect(api?.rawText.peek()).toContain('"kind": "map"');
    t.c.dispose();
  });

  it('a result of another database is never shown', async () => {
    const t = setup({ database: '5', result: result({ database: '0' }) });
    await settle();
    expect(t.console()?.outcome.peek()).toEqual({ kind: 'never' });
    t.c.dispose();
  });

  it('a conflict keeps the local text; theirs loads the stored text and tells the editor', async () => {
    const t = setup();
    await settle();
    t.saveAnswers.push({
      status: 'conflict',
      code: 'REQUEST_CONFLICT',
      requestRevision: 6,
      text: 'GET theirs',
      database: '0'
    });
    t.console()?.setText('GET mine');
    await vi.advanceTimersByTimeAsync(250);
    await settle();
    expect(t.console()?.conflict.peek()).toEqual({
      requestRevision: 6,
      text: 'GET theirs',
      database: '0'
    });
    expect(t.console()?.text.peek()).toBe('GET mine');
    t.console()?.resolveConflict('theirs');
    expect([t.console()?.text.peek(), t.synced.at(-1)]).toEqual(['GET theirs', 'GET theirs']);
    t.c.dispose();
  });

  it('a failed save says why', async () => {
    const t = setup();
    await settle();
    t.trpc.redisTabs.saveConsole.mutate.mockRejectedValueOnce(new Error('disk full'));
    t.console()?.setText('GET z');
    await vi.advanceTimersByTimeAsync(250);
    await settle();
    expect(t.toast.error).toHaveBeenCalledWith('Could not save the console', {
      detail: 'disk full'
    });
    t.c.dispose();
  });

  it('marks the text 150 ms after the last change, for the text it read', async () => {
    const t = setup();
    await settle();
    t.console()?.setText('KEYS *\nGET "a');
    await vi.advanceTimersByTimeAsync(CONSOLE_ANALYSIS_MS - 1);
    const before = t.markers.length;
    t.console()?.setText('KEYS *\nGET "a"');
    await vi.advanceTimersByTimeAsync(CONSOLE_ANALYSIS_MS);
    // The analysis loads on demand (the boot budget): its marks come once it has loaded.
    await vi.waitFor(() => expect(t.markers.length).toBe(before + 1));
    expect(t.markers.at(-1)?.map((m) => m.startUtf16)).toEqual([0]);
    expect(t.statements.at(-1)?.map((s) => s.allowed)).toEqual([false, true]);
    expect(
      t
        .console()
        ?.suggestions('HGET')
        .map((s) => s.label)
    ).toContain('HGETALL');
    t.c.dispose();
  });
});

describe('a record from elsewhere and a waiting edit', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('replaces the text and tells the editor only while the lane holds nothing', async () => {
    const t = setup();
    await settle();
    t.stored['console'] = { text: 'GET other', requestRevision: 3 };
    tabGetQuery.invalidate(t.tabId);
    await settle();
    expect([t.console()?.text.peek(), t.synced.at(-1), t.buffer.get(t.tabId)]).toEqual([
      'GET other',
      'GET other',
      'GET other'
    ]);
    t.console()?.setText('GET mine');
    t.stored['console'] = { text: 'GET third', requestRevision: 4 };
    tabGetQuery.invalidate(t.tabId);
    await settle();
    expect(t.console()?.text.peek()).toBe('GET mine');
    expect(t.synced).not.toContain('GET third');
    t.c.dispose();
  });

  it('a result of the current revision is a Previous result while an edit waits', async () => {
    const t = setup({ result: result({ requestRevision: 2 }) });
    await settle();
    expect(t.console()?.previous.peek()).toBe(false);
    t.console()?.setText('GET changed');
    expect(t.console()?.previous.peek()).toBe(true);
    t.c.dispose();
  });
});

describe('the console toolbar', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('lists the cached databases with its own, the profile alone, favorites, and no Explain or date helper', async () => {
    const t = setup({ database: '5' });
    await settle();
    const toolbar = t.console()?.toolbar;
    expect(toolbar?.databaseOptions.peek().map((o) => o.value)).toEqual(['0', '3', '5', '12']);
    expect(toolbar?.connectionOptions.peek()).toEqual([
      { value: 'rd1', label: 'Sessions', color: '#e5484d' }
    ]);
    expect(t.trpc.providerCatalog.redisListDatabases.query).toHaveBeenCalledWith({
      connectionId: 'rd1',
      refresh: false
    });
    expect(toolbar?.toolbarVisible.peek()).toMatchObject({
      favorites: true,
      explain: false,
      dateHelper: false
    });
    expect([toolbar?.hasSchemas.peek(), toolbar?.hasRunMenu.peek()]).toEqual([false, false]);
    t.c.dispose();
  });

  it('names what Run takes, and turns off for an empty text', async () => {
    const t = setup();
    await settle();
    const toolbar = t.console()?.toolbar;
    expect([toolbar?.runLabel.peek(), toolbar?.runTitle.peek()]).toEqual([
      'Run command',
      'Run the command at the cursor'
    ]);
    // A cursor move is no selection.
    for (const listener of t.offsetListeners) listener({ selectionStart: 3, selectionEnd: 3 });
    expect(toolbar?.runLabel.peek()).toBe('Run command');
    for (const listener of t.offsetListeners) listener({ selectionStart: 0, selectionEnd: 3 });
    expect([toolbar?.runLabel.peek(), toolbar?.runTitle.peek()]).toEqual([
      'Run selection',
      'Run the selection'
    ]);
    expect(toolbar?.isExecuteDisabled.peek()).toBe(false);
    t.console()?.setText('   ');
    expect(toolbar?.isExecuteDisabled.peek()).toBe(true);
    t.c.dispose();
  });
});

describe('the console result', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const bulk = (text: string) =>
    ({
      kind: 'bulk',
      bytes: { base64: Buffer.from(text).toString('base64'), size: text.length }
    }) as const;
  const TABLE = {
    kind: 'tabular' as const,
    columns: [
      {
        id: 'c0',
        ordinal: 0,
        name: 'entry',
        typeName: 'bulk',
        format: 'redis-text',
        category: 'text' as const
      },
      {
        id: 'c1',
        ordinal: 1,
        name: 'value',
        typeName: 'bulk',
        format: 'redis-text',
        category: 'text' as const
      }
    ],
    rows: [['1', 'a']],
    completeness: {
      rowsComplete: true,
      valuesComplete: true,
      reason: 'complete' as const,
      continuation: null,
      rerunRequired: false
    }
  };

  it("a flat reply's grid, keyed by its run, its tree and its Raw text; none for an error", async () => {
    const t = setup({
      result: result({
        command: 'LRANGE',
        reply: { kind: 'array', items: [bulk('a')] },
        table: TABLE
      }),
      execution: {
        operationId: 'op-live',
        startedAt: '2026-11-01T12:00:00.000Z',
        requestRevision: 2
      }
    });
    await settle();
    const api = t.console();
    expect(api?.table.payload.peek()?.columns.map((column) => column.typeName)).toEqual(['', '']);
    expect(api?.table.resultKey.peek()).toBe('op-0');
    expect(api?.tree.peek()).toEqual(['a']);
    expect(api?.rawText.peek()).toContain('"kind": "array"');
    expect(api?.startedAt.peek()).toBe('2026-11-01T12:00:00.000Z');
    t.c.dispose();
    const failed = setup({
      result: result({
        status: 'error',
        table: TABLE,
        error: { code: 'QUERY_FAILED', prefix: 'ERR', message: 'ERR no', retryable: false }
      })
    });
    await settle();
    const gone = failed.console();
    expect([gone?.table.payload.peek(), gone?.table.resultKey.peek(), gone?.tree.peek()]).toEqual([
      null,
      null,
      null
    ]);
    expect(gone?.rawText.peek()).toBe('');
    expect(gone?.startedAt.peek()).toBeUndefined();
    failed.c.dispose();
  });

  it("charts a flat reply's numeric text, and saves the chart on the console (SO.S07d3b)", async () => {
    const counters = {
      ...TABLE,
      columns: TABLE.columns.map((column) => ({ ...column })),
      rows: [
        ['visits', '42'],
        ['likes', '7']
      ]
    };
    const t = setup({
      result: result({ command: 'HGETALL', reply: { kind: 'map', entries: [] }, table: counters }),
      console: {
        text: 'HGETALL h',
        requestRevision: 2,
        chart: { chartType: 'bar', xAxisField: 'entry' }
      }
    });
    await settle();
    const api = t.console();
    expect(api?.views.peek()).toContain('chart');
    expect(api?.chart.documents.peek()).toEqual([
      { entry: 'visits', value: 42 },
      { entry: 'likes', value: 7 }
    ]);
    expect(api?.chart.config.peek()).toEqual({ chartType: 'bar', xAxisField: 'entry' });
    expect(api?.chart.view.items.peek()).toHaveLength(0);
    api?.setView('chart');
    expect(api?.chart.view.items.peek()).toHaveLength(1);
    const config = { chartType: 'line', xAxisField: 'entry', yAxisField: 'value' } as never;
    api?.chart.saveConfig(config);
    await settle();
    expect(t.views.at(-1)).toEqual({ tabId: t.tabId, patch: { chart: config } });
    t.c.dispose();
  });

  it("Retry runs the shown run's command at its place, else the command at the caret", async () => {
    const t = setup({ console: { text: 'PING\nGET a', requestRevision: 2 } });
    Object.assign(t.statement, { startUtf16: 5, endUtf16: 10 });
    await settle();
    await t.console()?.run();
    const ran = (t.executes[0] as { operationId: string }).operationId;
    t.stored['result'] = result({
      operationId: ran,
      status: 'error',
      error: { code: 'QUERY_TIMEOUT', message: 'late', retryable: true }
    });
    tabGetQuery.invalidate(t.tabId);
    await settle();
    const execute = vi.spyOn(t.deps.commands.runs(), 'execute');
    t.console()?.retry();
    await settle();
    expect(t.executes[1]).toMatchObject({ selectionStart: 5, selectionEnd: 10, cursorOffset: 5 });
    // The range carries the command's text, so a changed text is not run in its place.
    expect(execute).toHaveBeenLastCalledWith(t.tabId, {
      range: { startUtf16: 5, endUtf16: 10, text: 'GET a' }
    });
    // Another run's result: the command at the caret.
    t.stored['result'] = result({ operationId: 'op-elsewhere' });
    tabGetQuery.invalidate(t.tabId);
    await settle();
    t.console()?.retry();
    await settle();
    expect(t.executes[2]).toMatchObject({ selectionStart: 2, selectionEnd: 2, cursorOffset: 2 });
    t.c.dispose();
  });

  it('a margin Run carries its text, and does nothing while a command runs', async () => {
    const t = setup({ console: { text: 'PING\nGET a', requestRevision: 2 } });
    await settle();
    const execute = vi.spyOn(t.deps.commands.runs(), 'execute');
    t.console()?.runRange(5, 10);
    await settle();
    expect(execute).toHaveBeenLastCalledWith(t.tabId, {
      range: { startUtf16: 5, endUtf16: 10, text: 'GET a' }
    });
    t.stored['execution'] = { operationId: 'op-live', startedAt: '2026-11-02T00:00:00.000Z' };
    tabGetQuery.invalidate(t.tabId);
    await settle();
    expect(t.console()?.phase.peek()).toBe('running');
    t.console()?.runRange(0, 4);
    await settle();
    expect(execute).toHaveBeenCalledTimes(1);
    t.c.dispose();
  });

  it('a failed save leaves the result behind the editor', async () => {
    const t = setup({ result: result({ requestRevision: 2 }) });
    await settle();
    expect(t.console()?.previous.peek()).toBe(false);
    t.trpc.redisTabs.saveConsole.mutate.mockRejectedValueOnce(new Error('disk full'));
    t.console()?.setText('GET changed');
    await vi.advanceTimersByTimeAsync(300);
    await settle();
    expect(t.console()?.saveStatus.peek()).toBe('failed');
    expect(t.console()?.previous.peek()).toBe(true);
    t.c.dispose();
  });

  it('Retry of a result that is no longer current runs the command at the caret', async () => {
    const t = setup({ console: { text: 'PING\nGET a', requestRevision: 2 } });
    Object.assign(t.statement, { startUtf16: 5, endUtf16: 10 });
    await settle();
    await t.console()?.run();
    const ran = (t.executes[0] as { operationId: string }).operationId;
    t.stored['result'] = result({ operationId: ran, requestRevision: 1 });
    tabGetQuery.invalidate(t.tabId);
    await settle();
    expect(t.console()?.previous.peek()).toBe(true);
    t.console()?.retry();
    await settle();
    expect(t.executes[1]).toMatchObject({ selectionStart: 2, cursorOffset: 2 });
    t.c.dispose();
  });

  it("Check keys reads this window's command after an edit, and no text of an old run elsewhere", async () => {
    const t = setup({ console: { text: 'PING\nINCR n', requestRevision: 2 } });
    Object.assign(t.statement, { startUtf16: 5, endUtf16: 11 });
    await settle();
    await t.console()?.run();
    const ran = (t.executes[0] as { operationId: string }).operationId;
    const lost = (patch: Partial<RedisResult>) =>
      result({
        status: 'error',
        command: 'INCR',
        commandClass: 'write',
        error: { code: 'CONNECTION_LOST', message: 'gone', retryable: false },
        ...patch
      });
    t.stored['result'] = lost({ operationId: ran, requestRevision: 1 });
    tabGetQuery.invalidate(t.tabId);
    await settle();
    // An older revision: a Previous result, but this window ran it, so its command stays.
    expect(t.console()?.previous.peek()).toBe(true);
    expect(t.console()?.checkText.peek()).toBe('INCR n');
    // Another window's run: the console's text while the result is current, none after.
    t.stored['result'] = lost({ operationId: 'op-elsewhere' });
    tabGetQuery.invalidate(t.tabId);
    await settle();
    expect(t.console()?.checkText.peek()).toBe('PING\nINCR n');
    t.stored['result'] = lost({ operationId: 'op-elsewhere', requestRevision: 1 });
    tabGetQuery.invalidate(t.tabId);
    await settle();
    expect(t.console()?.checkText.peek()).toBeNull();
    t.c.dispose();
  });

  it("selects a refused line in the command that ran, and only for this window's current run", async () => {
    const text = 'GET a\nMULTI\nSET "x\nEXEC';
    const t = setup({ console: { text, requestRevision: 2 } });
    Object.assign(t.statement, { startUtf16: 6, endUtf16: text.length });
    await settle();
    await t.console()?.run();
    const ran = (t.executes[0] as { operationId: string }).operationId;
    const refusal = (message: string, patch: Partial<RedisResult> = {}) =>
      result({
        operationId: ran,
        status: 'error',
        error: { code: 'STATEMENT_NOT_SUPPORTED', message, retryable: false },
        ...patch
      });
    t.stored['result'] = refusal('Line 2: This quote is not closed.');
    tabGetQuery.invalidate(t.tabId);
    await settle();
    expect(t.console()?.refusedLine.peek()).toEqual({ startUtf16: 12, endUtf16: 18 });
    t.console()?.showInEditor();
    expect(t.reveals).toEqual([[12, 18]]);
    // A line past the command, a refusal with no line, another run, and an old result: none.
    for (const stored of [
      refusal('Line 9: This quote is not closed.'),
      refusal('KEYS is refused.'),
      refusal('Line 2: x', { operationId: 'op-elsewhere' }),
      refusal('Line 2: x', { requestRevision: 1 })
    ]) {
      t.stored['result'] = stored;
      tabGetQuery.invalidate(t.tabId);
      await settle();
      expect(t.console()?.refusedLine.peek()).toBeNull();
      t.console()?.showInEditor();
    }
    expect(t.reveals).toHaveLength(1);
    t.c.dispose();
  });
});

describe('Check keys of a write the console shows', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('opens a read draft of the keys the shown write names, in its database, and runs nothing', async () => {
    const t = setup({
      database: '3',
      console: { text: 'SET user:1 x', requestRevision: 2 },
      result: result({ command: 'SET', commandClass: 'write', database: '3' })
    });
    const openConsole = vi.fn(async (_input: unknown) => ({ tab: { id: 'check-1' } }));
    Object.assign(t.trpc.redisTabs, { openConsole: { mutate: openConsole } });
    await settle();
    t.console()?.checkKeys();
    await settle();
    expect(openConsole).toHaveBeenCalledOnce();
    const input = openConsole.mock.calls[0]![0] as {
      connectionId: string;
      database: number;
      text: string;
    };
    expect(input).toMatchObject({ connectionId: 'rd1', database: 3 });
    expect(input.text).toContain('user:1');
    expect(t.executes).toEqual([]);
    t.c.dispose();
  });

  it('a write that names no key says so, and an older result offers nothing to check', async () => {
    const t = setup({
      console: { text: 'FLUSHDB', requestRevision: 2 },
      result: result({ command: 'FLUSHDB', commandClass: 'write' })
    });
    const openConsole = vi.fn(async (_input: unknown) => ({ tab: { id: 'check-1' } }));
    Object.assign(t.trpc.redisTabs, { openConsole: { mutate: openConsole } });
    await settle();
    t.console()?.checkKeys();
    await settle();
    expect(t.toast.info).toHaveBeenCalledWith(NO_CHECK_KEYS_TEXT);
    t.c.dispose();

    // A Previous result of another window's run: its text may be gone, so nothing opens.
    const older = setup({
      console: { text: 'SET a 1', requestRevision: 3 },
      result: result({ command: 'SET', commandClass: 'write', requestRevision: 2 })
    });
    Object.assign(older.trpc.redisTabs, { openConsole: { mutate: openConsole } });
    await settle();
    expect(older.console()?.previous.peek()).toBe(true);
    older.console()?.checkKeys();
    await settle();
    expect(openConsole).not.toHaveBeenCalled();
    older.c.dispose();
  });
});
