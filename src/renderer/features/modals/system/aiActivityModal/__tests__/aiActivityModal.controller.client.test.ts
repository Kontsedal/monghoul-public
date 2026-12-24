/**
 * The AI Activity window's controller.
 *
 * The harness is fake tRPC procedures over signals, so a test can change what the sidecar returns
 * and advance the clock. Two mechanics worth knowing:
 *
 * 1. The first fetch is issued SYNCHRONOUSLY when a subscription binds, so the fakes must exist
 *    before `createTestController`. `makeDeps()` builds them.
 * 2. Later polls only happen when timers advance; `flush()` is a zero-length advance that drains
 *    the microtasks a fetch resolves through.
 */
import { signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import type { MCPActivityFilter, MCPActivityListRow } from '@renderer/data/queries/mcp';
import { aiActivityModalController } from '@renderer/features/modals/system/aiActivityModal/aiActivityModal.controller';
import { registerToastService } from '@renderer/platform/services';
import {
  __resetHandBacksForTest,
  handBackSelection,
  takeHandBack
} from '@renderer/workspace/modals/coveredModalMemory';
import { __resetModalStackForTest, publishTopModal } from '@renderer/workspace/modals/modalStack';
import { fakeProfileRoutes } from '@tests/helpers/client/fakeProfiles';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `addQueryTab` formats before it writes, and formatting loads prettier through a dynamic
 * `import()` — a real one does not resolve inside a fake-timer tick. Mocked as
 * `tabs.client.test.ts` mocks it, so what reaches the wire is observable and deterministic.
 */
vi.mock('@renderer/editor/formatCode', () => ({
  formatCode: vi.fn(async (code: string) => `formatted(${code})`)
}));

const NOW = Date.UTC(2026, 6, 30, 12, 0, 0);

function activityRow(over: Partial<MCPActivityListRow> & { id: string }): MCPActivityListRow {
  return {
    type: 'tool_call',
    toolName: 'query_execute',
    riskClass: 'destructive',
    connectionId: 'conn-1',
    connectionName: 'Local',
    dbName: 'testdb',
    outcome: 'success',
    durationMs: 12,
    createdAt: NOW - 30_000,
    ...over
  } as MCPActivityListRow;
}

const ACTIVITY: MCPActivityListRow[] = [
  activityRow({ id: 'act-1', operationLogId: 'log-1', tabId: 'tab-open' }),
  activityRow({ id: 'act-2', toolName: 'profile_list', riskClass: 'read', outcome: 'error' }),
  activityRow({ id: 'act-3', toolName: 'drop_database', outcome: 'rejected' })
];

/** The sidecar's filtering, in miniature — enough that a filter reaching the wire is observable. */
function matchActivity(rows: MCPActivityListRow[], filter: MCPActivityFilter | undefined) {
  if (!filter) return rows;
  return rows.filter(
    (row) =>
      (filter.toolName === undefined || row.toolName === filter.toolName) &&
      (filter.outcome === undefined || row.outcome === filter.outcome) &&
      (filter.riskClass === undefined || row.riskClass === filter.riskClass) &&
      (filter.clientName === undefined || row.clientName === filter.clientName)
  );
}

interface DepsOptions {
  activity?: MCPActivityListRow[];
  /** The unfiltered total the availability gate reads. */
  activityCount?: number;
  /** The unfiltered count's answer, for a read that has not answered yet or fails. */
  gateCount?: () => Promise<number>;
  /** What `mcp.getSettings` says about the MCP server switch. */
  mcpEnabled?: boolean;
  confirmed?: boolean;
  /** Which tab ids the shell reports as living in a PANEL — "Go to tab" is gated on it. */
  openTabIds?: string[];
  /**
   * Tabs the shell reports as DETACHED, as `tabId -> detached window id`. These are absent from
   * `tabMeta` by construction (detaching takes the tab out of its panel), so a visible tab must
   * not read as closed.
   */
  detachedTabs?: Record<string, string>;
  /** Which AI clients the trail mentions. Below two the filter is not offered at all. */
  clients?: string[];
  clearFails?: unknown;
  /**
   * What the by-id read carries as `argsFull` — the untruncated arguments, recorded only under
   * the "Full arguments" consent setting. `null` is the DEFAULT setting, where the only copy of
   * the query is the capped one on the row.
   */
  argsFull?: unknown;
}

function makeDeps(opts: DepsOptions = {}) {
  const activity = signal<MCPActivityListRow[]>(opts.activity ?? ACTIVITY);
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const modals = { openRegistry: vi.fn(), open: vi.fn(), close: vi.fn(), closeAll: vi.fn() };
  const confirm = { ask: vi.fn(async () => opts.confirmed ?? true) };

  const trpc = {
    providerProfiles: fakeProfileRoutes(() => [
      { id: 'conn-1', name: 'Local', color: '#fff', databases: [] }
    ]),
    mcp: {
      getActivity: {
        query: vi.fn(async (filter: MCPActivityFilter | undefined) =>
          matchActivity(activity.value, filter)
        )
      },
      activityCount: {
        query: vi.fn(async (filter: MCPActivityFilter | undefined) => {
          if (filter !== undefined) return matchActivity(activity.value, filter).length;
          return opts.gateCount ? opts.gateCount() : (opts.activityCount ?? activity.value.length);
        })
      },
      getSettings: { query: vi.fn(async () => ({ enabled: opts.mcpEnabled ?? false })) },
      activityDistinctTools: {
        query: vi.fn(async () => ['drop_database', 'query_execute', 'profile_list'])
      },
      activityDistinctClients: { query: vi.fn(async () => opts.clients ?? []) },
      activityStorageSize: { query: vi.fn(async () => 4096) },
      getActivityById: {
        query: vi.fn(async (id: string) => {
          const argsFull =
            opts.argsFull === undefined ? { code: 'db.users.drop()' } : opts.argsFull;
          return {
            ...activity.value.find((row) => row.id === id),
            id,
            ...(argsFull === null ? {} : { argsFull })
          };
        })
      },
      clearActivity: {
        mutate: vi.fn(async () => {
          if (opts.clearFails !== undefined) throw opts.clearFails;
          activity.set([]);
          return { ok: true };
        })
      }
    },
    operationLogs: {
      getActivity: {
        query: vi.fn(async ({ logId }: { logId: string }) => ({ activity: { logId } }))
      },
      clear: { mutate: vi.fn(async () => ({ ok: true })) }
    },
    tab: {
      activate: { mutate: vi.fn(async () => ({ ok: true })) },
      addQuery: {
        mutate: vi.fn(async (vars: Record<string, unknown>) => ({ id: 'tab-new', ...vars }))
      }
    },
    workspace: {
      getShell: {
        query: vi.fn(async () => ({
          windows: [
            { id: 'main', type: 'main', layout: { type: 'panel', panelId: 'panel-1' } },
            ...Object.entries(opts.detachedTabs ?? {}).map(([tabId, id]) => ({
              id,
              type: 'detached',
              tabId,
              bounds: { x: 0, y: 0, width: 800, height: 600 }
            }))
          ],
          panels: {},
          version: 1,
          tabMeta: Object.fromEntries(
            (opts.openTabIds ?? ['tab-open']).map((id) => [id, { type: 'query', title: id }])
          )
        }))
      }
    }
  };

  const deps = {
    trpc,
    queryClient: {} as never,
    events: {} as never,
    toast,
    modals,
    confirm,
    platform: { focusWindow: vi.fn(async () => {}) },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => NOW
  } as unknown as Record<string, unknown>;

  return {
    deps,
    trpc,
    toast,
    modals,
    confirm,
    activity,
    platform: deps['platform'] as { focusWindow: ReturnType<typeof vi.fn> }
  };
}

/** Drain the microtasks a fetch resolves through, without moving the clock. */
const flush = () => vi.advanceTimersByTimeAsync(0);

async function mount(opts: DepsOptions & { initialActivityId?: string; openedFrom?: 'logs' } = {}) {
  const fakes = makeDeps(opts);
  const c = createTestController(aiActivityModalController, {
    deps: fakes.deps as never,
    props: {
      modalId: 'ai-activity-modal',
      ...(opts.initialActivityId === undefined
        ? {}
        : { initialActivityId: opts.initialActivityId }),
      ...(opts.openedFrom === undefined ? {} : { openedFrom: opts.openedFrom })
    }
  });
  await flush();
  return { ...fakes, c };
}

beforeEach(() => {
  vi.useFakeTimers();
  registerToastService({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() });
  __resetHandBacksForTest();
  __resetModalStackForTest();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('filters and paging', () => {
  it('sends a filter to the wire and narrows the list', async () => {
    const t = await mount();

    t.c.api.handleOutcomeChange('rejected');
    await flush();

    expect(t.trpc.mcp.getActivity.query).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'rejected' }),
      expect.anything()
    );
    expect(t.c.api.activity.data.value?.map((row) => row.id)).toEqual(['act-3']);

    t.c.dispose();
  });

  /**
   * Who asked is a question only once there is more than one answer. The dropdown's options ARE
   * the gate — the view renders it only when they are non-empty — so an install with one
   * assistant never sees a control that could not change anything.
   */
  it('offers the assistant filter only once the trail mentions more than one', async () => {
    const one = await mount({ clients: ['Claude Code'] });
    expect(one.c.api.clientFilterOptions.value).toEqual([]);
    one.c.dispose();

    const two = await mount({ clients: ['Cursor', 'Claude Code'] });
    expect(two.c.api.clientFilterOptions.value.map((option) => option.value)).toEqual([
      'all',
      'Claude Code',
      'Cursor'
    ]);
    two.c.dispose();
  });

  it('narrows the trail to one assistant', async () => {
    const t = await mount({
      clients: ['Claude Code', 'Cursor'],
      activity: [
        activityRow({ id: 'act-claude', clientName: 'Claude Code' }),
        activityRow({ id: 'act-cursor', clientName: 'Cursor' })
      ]
    });

    t.c.api.handleClientChange('Cursor');
    await flush();

    expect(t.trpc.mcp.getActivity.query).toHaveBeenCalledWith(
      expect.objectContaining({ clientName: 'Cursor' }),
      expect.anything()
    );
    expect(t.c.api.activity.data.value?.map((row) => row.id)).toEqual(['act-cursor']);

    // Its OWN options must not narrow with it, or picking one client would leave a dropdown
    // offering only that client and no way back.
    expect(t.trpc.mcp.activityDistinctClients.query).not.toHaveBeenCalledWith(
      expect.objectContaining({ clientName: 'Cursor' }),
      expect.anything()
    );

    t.c.dispose();
  });

  /**
   * The pager's total must not re-fetch on a page turn, so it is keyed on the filters MINUS
   * limit/offset. Changing a filter resets the page, because page 4 of the old result set names
   * nothing in the new one.
   */
  it('resets to the first page whenever a filter changes', async () => {
    const t = await mount({ activityCount: 300 });

    t.c.api.handleNextPage();
    expect(t.c.api.page.value).toBe(1);

    t.c.api.handleRiskChange('write');
    expect(t.c.api.page.value).toBe(0);

    t.c.dispose();
  });
});

describe('the detail read', () => {
  it('fetches the full record for whichever row is selected', async () => {
    const t = await mount();

    t.c.api.handleSelectActivity('act-1');
    await flush();
    expect(t.trpc.mcp.getActivityById.query).toHaveBeenCalledWith('act-1', expect.anything());

    t.c.api.handleSelectActivity('act-3');
    await flush();
    expect(t.trpc.mcp.getActivityById.query).toHaveBeenCalledWith('act-3', expect.anything());

    t.c.dispose();
  });
});

describe('the cross-link IN — a feed row names the row to land on', () => {
  /**
   * The drawer's feed links a row into this window, and the auto-select-first latch must not take
   * the selection off it — the latch is what puts the newest row in the pane when the user opens
   * the window themselves.
   */
  it('opens on the row it was given, not on the newest one', async () => {
    const t = await mount({ initialActivityId: 'act-3' });

    expect(t.c.api.selectedActivityId.value).toBe('act-3');
    expect(t.c.api.selectedActivity.value?.id).toBe('act-3');
    expect(t.trpc.mcp.getActivityById.query).toHaveBeenCalledWith('act-3', expect.anything());

    t.c.dispose();
  });

  /**
   * The half that makes the link work. The feed shows the newest 50 and this window pages 50 at a
   * time under whatever filters were left set, so the linked row is off-page more often than on.
   * A `selectedActivity` reading only from the loaded page would make the link a silent dead end:
   * the by-id record is fetched and the pane renders its empty state beside it.
   */
  it('renders a selection the loaded page does not contain', async () => {
    // The page holds act-1 only; the link names a row that is not on it.
    const t = await mount({ activity: [ACTIVITY[0]!], initialActivityId: 'act-off-page' });

    expect(t.c.api.selectedActivity.value?.id).toBe('act-off-page');

    t.c.dispose();
  });

  /** A keyed query serves the PREVIOUS key's data for a turn; another call's record is not this one. */
  it('shows nothing rather than another call’s record while the by-id read is in flight', async () => {
    const t = await mount({ activity: [ACTIVITY[0]!], initialActivityId: 'act-off-page' });

    t.c.api.handleSelectActivity('act-second-off-page');
    // No flush: the detail query is still serving `act-off-page`.
    expect(t.c.api.selectedActivity.value).toBeNull();

    await flush();
    expect(t.c.api.selectedActivity.value?.id).toBe('act-second-off-page');

    t.c.dispose();
  });
});

/**
 * The stack disposes a covered modal's controller, so a hop to Operation Logs and back must not
 * reset this window. The place is kept under the stack entry's props object, which the stack
 * publishes again, unchanged, when the entry is uncovered.
 */
describe('keeping its place under another modal', () => {
  it('comes back with the same filters and selection', async () => {
    publishTopModal({ id: 'ai-activity-modal', props: {} });
    const first = await mount();
    first.c.api.handleOutcomeChange('error');
    first.c.api.handleSelectActivity('act-2');
    await flush();
    first.c.dispose();

    const again = await mount();
    expect(again.c.api.outcomeFilter.value).toBe('error');
    expect(again.c.api.selectedActivityId.value).toBe('act-2');
    again.c.dispose();
  });

  it('starts fresh on a new open, which is a new stack entry', async () => {
    publishTopModal({ id: 'ai-activity-modal', props: {} });
    const first = await mount();
    first.c.api.handleOutcomeChange('error');
    first.c.dispose();

    publishTopModal({ id: 'ai-activity-modal', props: {} });
    const fresh = await mount();
    expect(fresh.c.api.outcomeFilter.value).toBe('all');
    fresh.c.dispose();
  });

  it('selects the row Operation Logs hands back, over the remembered one', async () => {
    publishTopModal({ id: 'ai-activity-modal', props: {} });
    const first = await mount();
    first.c.api.handleSelectActivity('act-2');
    first.c.dispose();

    handBackSelection('ai-activity-modal', 'act-3');
    const again = await mount();
    expect(again.c.api.selectedActivityId.value).toBe('act-3');
    again.c.dispose();
  });
});

describe('clearing the trail', () => {
  it('confirms, then clears only the AI trail', async () => {
    const t = await mount();

    await t.c.api.handleClearActivity();

    expect(t.confirm.ask).toHaveBeenCalled();
    expect(t.trpc.mcp.clearActivity.mutate).toHaveBeenCalled();
    // A different table and a different procedure: clearing the operation log leaves this alone,
    // and no MCP tool can reach either.
    expect(t.trpc.operationLogs.clear.mutate).not.toHaveBeenCalled();

    t.c.dispose();
  });

  it('clears nothing when the confirmation is declined', async () => {
    const t = await mount({ confirmed: false });

    await t.c.api.handleClearActivity();

    expect(t.trpc.mcp.clearActivity.mutate).not.toHaveBeenCalled();

    t.c.dispose();
  });
});

describe('the links out', () => {
  /**
   * Both are soft by construction: an audit row keeps the ids of the operation log and the tab it
   * produced, and neither is deleted with it.
   */
  it('verifies an operation log exists before navigating to it', async () => {
    const t = await mount();

    await t.c.api.handleOpenOperationLog('log-1');

    expect(t.trpc.operationLogs.getActivity.query).toHaveBeenCalledWith({ logId: 'log-1' });
    // Its own window, not a view switch inside one modal. It says that it is on top of AI Activity,
    // so its own link back closes it rather than stacking a second window.
    expect(t.modals.openRegistry).toHaveBeenCalledWith('logs', {
      initialLogId: 'log-1',
      openedFrom: 'ai-activity'
    });

    t.c.dispose();
  });

  it('goes BACK to Operation Logs when Logs opened this window', async () => {
    const t = await mount({ openedFrom: 'logs' });

    await t.c.api.handleOpenOperationLog('log-1');

    // No second Logs window on the stack: this one closes, and Logs selects the log it is handed.
    expect(t.modals.openRegistry).not.toHaveBeenCalled();
    expect(t.modals.close).toHaveBeenCalledWith('ai-activity-modal');
    expect(takeHandBack('logs')).toBe('log-1');

    t.c.dispose();
  });

  it('activates a tab that is still open', async () => {
    const t = await mount();

    t.c.api.handleGoToTab('tab-open');
    await flush();

    expect(t.trpc.tab.activate.mutate).toHaveBeenCalledWith({ id: 'tab-open' });
    expect(t.platform.focusWindow).not.toHaveBeenCalled();

    t.c.dispose();
  });

  /**
   * A DETACHED tab is not in `tabMeta` — detaching takes it out of its panel — so gating on that
   * map alone held the button inert on a tab the user could see in a window of its own. The
   * shell's `windows` array is where it went, and it carries the Tauri label to raise.
   */
  it('offers the jump for a DETACHED tab, and raises its window instead of activating it', async () => {
    const t = await mount({ openTabIds: [], detachedTabs: { 'tab-open': 'window-7' } });

    expect(t.c.api.canGoToTab.value).toBe(true);

    t.c.api.handleGoToTab('tab-open');
    await flush();

    expect(t.platform.focusWindow).toHaveBeenCalledWith('window-7');
    // Activating would write an `activeTabId` into a panel the tab no longer belongs to.
    expect(t.trpc.tab.activate.mutate).not.toHaveBeenCalled();

    t.c.dispose();
  });

  it('closes the gate only when the tab is in neither a panel nor a window', async () => {
    const t = await mount({ openTabIds: [], detachedTabs: {} });

    expect(t.c.api.canGoToTab.value).toBe(false);

    t.c.dispose();
  });
});

/**
 * A closed tab cannot be gone back to, and the audit row that named it keeps the two things that
 * would rebuild it: the query and where it pointed. So the window offers a button that puts the
 * query back in a tab of its own.
 */
describe('reopening the query an assistant ran', () => {
  it('prefers the untruncated copy the by-id read carries', async () => {
    const t = await mount();

    expect(t.c.api.recordedCode.value).toEqual({ code: 'db.users.drop()', truncated: false });
    expect(t.c.api.canOpenInNewTab.value).toBe(true);

    t.c.dispose();
  });

  /** The default consent setting records no `argsFull`; the row's capped copy is all there is. */
  it('falls back to the capped copy on the row', async () => {
    const t = await mount({
      argsFull: null,
      activity: [activityRow({ id: 'act-1', argsSummary: { code: 'db.users.find()' } })]
    });

    expect(t.c.api.recordedCode.value).toEqual({ code: 'db.users.find()', truncated: false });

    t.c.dispose();
  });

  /**
   * Past `ARGS_CODE_MAX_BYTES` the trail keeps a PREFIX. Still worth reading and copying — the
   * block stays — but a tab made of it would carry a Run button over a different query from the
   * one that was recorded.
   */
  it('will not reopen a query the trail only kept the start of', async () => {
    const t = await mount({
      argsFull: null,
      activity: [activityRow({ id: 'act-1', argsSummary: { code: 'x'.repeat(10 * 1024 + 1) } })]
    });

    expect(t.c.api.recordedCode.value?.truncated).toBe(true);
    expect(t.c.api.canOpenInNewTab.value).toBe(false);

    await t.c.api.handleOpenInNewTab();
    expect(t.trpc.tab.addQuery.mutate).not.toHaveBeenCalled();

    t.c.dispose();
  });

  // The `metadata` args mode keeps the code's SHAPE, and a tab of `string(412)` is no query.
  it('has nothing to reopen when the trail kept only the shape of the query', async () => {
    const t = await mount({
      argsFull: null,
      activity: [activityRow({ id: 'act-1', argsSummary: { code: 'string(412)' } })]
    });

    expect(t.c.api.recordedCode.value).toBeNull();
    expect(t.c.api.canOpenInNewTab.value).toBe(false);

    await t.c.api.handleOpenInNewTab();
    expect(t.trpc.tab.addQuery.mutate).not.toHaveBeenCalled();

    t.c.dispose();
  });

  it('has nothing to reopen for a call that recorded no query', async () => {
    const t = await mount({
      argsFull: null,
      activity: [activityRow({ id: 'act-1', toolName: 'profile_list' })]
    });

    expect(t.c.api.recordedCode.value).toBeNull();
    expect(t.c.api.canOpenInNewTab.value).toBe(false);

    t.c.dispose();
  });

  /**
   * `allowAutorun` opts a new tab into the connection's run-on-open setting, and everything
   * reachable from this window is a query an ASSISTANT wrote — the declined ones included. The
   * user reads it and presses Run.
   */
  it("opens a PostgreSQL row's query as a SQL draft that runs nothing", async () => {
    const t = await mount({
      openTabIds: [],
      detachedTabs: {},
      activity: [
        activityRow({
          id: 'act-1',
          toolName: 'query_execute',
          argsSummary: { code: 'DELETE FROM items', schema: 'scratch' }
        })
      ]
    });
    vi.mocked(t.trpc.providerProfiles.list.query).mockResolvedValueOnce([
      {
        id: 'conn-1',
        providerId: 'postgresql',
        name: 'Shop',
        color: null,
        sortOrder: 0,
        configRevision: 1,
        availability: 'available'
      }
    ] as never);
    const create = vi.fn(async () => ({ id: 'draft-new' }));
    (t.trpc as unknown as { providerTabs: unknown }).providerTabs = { create: { mutate: create } };

    await t.c.api.handleOpenInNewTab();
    await flush();

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: 'conn-1',
        request: expect.objectContaining({
          providerId: 'postgresql',
          kind: 'sql',
          database: 'testdb',
          schema: 'scratch'
        })
      })
    );
    expect(t.trpc.tab.addQuery.mutate).not.toHaveBeenCalled();
    t.c.dispose();
  });

  it("opens a Redis row's command as a console of its index, never a MongoDB tab", async () => {
    const t = await mount({
      openTabIds: [],
      detachedTabs: {},
      activity: [
        activityRow({
          id: 'act-1',
          toolName: 'query_execute',
          dbName: '2',
          argsSummary: { code: 'HGETALL user:1' }
        })
      ],
      // The full code wins over the summary's, as for every engine.
      argsFull: { code: 'HGETALL user:1' }
    });
    vi.mocked(t.trpc.providerProfiles.list.query).mockResolvedValueOnce([
      {
        id: 'conn-1',
        providerId: 'redis',
        name: 'Sessions',
        color: null,
        sortOrder: 0,
        configRevision: 1,
        availability: 'available'
      }
    ] as never);
    const openConsole = vi.fn(async () => ({ tab: { id: 'rd-tab' } }));
    (t.trpc as unknown as { redisTabs: unknown }).redisTabs = {
      openConsole: { mutate: openConsole }
    };

    await t.c.api.handleOpenInNewTab();
    await flush();

    expect(openConsole).toHaveBeenCalledWith({
      connectionId: 'conn-1',
      database: 2,
      text: 'HGETALL user:1',
      title: 'MCP Command (db2)'
    });
    expect(t.trpc.tab.addQuery.mutate).not.toHaveBeenCalled();
    t.c.dispose();
  });

  it("opens a ClickHouse or SQLite row's query as a draft of its engine", async () => {
    for (const providerId of ['clickhouse', 'sqlite'] as const) {
      const t = await mount({
        openTabIds: [],
        detachedTabs: {},
        activity: [
          activityRow({
            id: 'act-1',
            toolName: 'query_execute',
            argsSummary: { code: 'SELECT 1', schema: 'scratch' }
          })
        ]
      });
      vi.mocked(t.trpc.providerProfiles.list.query).mockResolvedValueOnce([
        {
          id: 'conn-1',
          providerId,
          name: 'Shop',
          color: null,
          sortOrder: 0,
          configRevision: 1,
          availability: 'available'
        }
      ] as never);
      const create = vi.fn(async () => ({ id: 'draft-new' }));
      (t.trpc as unknown as { providerTabs: unknown }).providerTabs = {
        create: { mutate: create }
      };

      await t.c.api.handleOpenInNewTab();
      await flush();

      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          connectionId: 'conn-1',
          request: expect.objectContaining({
            providerId,
            kind: 'sql',
            database: providerId === 'sqlite' ? 'main' : 'testdb',
            schema: null
          })
        })
      );
      expect(t.trpc.tab.addQuery.mutate).not.toHaveBeenCalled();
      t.c.dispose();
    }
  });

  it('opens the query in a new tab and never runs it', async () => {
    const t = await mount({ openTabIds: [], detachedTabs: {} });

    await t.c.api.handleOpenInNewTab();
    await flush();

    expect(t.trpc.tab.addQuery.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: 'conn-1',
        dbName: 'testdb',
        code: 'formatted(db.users.drop())'
      })
    );
    t.c.dispose();
  });

  it('knows when the row named a tab that has since been closed', async () => {
    const closed = await mount({ openTabIds: [], detachedTabs: {} });
    expect(closed.c.api.tabWasClosed.value).toBe(true);
    closed.c.dispose();

    const open = await mount();
    expect(open.c.api.tabWasClosed.value).toBe(false);
    open.c.dispose();

    // A row that never named a tab has none to reopen — the label says "Open in new tab".
    const never = await mount({ activity: [activityRow({ id: 'act-1' })] });
    expect(never.c.api.tabWasClosed.value).toBe(false);
    never.c.dispose();
  });
});

describe('the availability gate', () => {
  /** Only a count of zero closes the gate: the view shows "No AI activity recorded yet". */
  it('is closed when the count says zero', async () => {
    const empty = await mount({ activity: [], activityCount: 0 });
    expect(empty.c.api.totalEntries.value).toBe(0);
    expect(empty.c.api.isAvailable.value).toBe(false);
    empty.c.dispose();
  });

  it('stays closed with the MCP server on and no call recorded', async () => {
    // A server that is on and has served nothing has nothing to list, so the empty state, which
    // says to connect an assistant, is the true answer.
    const t = await mount({ activity: [], activityCount: 0, mcpEnabled: true });
    expect(t.c.api.isAvailable.value).toBe(false);
    t.c.dispose();
  });

  it('is open when the count says there is a recorded call', async () => {
    const recorded = await mount({ activity: ACTIVITY, activityCount: 3 });
    expect(recorded.c.api.totalEntries.value).toBe(3);
    expect(recorded.c.api.isAvailable.value).toBe(true);
    recorded.c.dispose();
  });

  it('stays open while the count loads, so the window does not say "no activity" first', async () => {
    // One answer for every unfiltered read: the pager's count asks the same procedure.
    let answer: (count: number) => void = () => {};
    const count = new Promise<number>((resolve) => {
      answer = resolve;
    });
    const t = await mount({ activity: [], gateCount: () => count });
    expect(t.c.api.totalEntries.value).toBeUndefined();
    expect(t.c.api.isAvailable.value).toBe(true);

    answer(0);
    await flush();
    expect(t.c.api.isAvailable.value).toBe(false);
    t.c.dispose();
  });

  it('stays open when the count fails, so the list shows its own failure', async () => {
    const t = await mount({ gateCount: async () => Promise.reject(new Error('disk I/O error')) });
    expect(t.c.api.totalEntries.value).toBeUndefined();
    expect(t.c.api.isAvailable.value).toBe(true);
    t.c.dispose();
  });
});
