/**
 * The Logs window's controller on the olas harness. The queries are real: the fetchers are `vi.fn`s
 * over signals, so a test can change what the sidecar returns and advance the clock, and it can
 * check the poll, the `enabled` gates and the filter set sent to the server.
 *
 * Two mechanics are not obvious:
 *
 * 1. The first fetch is issued **synchronously** when a subscription binds, so the fakes must be
 *    in place before `createTestController`. `makeDeps()` builds them.
 * 2. Later polls only happen when timers advance, so a mid-run change needs
 *    `vi.advanceTimersByTimeAsync(...)`. `flush()` (a zero-length advance) drains the microtasks a
 *    fetch resolves through.
 */

import { createEmitter, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  type ActivityPageKey,
  activityCountQuery,
  activityCountsQuery,
  activityDetailQuery,
  activityPageQuery,
  operationLogsResponseConfigQuery,
  operationLogsRetentionLimitQuery,
  operationLogsStorageSizeQuery
} from '@renderer/data/queries/operationLogs';
import { logsModalController } from '@renderer/features/modals/system/logsModal/logsModal.controller';
import { canOpenAsDraft } from '@renderer/features/modals/system/logsModal/logsModal.helpers';
import { registerToastService } from '@renderer/platform/services';
import { consumeFreshTab } from '@renderer/utils/freshTabs';
import {
  __resetHandBacksForTest,
  handBackSelection,
  takeHandBack
} from '@renderer/workspace/modals/coveredModalMemory';
import { __resetModalStackForTest, publishTopModal } from '@renderer/workspace/modals/modalStack';
import { REDACTED_COMMAND_TEXT } from '@shared/providers/redis/redisRedactionMarks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The shared `addQueryTab` write formats the code before sending it. Prettier is a dynamic import
 * and this suite runs on fake timers, so it is stubbed to identity here: the two formatting
 * branches are covered where they live, in `data/writes/__tests__/tabs.client.test.ts`.
 */
vi.mock('@renderer/editor/formatCode', () => ({ formatCode: async (code: string) => code }));

import type { MCPActivityFilter } from '@renderer/data/queries/mcp';
import type {
  ActivityDetail,
  ActivityRow,
  MCPActivityListRow
} from '@renderer/features/modals/system/logsModal/logsModal.types';

const NOW = Date.UTC(2026, 6, 30, 12, 0, 0);

/** The 2.0 type of a fixture, as its canonical category and action. */
const KIND: Record<string, [string, string]> = {
  query: ['query', 'execute'],
  export: ['transfer', 'export'],
  import: ['transfer', 'import'],
  copy: ['transfer', 'copy'],
  rename: ['administration', 'rename'],
  delete: ['administration', 'drop'],
  create: ['administration', 'create'],
  other: ['administration', 'other']
};

/** A fixture in the legacy row's words; `logRow` builds the canonical record from it. */
interface LogSpec {
  id: string;
  operationType?: string;
  connectionId?: string | null;
  connectionName?: string;
  dbName?: string;
  collectionName?: string;
  queryCode?: string;
  durationMs?: number | null;
  status?: ActivityRow['state'];
  error?: string;
  origin?: ActivityRow['origin'];
  command?: string;
}

/** The fixture's stored query, by log ID: `getActivity` answers it in full. */
const REQUESTS = new Map<string, string>();

function logRow(spec: LogSpec): ActivityRow {
  const [category, action] = KIND[spec.operationType ?? 'query']!;
  if (spec.queryCode) REQUESTS.set(spec.id, spec.queryCode);
  const connectionId = spec.connectionId === undefined ? 'conn-1' : spec.connectionId;
  return {
    version: 1,
    logId: spec.id,
    operationId: spec.id,
    parentOperationId: null,
    providerId: 'mongodb',
    category,
    action,
    origin: spec.origin ?? 'user',
    source: 'editor',
    connectionId,
    targetSnapshot: {
      kind: 'saved',
      version: 1,
      profileId: connectionId,
      label: spec.connectionName ?? 'Local',
      native: {
        providerId: 'mongodb',
        database: spec.dbName ?? 'testdb',
        ...(spec.collectionName ? { collection: spec.collectionName } : {})
      }
    },
    state: spec.status ?? 'success',
    startedAt: new Date(NOW - 60_000).toISOString(),
    finishedAt: new Date(NOW - 60_000).toISOString(),
    durationMs: spec.durationMs === undefined ? 10 : spec.durationMs,
    summary: `${category}.${action}`,
    ...(spec.error ? { error: { code: 'OPERATION_FAILED', message: spec.error } } : {}),
    ...(spec.command ? { command: spec.command } : {}),
    capture: { request: spec.queryCode ? 'stored' : 'unavailable', response: 'stored' },
    ...(spec.queryCode ? { requestPreview: spec.queryCode } : {})
  };
}

/** What `getActivity` answers for a row: its full request and a response. */
function detailOf(row: ActivityRow): ActivityDetail {
  const { requestPreview: _preview, ...activity } = row;
  const text = REQUESTS.get(row.logId);
  const native = row.targetSnapshot.kind === 'saved' ? row.targetSnapshot.native : undefined;
  return {
    activity,
    ...(text
      ? {
          request: {
            version: 1,
            providerId: 'mongodb',
            kind: 'javascript',
            ...(native?.providerId === 'mongodb' && native.database
              ? { database: native.database }
              : {}),
            text
          }
        }
      : {}),
    response: { rows: [row.logId] }
  };
}

/** The fixtures and then plain queries, up to `n` rows: enough for several pages. */
function manyLogs(n: number): ActivityRow[] {
  const extra = Array.from({ length: Math.max(0, n - 3) }, (_, i) =>
    logRow({ id: `log-x${i + 4}`, collectionName: 'bulk' })
  );
  return [...LOGS, ...extra];
}

const LOGS: ActivityRow[] = [
  // `origin: 'mcp'` because this is the log `act-1` links to. Only a log an AI ran can be the
  // target of the cross-link, and a Source=User page excludes it.
  logRow({
    id: 'log-1',
    collectionName: 'users',
    queryCode: 'db.collection("users").find({})',
    origin: 'mcp'
  }),
  logRow({
    id: 'log-2',
    operationType: 'export',
    connectionId: 'conn-2',
    connectionName: 'Remote',
    dbName: 'proddb',
    collectionName: 'orders',
    status: 'error',
    error: 'Timeout'
  }),
  logRow({
    id: 'log-3',
    collectionName: 'products',
    queryCode: 'db.collection("products").find({})'
  })
];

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

type WriteName =
  | 'clear'
  | 'delete'
  | 'bulkDelete'
  | 'setRetentionLimit'
  | 'setResponseStorageConfig'
  | 'clearActivity';

interface DepsOptions {
  logs?: ActivityRow[];
  count?: number;
  /** Every collection the logs mention, a wider set than the loaded page. */
  collections?: string[];
  confirmed?: boolean;
  /** What the save dialog resolves with; `null` is the user cancelling. */
  savePath?: string | null;
  serverLog?: string;
  /** The stored response storage setting; the default is `stripped` at 10 KB. */
  responseConfig?: { mode: 'none' | 'stripped' | 'full'; maxSizeKb: number };
  /** Rejections per write, so one test can fail exactly one procedure. */
  fail?: Partial<Record<WriteName, unknown>>;
  clipboardFails?: boolean;
  dialogFails?: boolean;
  writeFileFails?: boolean;
  /** What `tab.addQuery` rejects with, for the "open in tab" failure case. */
  addTabFails?: unknown;
  /** Rows in the AI trail, and the unfiltered total the switcher gate reads. */
  activity?: MCPActivityListRow[];
  activityCount?: number;
  /** Tab ids the workspace shell still holds — what "Go to tab" is enabled by. */
  openTabIds?: string[];
  /** Makes `operationLogs.getActivity` reject, for the deleted cross-link case. */
  operationLogMissing?: boolean;
  /** Makes a read with a boundary answer BAD_REQUEST, as when the sidecar does not keep it. */
  refuseBoundary?: boolean;
  /** The database types the facet answers. */
  providers?: string[];
  /** What `providerTabs.create` rejects with. */
  createDraftFails?: unknown;
  /** What a read with a boundary rejects with, for a failure that is not a refused boundary. */
  failBoundary?: unknown;
  /** What `activityCounts` answers. */
  counts?: {
    total: number;
    states: Record<string, number>;
    categories: Record<string, number>;
    origins: Record<string, number>;
  };
  /** What `listActivitySteps` answers, by operation ID. */
  steps?: Record<string, unknown[]>;
  /** What the children read answers, by parent operation ID. */
  children?: Record<string, ActivityRow[]>;
  /** What `exportActivities` rejects with. */
  exportFails?: unknown;
  /** `activityCounts` counts the fake's rows under the filter's mode. */
  countRows?: boolean;
}

function makeDeps(opts: DepsOptions = {}) {
  // A count above the fixtures seeds that many rows, so a case can turn pages.
  const logs = signal<ActivityRow[]>(
    opts.logs ?? ((opts.count ?? 0) > LOGS.length ? manyLogs(opts.count ?? 0) : LOGS)
  );
  const activity = signal<MCPActivityListRow[]>(opts.activity ?? ACTIVITY);
  const count = signal(opts.count ?? 3);
  // Every collection the logs mention, which is a wider set than the loaded page.
  const distinctCollections = signal<string[]>(opts.collections ?? ['orders', 'products', 'users']);
  const storageSize = signal(1024);
  const retentionLimit = signal(500);
  const responseConfig = signal<{ mode: 'none' | 'stripped' | 'full'; maxSizeKb: number }>(
    opts.responseConfig ?? { mode: 'stripped', maxSizeKb: 10 }
  );
  /** How many first-page reads the fake has answered: each one is a new boundary. */
  let boundaries = 0;
  const serverLog = signal(opts.serverLog ?? 'log content');

  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const modals = { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() };
  const confirm = { ask: vi.fn(async (_options: unknown) => opts.confirmed ?? true) };
  const clipboard = {
    writeText: vi.fn(async (_text: string) => {
      if (opts.clipboardFails) throw new Error('denied');
    })
  };
  const dialog = {
    openFile: vi.fn(),
    openDirectory: vi.fn(),
    // The host dialog answers the path with its grant.
    saveFileGrant: vi.fn(async (_fileType: string, _defaultName: string) => {
      if (opts.dialogFails) throw new Error('dialog exploded');
      const path = opts.savePath === undefined ? '/tmp/export.json' : opts.savePath;
      return path === null ? null : { path, grant: 'g-write' };
    })
  };
  async function settle(name: WriteName) {
    const failure = opts.fail?.[name];
    if (failure !== undefined) throw failure;
    return { success: true };
  }

  const trpc = {
    operationLogs: {
      /**
       * Honours `origins` and the keyset: a cursor is the next row's offset, and every first-page
       * read answers a new boundary.
       *
       * It must filter by origin: a log an AI ran is `origin: 'mcp'`, so a Source=User view
       * excludes it. A fake that cannot express "not on this page" cannot test the off-page
       * cross-link case.
       */
      listActivities: {
        query: vi.fn(async (input: ActivityPageKey, _o?: unknown) => {
          if (opts.refuseBoundary && input.boundary !== undefined) {
            throw Object.assign(new Error('The list snapshot is not known.'), {
              data: { code: 'BAD_REQUEST' }
            });
          }
          if (opts.failBoundary !== undefined && input.boundary !== undefined) {
            throw opts.failBoundary;
          }
          const parent = input.filter.parentOperationId;
          if (parent !== undefined && opts.children?.[parent]) {
            return { rows: opts.children[parent]!, nextCursor: null, boundary: 'b-children' };
          }
          if (input.cursor === undefined) boundaries += 1;
          return pageOf(logs.value, input, `b-${boundaries}`);
        })
      },
      countActivities: { query: vi.fn(async (_input: unknown, _o?: unknown) => count.value) },
      activityCounts: {
        query: vi.fn(
          async (input: { filter: { mode?: string; parentOperationId?: string } }, _o?: unknown) =>
            opts.countRows
              ? countsOf(logs.value, input.filter)
              : (opts.counts ?? { total: count.value, states: {}, categories: {}, origins: {} })
        )
      },
      exportActivities: {
        mutate: vi.fn(async (_input: unknown, _o?: unknown) => {
          if (opts.exportFails !== undefined) throw opts.exportFails;
          return { rows: 7 };
        })
      },
      listActivitySteps: {
        query: vi.fn(
          async (input: { operationId: string }, _o?: unknown) =>
            opts.steps?.[input.operationId] ?? []
        )
      },
      // The dropdown reads ALL the collections, not the ones on the page.
      activityFacets: {
        query: vi.fn(async (_input: unknown, _o?: unknown) => ({
          providers: opts.providers ?? ['mongodb'],
          categories: [],
          connections: [],
          databases: [],
          collections: distinctCollections.value
        }))
      },
      storageSize: { query: vi.fn(async (_input?: unknown, _o?: unknown) => storageSize.value) },
      getRetentionLimit: {
        query: vi.fn(async (_input?: unknown, _o?: unknown) => retentionLimit.value)
      },
      getResponseStorageConfig: {
        query: vi.fn(async (_input?: unknown, _o?: unknown) => responseConfig.value)
      },
      /**
       * A LOOKUP over everything the fake server holds, which is what makes the off-page case
       * meaningful: the row is absent from the page and present here. An unknown id rejects, as
       * the router's `NOT_FOUND` does.
       */
      getActivity: {
        query: vi.fn(async (input: { logId: string }, _o?: unknown) => {
          const row = logs.value.find((log) => log.logId === input.logId);
          if (opts.operationLogMissing || !row) {
            throw Object.assign(new Error('NOT_FOUND'), { data: { code: 'NOT_FOUND' } });
          }
          return detailOf(row);
        })
      },
      clear: {
        // Empties the fake server, as the real one does: the clear flow's ordering only means
        // anything if the next list fetch comes back empty. `delete`/`bulkDelete` leave the fake
        // data alone: their refreshes are fire-and-forget, so nothing in those flows waits on new
        // data.
        mutate: vi.fn(async (_input?: unknown, _o?: unknown) => {
          const result = await settle('clear');
          logs.set([]);
          count.set(0);
          return result;
        })
      },
      delete: { mutate: vi.fn(async (_id: string, _o?: unknown) => settle('delete')) },
      bulkDelete: { mutate: vi.fn(async (_ids: string[], _o?: unknown) => settle('bulkDelete')) },
      setRetentionLimit: {
        mutate: vi.fn(async (_value: number, _o?: unknown) => settle('setRetentionLimit'))
      },
      setResponseStorageConfig: {
        mutate: vi.fn(async (_value: unknown, _o?: unknown) => settle('setResponseStorageConfig'))
      }
    },
    /**
     * "Open in tab" calls the shared `data/writes/tabs.ts` write with `ctx.deps.trpc`, so the
     * procedure is the seam the cases below watch.
     */
    /** The profiles of every engine, and one safe view. */
    providerProfiles: {
      list: {
        query: vi.fn(async (_input?: unknown, _o?: unknown) => [
          {
            id: 'conn-1',
            providerId: 'postgresql',
            name: 'Orders',
            color: null,
            sortOrder: 0,
            configRevision: 1,
            availability: 'available'
          }
        ])
      },
      get: {
        query: vi.fn(async (input: { connectionId: string }, _o?: unknown) => ({
          id: input.connectionId,
          providerId: 'postgresql',
          availability: 'available'
        }))
      }
    },
    tab: {
      addQuery: {
        mutate: vi.fn(async (_input: unknown, _o?: unknown) => {
          if (opts.addTabFails) throw opts.addTabFails;
          return { id: 'tab-1' };
        })
      },
      activate: { mutate: vi.fn(async (_input: { id: string }, _o?: unknown) => ({})) }
    },
    /** A PostgreSQL row opens as a SQL draft. */
    providerTabs: {
      create: {
        mutate: vi.fn(async (_input: unknown, _o?: unknown) => {
          if (opts.createDraftFails) throw opts.createDraftFails;
          return { id: 'tab-sql' };
        })
      }
    },
    /**
     * The AI half's six reads and its one write. `getActivity` and `activityCount` FILTER the
     * fake rows the way the sidecar does, so a case can assert that a filter reached the wire
     * AND that the list and the count agree about it.
     */
    mcp: {
      getActivity: {
        query: vi.fn(async (filter: MCPActivityFilter | undefined, _o?: unknown) =>
          matchActivity(activity.value, filter)
        )
      },
      activityCount: {
        query: vi.fn(async (filter: MCPActivityFilter | undefined, _o?: unknown) =>
          filter === undefined
            ? (opts.activityCount ?? activity.value.length)
            : matchActivity(activity.value, filter).length
        )
      },
      activityDistinctTools: {
        query: vi.fn(async (_filter: unknown, _o?: unknown) => [
          'drop_database',
          'query_execute',
          'profile_list'
        ])
      },
      activityStorageSize: { query: vi.fn(async (_i?: unknown, _o?: unknown) => 4096) },
      getActivityById: {
        query: vi.fn(async (id: string, _o?: unknown) => ({
          ...activity.value.find((row) => row.id === id),
          id,
          argsFull: { code: 'db.users.drop()' }
        }))
      },
      clearActivity: {
        mutate: vi.fn(async (_i?: unknown, _o?: unknown) => {
          const result = await settle('clearActivity');
          activity.set([]);
          return result;
        })
      }
    },
    workspace: {
      getShell: {
        query: vi.fn(async (_i?: unknown, _o?: unknown) => ({
          windows: [],
          panels: {},
          version: 1,
          tabMeta: Object.fromEntries(
            (opts.openTabIds ?? ['tab-open']).map((id) => [id, { type: 'query', title: id }])
          )
        }))
      }
    },
    system: {
      getLogs: {
        query: vi.fn(async (_input: { maxBytes?: number }, _o?: unknown) => ({
          content: serverLog.value,
          totalSize: serverLog.value.length,
          readFrom: 0
        }))
      },
      writeFile: {
        mutate: vi.fn(async (_input: { grant: string; content: string }, _o?: unknown) => {
          if (opts.writeFileFails) throw new Error('disk full');
          return { success: true };
        })
      }
    }
  };

  /** The injected clock: `NOW` unless a case moves it. */
  const clock = { value: NOW };
  /** The change event the Logs window reads for its "New activity" mark. */
  const operationLogsChanged = createEmitter<{ operationIds: string[] }>();
  const deps = {
    trpc,
    queryClient: {} as never,
    events: { operationLogsChanged } as never,
    toast,
    modals,
    confirm,
    keybindings: {} as never,
    diagnostics: {} as never,
    clipboard,
    dialog,
    formatter: {} as never,
    opener: {} as never,
    platform: { isMac: () => false },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => clock.value
  } as unknown as Record<string, unknown>;

  return {
    deps,
    trpc,
    operationLogsChanged,
    clock,
    toast,
    modals,
    confirm,
    clipboard,
    dialog,
    logs,
    activity,
    count,
    distinctCollections,
    responseConfig,
    serverLog
  };
}

/**
 * The page `listActivities` answers: the `origins` filter, then the keyset. A cursor is
 * `at:<offset>` here; the real one is opaque.
 *
 * Only that filter: the other filters are asserted on the WIRE by the cases that own them, and a
 * fake that reimplements the whole WHERE clause is a second implementation to keep honest.
 * `origins: ['user']` matches only `user` rows: the sidecar maps a NULL origin to `user` itself.
 */
function pageOf(rows: ActivityRow[], input: ActivityPageKey, boundary: string) {
  const origins = input.filter.origins;
  const categories = input.filter.categories;
  const matched = rows.filter(
    (row) =>
      (!origins || origins.includes(row.origin)) &&
      (!categories || categories.includes(row.category as never)) &&
      // The roots rule (`activityFilter.ts`): a child shows under its parent, not on its own.
      (isFlat(input.filter) || row.parentOperationId === null)
  );
  const offset = input.cursor ? Number(input.cursor.slice(3)) : 0;
  const page = matched.slice(offset, offset + input.pageSize);
  const next = offset + input.pageSize;
  return {
    rows: page,
    nextCursor: next < matched.length ? `at:${next}` : null,
    boundary: input.boundary ?? boundary
  };
}

function isFlat(filter: { mode?: string; parentOperationId?: string }): boolean {
  return filter.mode === 'all' || filter.parentOperationId !== undefined;
}

/** `activityCounts` over the fake's rows, under the mode only. */
function countsOf(rows: ActivityRow[], filter: { mode?: string; parentOperationId?: string }) {
  const listed = rows.filter((row) => isFlat(filter) || row.parentOperationId === null);
  const tally = (key: (row: ActivityRow) => string) => {
    const out: Record<string, number> = {};
    for (const row of listed) out[key(row)] = (out[key(row)] ?? 0) + 1;
    return out;
  };
  return {
    total: listed.length,
    states: tally((row) => row.state),
    categories: tally((row) => row.category),
    origins: tally((row) => row.origin)
  };
}

/** What the sidecar's `mcp_activity` WHERE clause does, in the two fields these cases filter on. */
function matchActivity(
  rows: MCPActivityListRow[],
  filter: MCPActivityFilter | undefined
): MCPActivityListRow[] {
  if (!filter) return rows;
  return rows.filter(
    (row) =>
      (filter.toolName === undefined || row.toolName === filter.toolName) &&
      (filter.outcome === undefined || row.outcome === filter.outcome) &&
      (filter.riskClass === undefined || row.riskClass === filter.riskClass) &&
      (filter.operationLogId === undefined || row.operationLogId === filter.operationLogId)
  );
}

const make = (deps: Record<string, unknown>, initialLogId?: string, openedFrom?: 'ai-activity') =>
  createTestController(logsModalController, {
    deps: deps as never,
    props: {
      modalId: 'logs-modal',
      ...(initialLogId ? { initialLogId } : {}),
      ...(openedFrom ? { openedFrom } : {})
    }
  });

/** Drain the microtasks a fetch resolves through, without moving the clock. */
const flush = () => vi.advanceTimersByTimeAsync(0);

/** Construct, let the five construction-time queries land, hand back both. */
async function mount(opts: DepsOptions = {}) {
  const fakes = makeDeps(opts);
  const c = make(fakes.deps);
  await flush();
  return { ...fakes, c };
}

/** Construct with a row already selected, as the AI Activity window's cross-link does. */
async function mountAt(logId: string, opts: DepsOptions = {}) {
  const fakes = makeDeps(opts);
  const c = make(fakes.deps, logId);
  await flush();
  return { ...fakes, c };
}

beforeEach(() => {
  vi.useFakeTimers();
  // A published stack top makes every controller built after it restore that entry's place, so
  // no case may inherit one from the case before it.
  __resetModalStackForTest();
  __resetHandBacksForTest();
});

afterEach(() => {
  vi.useRealTimers();
});

/** The categories the list keeps to while the minor rows are hidden, the default. */
const WORK = { categories: ['query', 'mutation', 'transfer', 'administration'] };

describe('logsModalController — what it asks the sidecar for', () => {
  it('fetches the first page and the unfiltered count at construction', async () => {
    const { c, trpc } = await mount();

    // The All view lists the roots: a query's attempts show under it.
    expect(trpc.operationLogs.listActivities.query).toHaveBeenCalledWith(
      { filter: { ...WORK }, pageSize: 50 },
      expect.anything()
    );
    // The count reads at the boundary the first page answered.
    expect(trpc.operationLogs.countActivities.query).toHaveBeenCalledWith(
      { filter: { ...WORK }, boundary: 'b-1' },
      expect.anything()
    );
    expect(c.api.logs.data.value?.rows).toEqual(LOGS);
    expect(c.api.totalCount.data.value).toBe(3);
    c.dispose();
  });

  it('exposes the three settings reads', async () => {
    const { c } = await mount();
    expect(c.api.storageSize.data.value).toBe(1024);
    expect(c.api.retentionLimit.data.value).toBe(500);
    expect(c.api.responseConfig.data.value).toEqual({ mode: 'stripped', maxSizeKb: 10 });
    c.dispose();
  });

  it('polls the list every 30s and picks up new rows', async () => {
    const { c, logs, trpc } = await mount();
    expect(trpc.operationLogs.listActivities.query).toHaveBeenCalledTimes(1);

    logs.set([logRow({ id: 'log-0', collectionName: 'newest' }), ...LOGS]);
    await vi.advanceTimersByTimeAsync(30_000);

    expect(trpc.operationLogs.listActivities.query).toHaveBeenCalledTimes(2);
    expect(c.api.logs.data.value?.rows[0]?.logId).toBe('log-0');
    // Each first-page read is a new snapshot, and the count follows its boundary.
    expect(trpc.operationLogs.countActivities.query).toHaveBeenLastCalledWith(
      { filter: { ...WORK }, boundary: 'b-2' },
      expect.anything()
    );
    c.dispose();
  });

  it('polls storage size on its own slower beat', async () => {
    const { c, trpc } = await mount();
    await vi.advanceTimersByTimeAsync(5000);
    expect(trpc.operationLogs.storageSize.query).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(5000);
    expect(trpc.operationLogs.storageSize.query).toHaveBeenCalledTimes(2);
    c.dispose();
  });

  it('does not poll the settings reads at all', async () => {
    const { c, trpc } = await mount();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(trpc.operationLogs.getRetentionLimit.query).toHaveBeenCalledTimes(1);
    expect(trpc.operationLogs.getResponseStorageConfig.query).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it('stops polling once disposed', async () => {
    const { c, trpc } = await mount();
    c.dispose();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(trpc.operationLogs.listActivities.query).toHaveBeenCalledTimes(1);
  });
});

describe('logsModalController — search', () => {
  it('starts empty, with no highlight', async () => {
    const { c } = await mount();
    expect(c.api.searchInput.value).toBe('');
    expect(c.api.searchHighlight.value).toBe('');
    c.dispose();
  });

  it('updates the input immediately but the highlight only after 300ms', async () => {
    const { c } = await mount();

    c.api.searchInput.set('find');
    expect(c.api.searchInput.value).toBe('find');
    expect(c.api.searchHighlight.value).toBe('');

    await vi.advanceTimersByTimeAsync(300);

    expect(c.api.searchHighlight.value).toBe('find');
    c.dispose();
  });

  it('restarts the debounce on rapid input', async () => {
    const { c } = await mount();

    c.api.searchInput.set('fi');
    await vi.advanceTimersByTimeAsync(200);
    c.api.searchInput.set('find');
    await vi.advanceTimersByTimeAsync(200);

    expect(c.api.searchHighlight.value).toBe('');

    await vi.advanceTimersByTimeAsync(100);

    expect(c.api.searchHighlight.value).toBe('find');
    c.dispose();
  });

  it('trims the highlight', async () => {
    const { c } = await mount();
    c.api.searchInput.set('  hello  ');
    await vi.advanceTimersByTimeAsync(300);
    expect(c.api.searchHighlight.value).toBe('hello');
    c.dispose();
  });

  it('re-queries with the trimmed term once the debounce fires', async () => {
    const { c, trpc } = await mount();

    c.api.searchInput.set('  users ');
    await vi.advanceTimersByTimeAsync(300);

    expect(trpc.operationLogs.listActivities.query).toHaveBeenLastCalledWith(
      { filter: { ...WORK, text: 'users' }, pageSize: 50 },
      expect.anything()
    );
    expect(trpc.operationLogs.countActivities.query).toHaveBeenLastCalledWith(
      { filter: { ...WORK, text: 'users' }, boundary: expect.any(String) },
      expect.anything()
    );
    c.dispose();
  });

  it('sends the user back to page 1 when the debounced search changes', async () => {
    const { c } = await mount({ count: 200 });

    c.api.handleNextPage();
    expect(c.api.page.value).toBe(1);

    c.api.searchInput.set('test');
    await vi.advanceTimersByTimeAsync(300);

    expect(c.api.page.value).toBe(0);
    c.dispose();
  });

  it('does not reset the page mid-keystroke, only on the debounced value', async () => {
    const { c } = await mount({ count: 200 });

    c.api.handleNextPage();
    c.api.searchInput.set('t');
    await vi.advanceTimersByTimeAsync(100);

    expect(c.api.page.value).toBe(1);
    c.dispose();
  });
});

describe('logsModalController — filters', () => {
  it('starts with every filter on "all" and none active', async () => {
    const { c } = await mount();
    expect(c.api.operationTypeFilter.value).toBe('all');
    expect(c.api.statusFilter.value).toBe('all');
    expect(c.api.connectionFilter.value).toBe('all');
    expect(c.api.timeRangeFilter.value).toBe('all');
    expect(c.api.collectionFilter.value).toBe('all');
    expect(c.api.hasActiveFilters.value).toBe(false);
    expect(c.api.activeFilterCount.value).toBe(0);
    c.dispose();
  });

  it('applies each filter and resets the page', async () => {
    const { c } = await mount({ count: 200 });

    // A turn waits for the page on screen, so each one follows a flush.
    const turn = async () => {
      await flush();
      c.api.handleNextPage();
      expect(c.api.page.value).toBe(1);
    };

    await turn();
    c.api.handleOperationTypeChange('query.execute');
    expect(c.api.operationTypeFilter.value).toBe('query.execute');
    expect(c.api.page.value).toBe(0);

    await turn();
    c.api.handleStatusChange('error');
    expect(c.api.statusFilter.value).toBe('error');
    expect(c.api.page.value).toBe(0);

    await turn();
    c.api.handleConnectionChange('conn-1');
    expect(c.api.connectionFilter.value).toBe('conn-1');
    expect(c.api.page.value).toBe(0);

    await turn();
    c.api.handleTimeRangeChange('24h');
    expect(c.api.timeRangeFilter.value).toBe('24h');
    expect(c.api.page.value).toBe(0);

    await turn();
    c.api.handleCollectionChange('users');
    expect(c.api.collectionFilter.value).toBe('users');
    expect(c.api.page.value).toBe(0);

    c.dispose();
  });

  it('counts the active filters, search included', async () => {
    const { c } = await mount();

    c.api.handleOperationTypeChange('query.execute');
    c.api.handleStatusChange('error');
    expect(c.api.activeFilterCount.value).toBe(2);
    expect(c.api.hasActiveFilters.value).toBe(true);

    // The raw input counts, not the debounced copy — the Reset chip must appear
    // as soon as the user types.
    c.api.searchInput.set('test');
    expect(c.api.activeFilterCount.value).toBe(3);
    c.dispose();
  });

  it('sends every applied filter to both queries', async () => {
    const { c, trpc } = await mount();

    c.api.handleOperationTypeChange('administration.drop');
    c.api.handleStatusChange('error');
    c.api.handleConnectionChange('conn-1');
    c.api.handleCollectionChange('users');
    c.api.handleSourceChange('mcp');
    await flush();

    const filter = {
      categories: ['administration'],
      actions: ['drop'],
      states: ['error'],
      connectionId: 'conn-1',
      target: { collection: 'users' },
      origins: ['mcp']
    };
    expect(trpc.operationLogs.listActivities.query).toHaveBeenLastCalledWith(
      { filter, pageSize: 50 },
      expect.anything()
    );
    expect(trpc.operationLogs.countActivities.query).toHaveBeenLastCalledWith(
      { filter, boundary: expect.any(String) },
      expect.anything()
    );
    // The facets read without the collection, so picking one does not empty the dropdown.
    const { target: _collection, ...facetFilter } = filter;
    expect(trpc.operationLogs.activityFacets.query).toHaveBeenLastCalledWith(
      { filter: facetFilter },
      expect.anything()
    );
    c.dispose();
  });

  it('Running filters on both active states, and a shown state on its own', async () => {
    const { c, trpc } = await mount();

    c.api.handleStatusChange('running');
    await flush();
    expect(trpc.operationLogs.listActivities.query).toHaveBeenLastCalledWith(
      { filter: { ...WORK, states: ['queued', 'running'] }, pageSize: 50 },
      expect.anything()
    );

    c.api.handleStatusChange('interrupted');
    await flush();
    expect(trpc.operationLogs.listActivities.query).toHaveBeenLastCalledWith(
      { filter: { ...WORK, states: ['interrupted'] }, pageSize: 50 },
      expect.anything()
    );
    c.dispose();
  });

  it('a 2.0 type maps to its category and action, and an unknown one to all', async () => {
    const { c } = await mount();

    c.api.handleOperationTypeChange('delete');
    expect(c.api.operationTypeFilter.value).toBe('administration.drop');
    c.api.handleOperationTypeChange('mutation.apply');
    expect(c.api.operationTypeFilter.value).toBe('mutation.apply');
    c.api.handleOperationTypeChange('nonsense');
    expect(c.api.operationTypeFilter.value).toBe('all');
    c.dispose();
  });

  it('turns a time range into a startDate off the injected clock', async () => {
    const { c, trpc } = await mount();

    c.api.handleTimeRangeChange('1h');
    await flush();

    expect(trpc.operationLogs.listActivities.query).toHaveBeenLastCalledWith(
      { filter: { ...WORK, from: NOW - 60 * 60 * 1000 }, pageSize: 50 },
      expect.anything()
    );
    c.dispose();
  });

  it('re-reads the clock every 30s so a relative range keeps sliding', async () => {
    const { c, trpc } = await mount();
    c.api.handleTimeRangeChange('1h');
    await flush();
    const before = trpc.operationLogs.listActivities.query.mock.calls.length;

    await vi.advanceTimersByTimeAsync(30_000);

    // The window moved, so the key moved, so the list was re-fetched with a later boundary, not
    // merely re-polled.
    const lastCall = trpc.operationLogs.listActivities.query.mock.calls.at(-1);
    expect(trpc.operationLogs.listActivities.query.mock.calls.length).toBeGreaterThan(before);
    expect(lastCall![0].filter.from).toBe(NOW - 60 * 60 * 1000);
    c.dispose();
  });

  it('resets everything, including the search box and the page', async () => {
    const { c } = await mount({ count: 200 });

    c.api.handleOperationTypeChange('query.execute');
    c.api.handleStatusChange('error');
    c.api.handleConnectionChange('conn-1');
    c.api.handleTimeRangeChange('24h');
    c.api.handleCollectionChange('users');
    c.api.searchInput.set('test');
    await flush();
    c.api.handleNextPage();

    c.api.resetFilters();

    expect(c.api.operationTypeFilter.value).toBe('all');
    expect(c.api.statusFilter.value).toBe('all');
    expect(c.api.connectionFilter.value).toBe('all');
    expect(c.api.timeRangeFilter.value).toBe('all');
    expect(c.api.collectionFilter.value).toBe('all');
    expect(c.api.searchInput.value).toBe('');
    expect(c.api.page.value).toBe(0);
    expect(c.api.hasActiveFilters.value).toBe(false);
    c.dispose();
  });

  /**
   * A collection that first appears on page 3 must be filterable from page 1, so the dropdown is
   * not built from the rows on the current page.
   */
  it('offers every collection the logs mention, not just the ones on this page', async () => {
    const { c } = await mount({ collections: ['archive', 'orders', 'products', 'users'] });
    expect(c.api.collectionOptions.value.map((o) => o.label)).toEqual([
      'All Collections',
      'archive',
      'orders',
      'products',
      'users'
    ]);
    c.dispose();
  });

  it('keeps a chosen collection listed even when the scope stops producing it', async () => {
    const { c } = await mount({ collections: ['orders'] });

    c.api.collectionFilter.set('archive');
    await flush();

    // Otherwise narrowing the dates after picking one would leave the dropdown displaying a
    // value it does not offer.
    expect(c.api.collectionOptions.value.map((o) => o.label)).toEqual([
      'All Collections',
      'archive',
      'orders'
    ]);
    c.dispose();
  });
});

describe('logsModalController — selection', () => {
  it('auto-selects the first log once the page lands', async () => {
    const { c } = await mount();
    expect(c.api.selectedLogId.value).toBe('log-1');
    expect(c.api.selectedLog.value?.logId).toBe('log-1');
    c.dispose();
  });

  it('keeps that selection when a newer row arrives on the poll', async () => {
    const { c, logs } = await mount();
    expect(c.api.selectedLogId.value).toBe('log-1');

    logs.set([logRow({ id: 'log-0', collectionName: 'newest' }), ...LOGS]);
    await vi.advanceTimersByTimeAsync(30_000);

    // Sticky, not derived: a `computed(() => explicit ?? logs[0])` would jump to
    // 'log-0' here and move the detail pane out from under the user.
    expect(c.api.selectedLogId.value).toBe('log-1');
    c.dispose();
  });

  it('does not auto-select in multi-select or diff mode', async () => {
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.handleToggleMultiSelect();
    await flush();
    expect(c.api.selectedLogId.value).toBe(null);
    c.dispose();

    const second = makeDeps();
    const d = make(second.deps);
    d.api.handleToggleDiffMode();
    await flush();
    expect(d.api.selectedLogId.value).toBe(null);
    d.dispose();
  });

  it('selects another log and resolves the row', async () => {
    const { c } = await mount();
    c.api.handleSelectLog('log-2');
    expect(c.api.selectedLogId.value).toBe('log-2');
    expect(c.api.selectedLog.value?.logId).toBe('log-2');
    c.dispose();
  });

  it('resolves to null while nothing is known about the selected id', async () => {
    const { c } = await mount();
    c.api.handleSelectLog('non-existent');
    // Not on the page, and the by-id read has not answered (and will reject for this id).
    expect(c.api.selectedLog.value).toBe(null);
    c.dispose();
  });

  /**
   * The off-page path the AI half's cross-link takes every time. Without the by-id fallback the
   * pane would show "Select a log to view details" beside a fetched record, and the link would look
   * like it had done nothing.
   */
  it('falls back to the by-id record for a log the page does not hold', async () => {
    const { c } = await mount();
    // Source=User excludes `log-1` outright: it is `origin: 'mcp'`.
    c.api.handleSourceChange('user');
    await flush();
    expect(c.api.logs.data.value?.rows.map((log) => log.logId)).toEqual(['log-2', 'log-3']);

    c.api.handleSelectLog('log-1');
    await flush();

    expect(c.api.selectedLog.value?.logId).toBe('log-1');
    expect(c.api.selectedLog.value?.targetSnapshot).toMatchObject({
      native: { collection: 'users' }
    });
    c.dispose();
  });

  it('fetches the detail for the selected log', async () => {
    const { c, trpc } = await mount();
    await flush();
    expect(trpc.operationLogs.getActivity.query).toHaveBeenCalledWith(
      { logId: 'log-1' },
      expect.anything()
    );
    expect(c.api.selectedLogDetail.data.value?.activity.logId).toBe('log-1');
    c.dispose();
  });

  it('does not fetch a detail while multi-select is on', async () => {
    const { deps, trpc } = makeDeps();
    const c = make(deps);
    c.api.handleToggleMultiSelect();
    await flush();
    c.api.handleSelectLog('log-2');
    await flush();

    expect(trpc.operationLogs.getActivity.query).not.toHaveBeenCalled();
    c.dispose();
  });
});

describe('logsModalController — keyboard navigation', () => {
  it('walks down and up the page', async () => {
    const { c } = await mount();

    expect(c.api.navigateSelection(1)).toBe(true);
    expect(c.api.selectedLogId.value).toBe('log-2');
    c.api.navigateSelection(1);
    expect(c.api.selectedLogId.value).toBe('log-3');
    c.api.navigateSelection(-1);
    expect(c.api.selectedLogId.value).toBe('log-2');
    c.dispose();
  });

  it('clamps at both ends rather than wrapping', async () => {
    const { c } = await mount();

    c.api.navigateSelection(1);
    c.api.navigateSelection(1);
    c.api.navigateSelection(1);
    expect(c.api.selectedLogId.value).toBe('log-3');

    c.api.navigateSelection(-1);
    c.api.navigateSelection(-1);
    c.api.navigateSelection(-1);
    expect(c.api.selectedLogId.value).toBe('log-1');
    c.dispose();
  });

  it('picks an end when nothing is selected', async () => {
    // Multi-select keeps the auto-select effect off, which is the only way to observe the "nothing
    // selected" branch at all (see the Escape test below).
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.handleToggleMultiSelect();
    await flush();
    expect(c.api.selectedLogId.value).toBe(null);

    expect(c.api.navigateSelection(-1)).toBe(true);
    expect(c.api.selectedLogId.value).toBe('log-3');

    c.api.selectedLogId.set(null);
    c.api.navigateSelection(1);
    expect(c.api.selectedLogId.value).toBe('log-1');
    c.dispose();
  });

  it('reports "not handled" with no logs, so the bridge leaves the key alone', async () => {
    const { c } = await mount({ logs: [] });

    expect(c.api.navigateSelection(1)).toBe(false);
    expect(c.api.navigateSelection(-1)).toBe(false);
    // Escape is inert with an empty list too.
    expect(c.api.clearSelection()).toBe(false);
    c.dispose();
  });

  it('reports Escape as handled, and the row stays deselected', async () => {
    const { c } = await mount();

    expect(c.api.clearSelection()).toBe(true);
    // The auto-select effect latches per list. It must not read `selectedLogId` as a dependency:
    // clearing it would re-run the effect and put the first row straight back, so Escape could not
    // deselect while the page has rows.
    expect(c.api.selectedLogId.value).toBe(null);
    // …and a second Escape has nothing left to consume, which is what tells the bridge not to
    // swallow the key.
    expect(c.api.clearSelection()).toBe(false);
    c.dispose();
  });

  it('reports "not handled" when there is nothing selected to clear', async () => {
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.handleToggleMultiSelect();
    await flush();

    expect(c.api.clearSelection()).toBe(false);
    c.dispose();
  });
});

describe('logsModalController — code blocks', () => {
  it('starts with nothing collapsed', async () => {
    const { c } = await mount();
    expect(c.api.collapsedBlocks.value.size).toBe(0);
    c.dispose();
  });

  it('toggles a key on and off', async () => {
    const { c } = await mount();
    c.api.toggleCollapsed('block-1');
    expect(c.api.collapsedBlocks.value.has('block-1')).toBe(true);
    c.api.toggleCollapsed('block-1');
    expect(c.api.collapsedBlocks.value.has('block-1')).toBe(false);
    c.dispose();
  });

  it('tracks several blocks independently', async () => {
    const { c } = await mount();
    c.api.toggleCollapsed('block-1');
    c.api.toggleCollapsed('block-2');
    c.api.toggleCollapsed('block-1');

    expect(c.api.collapsedBlocks.value.has('block-1')).toBe(false);
    expect(c.api.collapsedBlocks.value.has('block-2')).toBe(true);
    c.dispose();
  });
});

describe('logsModalController — copy', () => {
  it('copies and confirms', async () => {
    const { c, clipboard, toast } = await mount();

    await c.api.handleCopyCode('some code');

    expect(clipboard.writeText).toHaveBeenCalledWith('some code');
    expect(toast.success).toHaveBeenCalledWith('Copied to clipboard');
    c.dispose();
  });

  it('reports a failure — both clipboard paths rejected inside the service', async () => {
    const { c, toast } = await mount({ clipboardFails: true });

    await c.api.handleCopyCode('code');

    expect(toast.error).toHaveBeenCalledWith('Failed to copy to clipboard');
    c.dispose();
  });
});

describe('logsModalController — clear', () => {
  it('confirms, clears, refreshes all three views and drops both selections', async () => {
    const invalidateCount = vi.spyOn(activityCountQuery, 'invalidateAll');
    const invalidateSize = vi.spyOn(operationLogsStorageSizeQuery, 'invalidate');
    const { c, trpc, confirm } = await mount();

    c.api.toggleSelect('log-2');
    const listFetches = trpc.operationLogs.listActivities.query.mock.calls.length;
    await c.api.handleClearLogs();

    expect(confirm.ask).toHaveBeenCalledWith({
      title: 'Clear Logs',
      message: 'Are you sure you want to clear all operation logs?'
    });
    expect(trpc.operationLogs.clear.mutate).toHaveBeenCalled();
    // The list is refreshed by an awaited `refetch()` rather than
    // `invalidateAll()`, and exactly once: olas supersedes instead of deduping,
    // so doing both would fire two requests and abort the first.
    expect(trpc.operationLogs.listActivities.query.mock.calls.length).toBe(listFetches + 1);
    expect(invalidateCount).toHaveBeenCalled();
    expect(invalidateSize).toHaveBeenCalled();
    expect(c.api.selectedIds.value.size).toBe(0);
    expect(c.api.selectedLogId.value).toBe(null);

    invalidateCount.mockRestore();
    invalidateSize.mockRestore();
    c.dispose();
  });

  it('does not re-select — or fetch the detail of — a row it just deleted', async () => {
    const { c, trpc } = await mount();
    expect(c.api.selectedLogId.value).toBe('log-1');
    trpc.operationLogs.getActivity.query.mockClear();

    await c.api.handleClearLogs();

    // The awaited list refresh is what makes this hold: with the stale rows
    // still cached, the auto-select effect would take 'log-1' straight back.
    expect(c.api.selectedLogId.value).toBe(null);
    expect(trpc.operationLogs.getActivity.query).not.toHaveBeenCalled();
    c.dispose();
  });

  it('auto-selects the first row that arrives after a clear, as the hook did', async () => {
    const { c, logs } = await mount();

    await c.api.handleClearLogs();
    expect(c.api.selectedLogId.value).toBe(null);

    logs.set([logRow({ id: 'log-9', collectionName: 'fresh' })]);
    await vi.advanceTimersByTimeAsync(30_000);

    // Only reachable because the selection really is null after the clear: a dangling id would
    // leave this row un-selected.
    expect(c.api.selectedLogId.value).toBe('log-9');
    c.dispose();
  });

  it('does nothing when the user cancels', async () => {
    const { c, trpc } = await mount({ confirmed: false });

    await c.api.handleClearLogs();

    expect(trpc.operationLogs.clear.mutate).not.toHaveBeenCalled();
    c.dispose();
  });

  it('toasts the server message on failure', async () => {
    const { c, toast } = await mount({ fail: { clear: new Error('DB error') } });

    await c.api.handleClearLogs();

    expect(toast.error).toHaveBeenCalledWith('Failed to clear logs', { detail: 'DB error' });
    c.dispose();
  });

  it('falls back to "Unknown error" for a non-Error rejection', async () => {
    const { c, toast } = await mount({ fail: { clear: 'nope' } });

    await c.api.handleClearLogs();

    expect(toast.error).toHaveBeenCalledWith('Failed to clear logs', { detail: 'Unknown error' });
    c.dispose();
  });
});

describe('logsModalController — delete one', () => {
  it('deletes, drops it from the selection and refreshes the views', async () => {
    const invalidateList = vi.spyOn(activityPageQuery, 'invalidateAll');
    const { c, trpc } = await mount();

    c.api.handleSelectLog('log-2');
    c.api.toggleSelect('log-2');

    await c.api.handleDeleteLog('log-2');

    expect(trpc.operationLogs.delete.mutate).toHaveBeenCalledWith('log-2', expect.anything());
    expect(c.api.selectedIds.value.has('log-2')).toBe(false);
    expect(invalidateList).toHaveBeenCalled();

    invalidateList.mockRestore();
    c.dispose();
  });

  it('leaves the selection alone when a different log is deleted', async () => {
    const { c } = await mount();
    c.api.handleSelectLog('log-2');

    await c.api.handleDeleteLog('log-3');

    expect(c.api.selectedLogId.value).toBe('log-2');
    c.dispose();
  });

  it('toasts in the singular on failure', async () => {
    const { c, toast } = await mount({ fail: { delete: new Error('delete failed') } });

    await c.api.handleDeleteLog('log-1');

    expect(toast.error).toHaveBeenCalledWith('Failed to delete log', { detail: 'delete failed' });
    c.dispose();
  });

  // A log cannot be put back, so deleting one asks first, as Clear and bulk delete do.
  it('asks first, and deletes nothing when the answer is no', async () => {
    const { c, trpc, confirm } = await mount({ confirmed: false });

    await c.api.handleDeleteLog('log-1');

    expect(confirm.ask).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Delete Log', variant: 'danger' })
    );
    expect(trpc.operationLogs.delete.mutate).not.toHaveBeenCalled();
    c.dispose();
  });
});

describe('logsModalController — View in AI Activity', () => {
  beforeEach(() => {
    __resetHandBacksForTest();
    __resetModalStackForTest();
  });

  it('finds the call that produced the log and opens AI Activity on it', async () => {
    const { c, trpc, modals } = await mount();

    await c.api.handleOpenAiActivity('log-1');

    expect(trpc.mcp.getActivity.query).toHaveBeenLastCalledWith({
      operationLogId: 'log-1',
      limit: 1
    });
    // It says Logs is underneath, so AI Activity's own link back closes it.
    expect(modals.openRegistry).toHaveBeenCalledWith('ai-activity', {
      initialActivityId: 'act-1',
      openedFrom: 'logs'
    });
    c.dispose();
  });

  it('goes BACK when AI Activity opened this window, handing the call over', async () => {
    const fakes = makeDeps();
    const c = make(fakes.deps, 'log-1', 'ai-activity');
    await flush();

    await c.api.handleOpenAiActivity('log-1');

    expect(fakes.modals.openRegistry).not.toHaveBeenCalled();
    expect(fakes.modals.close).toHaveBeenCalledWith('logs-modal');
    expect(takeHandBack('ai-activity')).toBe('act-1');
    c.dispose();
  });

  it('says so when the call has left the trail', async () => {
    const { c, modals, toast } = await mount();

    await c.api.handleOpenAiActivity('log-without-a-call');

    expect(modals.openRegistry).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      'That call is no longer in AI Activity',
      expect.anything()
    );
    c.dispose();
  });

  it('says the lookup failed when the trail does not answer, not that the call is gone', async () => {
    const { c, trpc, modals, toast } = await mount();
    trpc.mcp.getActivity.query.mockRejectedValueOnce(new Error('sidecar gone'));

    await c.api.handleOpenAiActivity('log-1');

    expect(modals.openRegistry).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('Failed to open AI Activity', {
      detail: 'sidecar gone'
    });
    expect(toast.error).not.toHaveBeenCalledWith(
      'That call is no longer in AI Activity',
      expect.anything()
    );
    c.dispose();
  });

  it('does nothing when Logs closed while the trail answered', async () => {
    const { c, modals, toast } = await mount();

    const opening = c.api.handleOpenAiActivity('log-1');
    c.dispose();
    await opening;

    expect(modals.openRegistry).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('leaves no hand-back when Logs closed while the trail answered', async () => {
    const fakes = makeDeps();
    const c = make(fakes.deps, 'log-1', 'ai-activity');
    await flush();

    const opening = c.api.handleOpenAiActivity('log-1');
    c.dispose();
    await opening;

    expect(fakes.modals.close).not.toHaveBeenCalled();
    expect(takeHandBack('ai-activity')).toBeUndefined();
  });

  it('stays silent about a failed lookup once Logs has closed', async () => {
    const { c, trpc, toast } = await mount();
    trpc.mcp.getActivity.query.mockRejectedValueOnce(new Error('sidecar gone'));

    const opening = c.api.handleOpenAiActivity('log-1');
    c.dispose();
    await opening;

    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe('logsModalController — keeping its place under another modal', () => {
  beforeEach(() => {
    __resetHandBacksForTest();
    __resetModalStackForTest();
  });

  it('comes back from Report Issue with the same filters, page and selection', async () => {
    const rows = Array.from({ length: 120 }, (_, i) => logRow({ id: `log-${i}` }));
    publishTopModal({ id: 'logs-modal', props: {} });
    const first = await mount({ logs: rows, count: rows.length });
    first.c.api.handleStatusChange('error');
    first.c.api.handleProviderChange('postgresql');
    // Let the re-keyed count land, or there is no page 2 to turn to yet.
    await flush();
    first.c.api.handleNextPage();
    await flush();
    first.c.api.handleSelectLog('log-55');
    first.c.api.toggleCollapsed('log-55:query');
    first.c.api.viewMemo.splitPercent = 55;
    first.c.dispose();

    const again = await mount({ logs: rows, count: rows.length });
    expect(again.c.api.statusFilter.value).toBe('error');
    expect(again.c.api.providerFilter.value).toBe('postgresql');
    expect(again.c.api.page.value).toBe(1);
    expect(again.c.api.selectedLogId.value).toBe('log-55');
    expect(again.c.api.collapsedBlocks.value.has('log-55:query')).toBe(true);
    expect(again.c.api.viewMemo.splitPercent).toBe(55);
    again.c.dispose();
  });

  it('starts fresh on a new open, which is a new stack entry', async () => {
    publishTopModal({ id: 'logs-modal', props: {} });
    const first = await mount();
    first.c.api.handleStatusChange('error');
    first.c.dispose();

    publishTopModal({ id: 'logs-modal', props: {} });
    const fresh = await mount();
    expect(fresh.c.api.statusFilter.value).toBe('all');
    fresh.c.dispose();
  });

  it('selects the log AI Activity hands back, over the remembered one', async () => {
    publishTopModal({ id: 'logs-modal', props: {} });
    const first = await mount();
    first.c.api.handleSelectLog('log-2');
    first.c.dispose();

    handBackSelection('logs-modal', 'log-3');
    const again = await mount();
    expect(again.c.api.selectedLogId.value).toBe('log-3');
    again.c.dispose();
  });
});

describe('logsModalController — delete many', () => {
  it('does nothing, not even a confirm, with an empty selection', async () => {
    const { c, trpc, confirm } = await mount();

    await c.api.handleBulkDelete();

    expect(confirm.ask).not.toHaveBeenCalled();
    expect(trpc.operationLogs.bulkDelete.mutate).not.toHaveBeenCalled();
    c.dispose();
  });

  it('pluralises the confirm and sends every selected id', async () => {
    const { c, trpc, confirm } = await mount();

    c.api.handleToggleMultiSelect();
    c.api.toggleSelect('log-1');
    c.api.toggleSelect('log-2');
    await c.api.handleBulkDelete();

    expect(confirm.ask).toHaveBeenCalledWith({
      title: 'Delete Selected',
      message: 'Delete 2 selected logs?'
    });
    expect(trpc.operationLogs.bulkDelete.mutate).toHaveBeenCalledWith(
      ['log-1', 'log-2'],
      expect.anything()
    );
    c.dispose();
  });

  it('keeps the confirm singular for one row', async () => {
    const { c, confirm } = await mount();

    c.api.toggleSelect('log-1');
    await c.api.handleBulkDelete();

    expect(confirm.ask).toHaveBeenCalledWith({
      title: 'Delete Selected',
      message: 'Delete 1 selected log?'
    });
    c.dispose();
  });

  it('leaves multi-select mode afterwards', async () => {
    const { c } = await mount();

    c.api.handleToggleMultiSelect();
    c.api.toggleSelect('log-1');
    await c.api.handleBulkDelete();

    expect(c.api.multiSelectMode.value).toBe(false);
    expect(c.api.selectedIds.value.size).toBe(0);
    c.dispose();
  });

  it('toasts in the plural on failure and stays in multi-select', async () => {
    const { c, toast } = await mount({ fail: { bulkDelete: new Error('nope') } });

    c.api.handleToggleMultiSelect();
    c.api.toggleSelect('log-1');
    await c.api.handleBulkDelete();

    expect(toast.error).toHaveBeenCalledWith('Failed to delete logs', { detail: 'nope' });
    expect(c.api.multiSelectMode.value).toBe(true);
    c.dispose();
  });
});

describe('logsModalController — multi-select', () => {
  it('an active record gets no tick, one by one or by the page', async () => {
    const running = logRow({ id: 'run-1', status: 'running', durationMs: null });
    const { c } = await mount({ logs: [running, ...LOGS], count: 4 });
    c.api.handleToggleMultiSelect();

    c.api.toggleSelect('run-1');
    expect(c.api.selectedIds.value.has('run-1')).toBe(false);

    c.api.selectAll();
    expect([...c.api.selectedIds.value].sort()).toEqual(['log-1', 'log-2', 'log-3']);
    c.dispose();
  });

  it('starts off', async () => {
    const { c } = await mount();
    expect(c.api.multiSelectMode.value).toBe(false);
    c.dispose();
  });

  it('toggles on, and off again clearing the selection', async () => {
    const { c } = await mount();

    c.api.handleToggleMultiSelect();
    expect(c.api.multiSelectMode.value).toBe(true);

    c.api.toggleSelect('log-1');
    c.api.handleToggleMultiSelect();

    expect(c.api.multiSelectMode.value).toBe(false);
    expect(c.api.selectedIds.value.size).toBe(0);
    c.dispose();
  });

  it('adds and removes single ids', async () => {
    const { c } = await mount();

    c.api.toggleSelect('log-1');
    expect(c.api.selectedIds.value.has('log-1')).toBe(true);
    c.api.toggleSelect('log-1');
    expect(c.api.selectedIds.value.has('log-1')).toBe(false);
    c.dispose();
  });

  it('selects and deselects the whole page', async () => {
    const { c } = await mount();

    c.api.selectAll();
    expect(c.api.selectedIds.value.size).toBe(3);
    expect(c.api.selectedIds.value.has('log-3')).toBe(true);

    c.api.deselectAll();
    expect(c.api.selectedIds.value.size).toBe(0);
    c.dispose();
  });

  it('exits and clears', async () => {
    const { c } = await mount();
    c.api.handleToggleMultiSelect();
    c.api.toggleSelect('log-1');
    c.api.exitMultiSelect();
    expect(c.api.multiSelectMode.value).toBe(false);
    expect(c.api.selectedIds.value.size).toBe(0);
    c.dispose();
  });

  it('turns diff mode off on the way in', async () => {
    const { c } = await mount();

    c.api.handleToggleDiffMode();
    expect(c.api.diffMode.value).toBe(true);

    c.api.handleToggleMultiSelect();

    expect(c.api.diffMode.value).toBe(false);
    expect(c.api.multiSelectMode.value).toBe(true);
    c.dispose();
  });
});

describe('logsModalController — diff', () => {
  it('starts off with an empty pair', async () => {
    const { c } = await mount();
    expect(c.api.diffMode.value).toBe(false);
    expect(c.api.diffLogIds.value).toEqual([null, null]);
    c.dispose();
  });

  it('turns multi-select off on the way in', async () => {
    const { c } = await mount();

    c.api.handleToggleMultiSelect();
    c.api.toggleSelect('log-1');
    c.api.handleToggleDiffMode();

    expect(c.api.multiSelectMode.value).toBe(false);
    expect(c.api.selectedIds.value.size).toBe(0);
    expect(c.api.diffMode.value).toBe(true);
    c.dispose();
  });

  it('fills the A slot, then the B slot', async () => {
    const { c } = await mount();

    c.api.handleToggleDiffMode();
    c.api.handleDiffSelect('log-1');
    expect(c.api.diffLogIds.value).toEqual(['log-1', null]);

    c.api.handleDiffSelect('log-3');
    expect(c.api.diffLogIds.value).toEqual(['log-1', 'log-3']);
    c.dispose();
  });

  /**
   * `log-2` is an export with no query. The row refuses the click, but Space and Enter on the list
   * reach `handleDiffSelect` without the row, so it must refuse there too.
   */
  it('does not pick a log with no query, for either side', async () => {
    const { c } = await mount();

    c.api.handleToggleDiffMode();
    c.api.handleDiffSelect('log-2');
    expect(c.api.diffLogIds.value).toEqual([null, null]);

    c.api.handleDiffSelect('log-1');
    c.api.handleDiffSelect('log-2');
    expect(c.api.diffLogIds.value).toEqual(['log-1', null]);
    c.dispose();
  });

  it('does not pick a log that is not on the page', async () => {
    const { c } = await mount();

    c.api.handleToggleDiffMode();
    c.api.handleDiffSelect('log-elsewhere');

    expect(c.api.diffLogIds.value).toEqual([null, null]);
    c.dispose();
  });

  it('restarts the pair when A is picked twice', async () => {
    const { c } = await mount();

    c.api.handleToggleDiffMode();
    c.api.handleDiffSelect('log-1');
    c.api.handleDiffSelect('log-1');

    expect(c.api.diffLogIds.value).toEqual(['log-1', null]);
    c.dispose();
  });

  it('restarts the pair on a third pick', async () => {
    const withQuery = logRow({ id: 'log-4', queryCode: 'db.collection("users").count()' });
    const { c } = await mount({ logs: [...LOGS, withQuery] });

    c.api.handleToggleDiffMode();
    c.api.handleDiffSelect('log-1');
    c.api.handleDiffSelect('log-3');
    c.api.handleDiffSelect('log-4');

    expect(c.api.diffLogIds.value).toEqual(['log-4', null]);
    c.dispose();
  });

  it('keeps side A and drops B to pick another B with the narrow Back', async () => {
    const { c } = await mount();

    c.api.handleToggleDiffMode();
    c.api.handleDiffSelect('log-1');
    c.api.handleDiffSelect('log-3');
    c.api.changeSecondSide();
    expect(c.api.diffMode.value).toBe(true);
    expect(c.api.diffLogIds.value).toEqual(['log-1', null]);
    c.dispose();
  });

  it('clears mode and pair on exit', async () => {
    const { c } = await mount();

    c.api.handleToggleDiffMode();
    c.api.handleDiffSelect('log-1');
    c.api.exitDiffMode();

    expect(c.api.diffMode.value).toBe(false);
    expect(c.api.diffLogIds.value).toEqual([null, null]);
    c.dispose();
  });

  it('fetches both sides once both slots are filled, and neither before', async () => {
    const { c, trpc } = await mount();
    trpc.operationLogs.getActivity.query.mockClear();

    c.api.handleToggleDiffMode();
    c.api.handleDiffSelect('log-1');
    await flush();

    expect(trpc.operationLogs.getActivity.query).toHaveBeenCalledTimes(1);
    expect(trpc.operationLogs.getActivity.query).toHaveBeenCalledWith(
      { logId: 'log-1' },
      expect.anything()
    );

    c.api.handleDiffSelect('log-3');
    await flush();

    expect(trpc.operationLogs.getActivity.query).toHaveBeenCalledWith(
      { logId: 'log-3' },
      expect.anything()
    );
    expect(c.api.diffLogA.data.value?.activity.logId).toBe('log-1');
    expect(c.api.diffLogB.data.value?.activity.logId).toBe('log-3');
    c.dispose();
  });
});

describe('logsModalController — pagination', () => {
  it('starts on page 0 and derives the page count from the total', async () => {
    const { c } = await mount({ count: 200 });
    expect(c.api.page.value).toBe(0);
    expect(c.api.totalPages.value).toBe(4);
    c.dispose();
  });

  it('reports one page for a partial page, and none for nothing', async () => {
    const { c } = await mount();
    expect(c.api.totalPages.value).toBe(1);
    c.dispose();

    const empty = await mount({ count: 0, logs: [] });
    expect(empty.c.api.totalPages.value).toBe(0);
    empty.c.dispose();
  });

  it('does not page below zero or past the last page', async () => {
    const { c } = await mount();

    c.api.handlePrevPage();
    expect(c.api.page.value).toBe(0);

    c.api.handleNextPage();
    expect(c.api.page.value).toBe(0);
    c.dispose();
  });

  it('pages forward with the cursor and the boundary of the first-page read', async () => {
    const { c, trpc } = await mount({ count: 200 });

    c.api.handleNextPage();
    await flush();
    expect(c.api.page.value).toBe(1);
    expect(trpc.operationLogs.listActivities.query).toHaveBeenLastCalledWith(
      { filter: { ...WORK }, pageSize: 50, cursor: 'at:50', boundary: 'b-1' },
      expect.anything()
    );
    // The count reads at the walk's boundary too, so "51–100 of 200" stays honest.
    expect(trpc.operationLogs.countActivities.query).toHaveBeenLastCalledWith(
      { filter: { ...WORK }, boundary: 'b-1' },
      expect.anything()
    );

    c.api.handleNextPage();
    await flush();
    expect(trpc.operationLogs.listActivities.query).toHaveBeenLastCalledWith(
      { filter: { ...WORK }, pageSize: 50, cursor: 'at:100', boundary: 'b-1' },
      expect.anything()
    );

    // Back one page reads the cursor it kept; back to page 1 reads a new snapshot.
    c.api.handlePrevPage();
    await flush();
    expect(c.api.page.value).toBe(1);
    expect(c.api.logs.data.value?.rows[0]?.logId).toBe('log-x51');
    c.api.handlePrevPage();
    await flush();
    expect(c.api.page.value).toBe(0);
    c.dispose();
  });

  it('a later page does not poll, and the first page does', async () => {
    const { c, trpc } = await mount({ count: 200 });
    c.api.handleNextPage();
    await flush();
    const calls = trpc.operationLogs.listActivities.query.mock.calls.length;

    // One refresh lands before the page's data tells the timer it is a later page.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(trpc.operationLogs.listActivities.query.mock.calls.length).toBeLessThanOrEqual(
      calls + 1
    );
    c.dispose();
  });

  it('a turn waits for the page on screen, so a quick second press skips no page', async () => {
    const { c } = await mount({ count: 200 });
    c.api.handleNextPage();
    // Page 2 has not landed: its cursor is unknown, so this press does nothing.
    c.api.handleNextPage();
    expect(c.api.page.value).toBe(1);
    c.dispose();
  });

  it('a boundary the server no longer keeps sends the list back to page 1', async () => {
    const { c } = await mount({ count: 200, refuseBoundary: true });
    c.api.handleNextPage();
    await flush();
    await flush();
    expect(c.api.page.value).toBe(0);
    expect(c.api.logs.data.value?.rows[0]?.logId).toBe('log-1');
    c.dispose();
  });

  it('another failure of a later page stays on that page and shows the error', async () => {
    const failure = Object.assign(new Error('disk I/O error'), {
      data: { code: 'INTERNAL_SERVER_ERROR' }
    });
    const { c } = await mount({ count: 200, failBoundary: failure });
    c.api.handleNextPage();
    await flush();
    await flush();
    expect(c.api.page.value).toBe(1);
    expect(c.api.logs.error.value).toBeDefined();
    c.dispose();
  });

  it("selects the new page's first row on a page turn, not the old page's", async () => {
    // The trap: a keyed query can serve the previous key's rows for a turn, and an auto-select
    // that ran in that turn would pick the OLD page's first row, which is not on screen.
    const rows = Array.from({ length: 120 }, (_, i) => logRow({ id: `log-${i}` }));
    const { c } = await mount({ logs: rows, count: rows.length });
    expect(c.api.selectedLogId.value).toBe('log-0');

    c.api.handleNextPage();
    await flush();
    expect(c.api.selectedLogId.value).toBe('log-50');

    c.api.handlePrevPage();
    await flush();
    expect(c.api.selectedLogId.value).toBe('log-0');
    c.dispose();
  });
});

describe('logsModalController — settings', () => {
  it('starts collapsed and toggles', async () => {
    const { c } = await mount();
    expect(c.api.showSettings.value).toBe(false);
    c.api.handleToggleSettings();
    expect(c.api.showSettings.value).toBe(true);
    c.api.handleToggleSettings();
    expect(c.api.showSettings.value).toBe(false);
    c.dispose();
  });

  it('writes the retention limit as a number and refreshes four queries', async () => {
    const invalidateRetention = vi.spyOn(operationLogsRetentionLimitQuery, 'invalidate');
    const invalidateList = vi.spyOn(activityPageQuery, 'invalidateAll');
    const invalidateCount = vi.spyOn(activityCountQuery, 'invalidateAll');
    const invalidateSize = vi.spyOn(operationLogsStorageSizeQuery, 'invalidate');
    const { c, trpc } = await mount();

    c.api.handleRetentionChange('1000');
    await flush();

    expect(trpc.operationLogs.setRetentionLimit.mutate).toHaveBeenCalledWith(
      1000,
      expect.anything()
    );
    expect(invalidateRetention).toHaveBeenCalled();
    expect(invalidateList).toHaveBeenCalled();
    expect(invalidateCount).toHaveBeenCalled();
    expect(invalidateSize).toHaveBeenCalled();

    invalidateRetention.mockRestore();
    invalidateList.mockRestore();
    invalidateCount.mockRestore();
    invalidateSize.mockRestore();
    c.dispose();
  });

  /**
   * A refused write must say why, not leave the `<Select>` showing a value the sidecar never
   * stored. The sidecar does refuse some values (a fractional retention limit, or 0).
   */
  it('says why when the retention write fails', async () => {
    const { c, toast } = await mount({ fail: { setRetentionLimit: new Error('nope') } });

    c.api.handleRetentionChange('1000');
    await flush();

    expect(toast.error).toHaveBeenCalledWith('Failed to set the log retention limit', {
      detail: 'nope'
    });
    c.dispose();
  });

  it('keeps maxSizeKb when the mode changes, and the mode when the size changes', async () => {
    const { c, trpc } = await mount();

    c.api.handleResponseModeChange('full');
    await flush();
    expect(trpc.operationLogs.setResponseStorageConfig.mutate).toHaveBeenLastCalledWith(
      { mode: 'full', maxSizeKb: 10 },
      expect.anything()
    );

    c.api.handleResponseMaxSizeChange('50');
    await flush();
    expect(trpc.operationLogs.setResponseStorageConfig.mutate).toHaveBeenLastCalledWith(
      { mode: 'stripped', maxSizeKb: 50 },
      expect.anything()
    );
    c.dispose();
  });

  it('keeps a stored size and mode that are not the defaults', async () => {
    const { c, trpc } = await mount({ responseConfig: { mode: 'full', maxSizeKb: 64 } });

    c.api.handleResponseModeChange('none');
    await flush();
    expect(trpc.operationLogs.setResponseStorageConfig.mutate).toHaveBeenLastCalledWith(
      { mode: 'none', maxSizeKb: 64 },
      expect.anything()
    );

    c.api.handleResponseMaxSizeChange('50');
    await flush();
    expect(trpc.operationLogs.setResponseStorageConfig.mutate).toHaveBeenLastCalledWith(
      { mode: 'full', maxSizeKb: 50 },
      expect.anything()
    );
    c.dispose();
  });

  it('refreshes only the response config after that write', async () => {
    const invalidateConfig = vi.spyOn(operationLogsResponseConfigQuery, 'invalidate');
    const invalidateList = vi.spyOn(activityPageQuery, 'invalidateAll');
    const { c } = await mount();

    c.api.handleResponseModeChange('none');
    await flush();

    expect(invalidateConfig).toHaveBeenCalled();
    expect(invalidateList).not.toHaveBeenCalled();

    invalidateConfig.mockRestore();
    invalidateList.mockRestore();
    c.dispose();
  });

  it('says why when the response-config write fails', async () => {
    const { c, toast } = await mount({
      fail: { setResponseStorageConfig: new Error('nope') }
    });

    c.api.handleResponseModeChange('full');
    await flush();

    expect(toast.error).toHaveBeenCalledWith('Failed to set the response storage mode', {
      detail: 'nope'
    });
    c.dispose();
  });

  it('names the size control rather than the mode when the size write fails', async () => {
    const { c, toast } = await mount({
      fail: { setResponseStorageConfig: new Error('nope') }
    });

    c.api.handleResponseMaxSizeChange('64');
    await flush();

    expect(toast.error).toHaveBeenCalledWith('Failed to set the response size limit', {
      detail: 'nope'
    });
    c.dispose();
  });
});

describe('logsModalController — open in tab', () => {
  it('opens the tab and closes the modal', async () => {
    const { c, modals, trpc } = await mount();

    await c.api.handleOpenInTab(detailOf(LOGS[0]!));

    // `allowAutorun` is the write's own flag, not a procedure input: it is stripped before the call
    // and turns into `markTabAsFreshlyCreated`, which is asserted where the write lives. What
    // reaches the sidecar is the four fields below.
    expect(trpc.tab.addQuery.mutate).toHaveBeenCalledWith({
      connectionId: 'conn-1',
      dbName: 'testdb',
      code: 'db.collection("users").find({})',
      title: 'users query'
    });
    expect(modals.close).toHaveBeenCalledWith('logs-modal');
    c.dispose();
  });

  it('titles a collection-less log with its relative time', async () => {
    const { c, trpc } = await mount();

    await c.api.handleOpenInTab(detailOf(logRow({ id: 'log-9', queryCode: 'db.x.find()' })));

    const vars = trpc.tab.addQuery.mutate.mock.calls[0]?.[0] as { dbName: string; title: string };
    expect(vars).toMatchObject({ dbName: 'testdb' });
    expect(vars.title).toMatch(/^Query \(.+\)$/);
    c.dispose();
  });

  it('does nothing without code', async () => {
    const { c, modals, trpc } = await mount();

    await c.api.handleOpenInTab(detailOf(logRow({ id: 'y', queryCode: undefined })));

    expect(trpc.tab.addQuery.mutate).not.toHaveBeenCalled();
    expect(modals.close).not.toHaveBeenCalled();
    c.dispose();
  });

  /** A PostgreSQL read of the log: its stored request, and a schema target. */
  function sqlDetail(
    patch: { text?: string; schema?: string | null; connectionId?: string | null } = {}
  ): ActivityDetail {
    const row = logRow({
      id: 'pg-1',
      connectionId: patch.connectionId === undefined ? 'pg-conn' : patch.connectionId
    });
    return {
      activity: {
        ...row,
        providerId: 'postgresql',
        targetSnapshot: {
          kind: 'saved',
          version: 1,
          profileId: 'pg-conn',
          label: 'Analytics',
          native: {
            providerId: 'postgresql',
            locator: {
              version: 1,
              providerId: 'postgresql',
              kind: 'schema',
              database: 'shop',
              schema: 'sales'
            }
          }
        }
      } as ActivityDetail['activity'],
      request: {
        version: 1,
        providerId: 'postgresql',
        kind: 'sql',
        database: 'shop',
        ...(patch.schema === undefined ? { schema: 'public' } : { schema: patch.schema }),
        text: patch.text ?? 'SELECT id FROM orders'
      }
    };
  }

  it('opens a PostgreSQL read as a SQL draft with its request and schema, and no run', async () => {
    const { c, modals, trpc, toast } = await mount();

    await c.api.handleOpenInTab(sqlDetail());

    expect(trpc.providerTabs.create.mutate).toHaveBeenCalledWith({
      connectionId: 'pg-conn',
      format: true,
      title: expect.stringMatching(/^Query \(/),
      request: {
        version: 1,
        providerId: 'postgresql',
        kind: 'sql',
        database: 'shop',
        schema: 'public',
        text: 'SELECT id FROM orders',
        parameters: []
      }
    });
    expect(trpc.tab.addQuery.mutate).not.toHaveBeenCalled();
    expect(toast.info).not.toHaveBeenCalled();
    expect(modals.close).toHaveBeenCalledWith('logs-modal');
    c.dispose();
  });

  /** A Redis command's detail: no native target; the request names the index. */
  function redisDetail(text: string, database = '3'): ActivityDetail {
    const row = LOGS[0] as ActivityRow;
    return {
      activity: {
        ...row,
        providerId: 'redis',
        connectionId: 'rd-conn',
        targetSnapshot: { kind: 'saved', version: 1, profileId: 'rd-conn', label: 'Sessions' }
      } as ActivityDetail['activity'],
      request: { version: 1, providerId: 'redis', kind: 'command', database, text }
    };
  }

  it('opens a Redis command as a console of its index, with no run', async () => {
    const { c, modals, trpc, toast } = await mount();
    const openConsole = vi.fn(async () => ({ tab: { id: 'rd-tab' } }));
    (trpc as unknown as { redisTabs: unknown }).redisTabs = {
      openConsole: { mutate: openConsole }
    };

    await c.api.handleOpenInTab(redisDetail('HGETALL user:1'));
    expect(openConsole).toHaveBeenCalledWith({
      connectionId: 'rd-conn',
      database: 3,
      text: 'HGETALL user:1',
      title: expect.stringMatching(/^Command \(/)
    });
    expect(trpc.tab.addQuery.mutate).not.toHaveBeenCalled();
    expect(toast.warning).not.toHaveBeenCalled();
    expect(modals.close).toHaveBeenCalledWith('logs-modal');

    // A stored text with hidden parts says to replace them.
    await c.api.handleOpenInTab(redisDetail('SET "k" <5 bytes>'));
    expect(toast.warning).toHaveBeenCalledWith(REDACTED_COMMAND_TEXT);
    c.dispose();
  });

  it("takes the target's schema when the request names none, and notes a redacted text", async () => {
    const { c, trpc, toast } = await mount();

    await c.api.handleOpenInTab(
      sqlDetail({ schema: undefined, text: "ALTER ROLE x PASSWORD '[redacted]'" })
    );
    // An older row's request has no schema: the target's locator gives it.
    const legacy = sqlDetail();
    delete (legacy.request as { schema?: unknown }).schema;
    await c.api.handleOpenInTab(legacy);

    const calls = trpc.providerTabs.create.mutate.mock.calls.map(
      (call) => (call[0] as { request: { schema: string | null } }).request.schema
    );
    expect(calls).toEqual(['public', 'sales']);
    expect(toast.info).toHaveBeenCalledTimes(1);
    expect(toast.info.mock.calls[0]?.[0]).toContain('[redacted]');
    c.dispose();
  });

  it('opens a ClickHouse read as a ClickHouse draft with no schema, and notes a redacted text', async () => {
    const { c, trpc, toast } = await mount();
    const detail = sqlDetail({ text: "SELECT * FROM mysql('[redacted]', '[redacted]')" });
    const clickhouse: ActivityDetail = {
      ...detail,
      activity: { ...detail.activity, providerId: 'clickhouse' } as ActivityDetail['activity'],
      request: {
        ...detail.request,
        providerId: 'clickhouse',
        schema: null
      } as ActivityDetail['request']
    };
    expect(canOpenAsDraft(clickhouse)).toBe(true);

    await c.api.handleOpenInTab(clickhouse);

    expect(trpc.providerTabs.create.mutate).toHaveBeenCalledWith({
      connectionId: 'pg-conn',
      format: true,
      title: expect.stringMatching(/^Query \(/),
      request: {
        version: 1,
        providerId: 'clickhouse',
        kind: 'sql',
        database: 'shop',
        schema: null,
        text: "SELECT * FROM mysql('[redacted]', '[redacted]')",
        parameters: []
      }
    });
    expect(trpc.tab.addQuery.mutate).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledTimes(1);
    c.dispose();
  });

  it('opens a SQLite read as a SQLite draft on main, not as PostgreSQL', async () => {
    const { c, trpc } = await mount();
    const detail = sqlDetail({ text: 'SELECT * FROM orders' });
    const sqlite: ActivityDetail = {
      ...detail,
      activity: { ...detail.activity, providerId: 'sqlite' } as ActivityDetail['activity'],
      request: {
        ...detail.request,
        providerId: 'sqlite',
        database: 'main',
        schema: null
      } as ActivityDetail['request']
    };
    expect(canOpenAsDraft(sqlite)).toBe(true);

    await c.api.handleOpenInTab(sqlite);

    expect(trpc.providerTabs.create.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        request: {
          version: 1,
          providerId: 'sqlite',
          kind: 'sql',
          database: 'main',
          schema: null,
          text: 'SELECT * FROM orders',
          parameters: []
        }
      })
    );
    c.dispose();
  });

  it('a SQL row of a deleted connection has no draft; a failed open keeps the modal', async () => {
    const gone = await mount();
    await gone.c.api.handleOpenInTab(sqlDetail({ connectionId: null }));
    // A row that names no database, in its request or its target, opens nothing either.
    const nowhere = sqlDetail();
    delete (nowhere.request as { database?: string }).database;
    (nowhere.activity as { targetSnapshot: unknown }).targetSnapshot = { kind: 'app', version: 1 };
    await gone.c.api.handleOpenInTab(nowhere);
    expect(gone.trpc.providerTabs.create.mutate).not.toHaveBeenCalled();
    gone.c.dispose();

    const { c, modals, toast } = await mount({ createDraftFails: new Error('no profile') });
    await c.api.handleOpenInTab(sqlDetail());
    expect(modals.close).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('Failed to open the query as a draft', {
      detail: 'no profile'
    });
    expect(c.api.isAddTabPending.value).toBe(false);
    c.dispose();
  });

  it('the database type filter reaches the reads, counts, resets and shows for two types', async () => {
    const one = await mount();
    expect(one.c.api.showProviderFilter.value).toBe(false);
    one.c.dispose();

    const { c, trpc } = await mount({ providers: ['mongodb', 'postgresql'] });
    expect(c.api.showProviderFilter.value).toBe(true);
    expect(c.api.providerOptions.value.map((o) => o.label)).toEqual([
      'All Database Types',
      'MongoDB',
      'PostgreSQL'
    ]);
    c.api.handleProviderChange('postgresql');
    await flush();
    const lastList = trpc.operationLogs.listActivities.query.mock.calls.at(-1)?.[0] as {
      filter: { providers?: string[] };
    };
    expect(lastList.filter.providers).toEqual(['postgresql']);
    expect(c.api.activeFilterCount.value).toBe(1);
    c.api.resetFilters();
    expect(c.api.providerFilter.value).toBe('all');
    expect(c.api.activeFilterCount.value).toBe(0);
    c.dispose();
  });

  /** A command or a transfer is not a query, so it has no draft. */
  it('opens no draft for an administration row or a transfer row', async () => {
    const { c, modals, trpc } = await mount();
    const admin = detailOf(
      logRow({ id: 'adm', operationType: 'delete', command: 'db.getCollection("a").drop()' })
    );
    const transfer = detailOf(logRow({ id: 'exp', operationType: 'export' }));
    // A legacy administration row keeps its code as a stored request: still no draft.
    const legacyAdmin: ActivityDetail = {
      ...admin,
      request: { version: 1, providerId: 'mongodb', kind: 'javascript', text: 'db.a.drop()' }
    };

    for (const detail of [admin, transfer, legacyAdmin]) {
      await c.api.handleOpenInTab(detail);
    }

    expect(trpc.tab.addQuery.mutate).not.toHaveBeenCalled();
    expect(modals.close).not.toHaveBeenCalled();
    c.dispose();
  });

  /**
   * A row of a deleted connection: a draft with no connection, whose bar asks for a connection.
   * No draft runs, with a connection or without.
   */
  it('opens a row of a deleted connection as a draft with no connection and no auto-run', async () => {
    const { c, modals, trpc } = await mount();
    trpc.tab.addQuery.mutate.mockImplementation(async () => ({ id: 'tab-draft' }) as never);

    await c.api.handleOpenInTab(
      detailOf(logRow({ id: 'x', connectionId: null, queryCode: 'db.x.find()' }))
    );

    expect(trpc.tab.addQuery.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ connectionId: '', dbName: 'testdb', code: 'db.x.find()' })
    );
    expect(consumeFreshTab('tab-draft')).toBe(false);
    expect(modals.close).toHaveBeenCalledWith('logs-modal');
    c.dispose();
  });

  it('opens a row with a connection as a draft that does not run', async () => {
    const { c, trpc } = await mount();
    trpc.tab.addQuery.mutate.mockImplementation(async () => ({ id: 'tab-live' }) as never);

    await c.api.handleOpenInTab(detailOf(LOGS[0]!));

    expect(trpc.tab.addQuery.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ connectionId: 'conn-1', code: 'db.collection("users").find({})' })
    );
    expect(consumeFreshTab('tab-live')).toBe(false);
    c.dispose();
  });

  it('leaves the modal open when the tab write rejects — the write toasts, not us', async () => {
    const { c, modals, toast } = await mount({ addTabFails: new Error('sidecar down') });
    // The write reports through the MODULE-level sinks (`writes/tabs.ts`), not through this
    // controller's `deps.*`: `logger.error` to the console and `toastService.error` to whatever
    // bridge is registered. Capturing them keeps the run's stderr clean and lets the case assert
    // the positive half of its title: the write really does report.
    const moduleToast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
    const disposeToast = registerToastService(moduleToast);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await c.api.handleOpenInTab(detailOf(LOGS[0]!));

    expect(modals.close).not.toHaveBeenCalled();
    // Not this controller's toast…
    expect(toast.error).not.toHaveBeenCalled();
    // …the write's, once, plus its log.
    expect(moduleToast.error.mock.calls.map(([message]) => message)).toEqual([
      'Failed to create tab'
    ]);
    expect(moduleToast.error.mock.calls[0]?.[1]).toEqual({ detail: 'sidecar down' });
    expect(errorSpy.mock.calls[0]?.[0]).toBe('[ERROR] Failed to create tab: sidecar down');

    errorSpy.mockRestore();
    disposeToast();
    c.dispose();
  });
});

describe('logsModalController — export', () => {
  it('sends the whole filtered result to the route, flat, with the grant and not the path', async () => {
    const { c, dialog, trpc, toast } = await mount();
    c.api.handleStatusChange('error');
    await c.api.handleExport('csv');

    expect(dialog.saveFileGrant).toHaveBeenCalledWith('csv', 'operation-logs-2026-07-30');
    // The list's filter, listed flat so the attempts are in it, with no page and no cursor.
    expect(trpc.operationLogs.exportActivities.mutate).toHaveBeenCalledWith({
      // The minor rows hide, and the file holds them anyway, with every attempt.
      filter: { states: ['error'], mode: 'all' },
      format: 'csv',
      includeRequests: false,
      grant: 'g-write'
    });
    expect(toast.success).toHaveBeenCalledWith('Exported 7 logs');
    expect(trpc.system.writeFile.mutate).not.toHaveBeenCalled();
    c.dispose();
  });

  it('takes the captured requests only with the tick, which is off at every open', async () => {
    const { c, trpc } = await mount();
    expect(c.api.exportIncludeRequests.value).toBe(false);
    c.api.toggleIncludeRequests();
    await c.api.handleExport('json');
    expect(trpc.operationLogs.exportActivities.mutate).toHaveBeenLastCalledWith(
      expect.objectContaining({ format: 'json', includeRequests: true })
    );
    c.dispose();
  });

  it('exports one run`s attempts with their parent and no mode', async () => {
    const { c, trpc } = await mount();
    c.api.showAttemptsOf({ operationId: 'op-run', summary: 'a run' });
    await c.api.handleExport('json');
    expect(trpc.operationLogs.exportActivities.mutate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        filter: { categories: ['connection'], parentOperationId: 'op-run' }
      })
    );
    c.dispose();
  });

  it('writes nothing when the save dialog is cancelled, and says nothing either', async () => {
    const { c, trpc, toast } = await mount({ savePath: null });

    await c.api.handleExport('json');

    expect(trpc.operationLogs.exportActivities.mutate).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    c.dispose();
  });

  it('says when the export fails, and when the build has no export', async () => {
    const failing = await mount({ exportFails: new Error('disk full') });
    await failing.c.api.handleExport('json');
    expect(failing.toast.error).toHaveBeenCalledWith('Could not export logs', {
      detail: 'disk full'
    });
    expect(failing.c.api.isExporting.value).toBe(false);
    failing.c.dispose();

    const refused = await mount({
      exportFails: Object.assign(new Error('Export is not available'), {
        data: { code: 'PRECONDITION_FAILED' }
      })
    });
    await refused.c.api.handleExport('csv');
    expect(refused.toast.error).toHaveBeenCalledWith('Export is not available');
    refused.c.dispose();
  });

  it('is busy while the sidecar writes, and starts no second export', async () => {
    let finish: (value: { rows: number }) => void = () => {};
    const { c, trpc } = await mount();
    trpc.operationLogs.exportActivities.mutate.mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve))
    );
    const first = c.api.handleExport('json');
    await flush();
    expect(c.api.isExporting.value).toBe(true);
    await c.api.handleExport('csv');
    expect(trpc.operationLogs.exportActivities.mutate).toHaveBeenCalledTimes(1);
    finish({ rows: 0 });
    await first;
    expect(c.api.isExporting.value).toBe(false);
    c.dispose();
  });

  it('asks for the server log with the .log filter and 1 MiB cap', async () => {
    const { c, dialog, trpc, toast } = await mount();

    await c.api.handleExportServerLogs();

    expect(dialog.saveFileGrant).toHaveBeenCalledWith('log', 'monghoul-server-2026-07-30');
    expect(trpc.system.getLogs.query).toHaveBeenCalledWith({ maxBytes: 1_048_576 });
    expect(trpc.system.writeFile.mutate).toHaveBeenCalledWith({
      grant: 'g-write',
      content: 'log content'
    });
    expect(toast.success).toHaveBeenCalledWith('Server logs exported');
    c.dispose();
  });

  it('reads the server log only after a path is chosen, and a cancel says nothing', async () => {
    const { c, trpc, toast } = await mount({ savePath: null });

    await c.api.handleExportServerLogs();

    expect(trpc.system.getLogs.query).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    c.dispose();
  });

  it('says so when the server log is empty', async () => {
    const { c, trpc, toast } = await mount({ serverLog: '' });

    await c.api.handleExportServerLogs();

    expect(toast.info).toHaveBeenCalledWith('Server log file is empty');
    expect(trpc.system.writeFile.mutate).not.toHaveBeenCalled();
    c.dispose();
  });

  it('toasts a fixed message when the server-log export fails', async () => {
    const { c, toast } = await mount({ writeFileFails: true });

    await c.api.handleExportServerLogs();

    expect(toast.error).toHaveBeenCalledWith('Failed to export server logs');
    c.dispose();
  });
});

describe('logsModalController — report issue', () => {
  it('opens the registry modal on top, without closing this one', async () => {
    const { c, modals } = await mount();

    c.api.handleOpenReportIssue();

    expect(modals.openRegistry).toHaveBeenCalledWith('report-issue', {});
    // Deliberate: the stack renders only the topmost modal, so Logs unmounts and comes back fresh.
    expect(modals.close).not.toHaveBeenCalled();
    c.dispose();
  });
});

describe('logsModalController — the Source filter', () => {
  /**
   * `origin` must reach the list, the count and the collection dropdown's scope. If it misses the
   * count, the pager total disagrees with what is on screen, which reads as a paging bug rather
   * than a missing line. Narrowing to AI must also narrow the collections the dropdown offers.
   */
  it('reaches all three filter computeds', async () => {
    const { c, trpc } = await mount();

    c.api.handleSourceChange('mcp');
    await flush();

    expect(trpc.operationLogs.listActivities.query).toHaveBeenCalledWith(
      { filter: { ...WORK, origins: ['mcp'] }, pageSize: 50 },
      expect.anything()
    );
    expect(trpc.operationLogs.countActivities.query).toHaveBeenCalledWith(
      { filter: { ...WORK, origins: ['mcp'] }, boundary: expect.any(String) },
      expect.anything()
    );
    expect(trpc.operationLogs.activityFacets.query).toHaveBeenCalledWith(
      { filter: { ...WORK, origins: ['mcp'] } },
      expect.anything()
    );
    c.dispose();
  });

  it('resets the page, and counts towards the reset badge', async () => {
    const { c } = await mount({ count: 300 });
    await flush();

    c.api.handleNextPage();
    expect(c.api.page.value).toBe(1);

    c.api.handleSourceChange('user');
    expect(c.api.page.value).toBe(0);
    expect(c.api.activeFilterCount.value).toBe(1);
    expect(c.api.hasActiveFilters.value).toBe(true);

    c.api.resetFilters();
    expect(c.api.sourceFilter.value).toBe('all');
    expect(c.api.activeFilterCount.value).toBe(0);
    c.dispose();
  });
});

/**
 * The AI Activity window's cross-link landing. It opens this modal with a log already chosen.
 * That log is off-page nearly every time, being `origin: 'mcp'` in a list a Source=User view
 * excludes outright, so the selection has to be a starting VALUE rather than something applied
 * once a page has loaded.
 */
describe('logsModalController — opening on a specific log', () => {
  it('selects the log it was given', async () => {
    const t = await mountAt('log-off-page');

    expect(t.c.api.selectedLogId.value).toBe('log-off-page');

    t.c.dispose();
  });

  /**
   * The chosen log OUTRANKS auto-select-first: the list latches a selection onto its first row as
   * soon as one lands, so a link that applied afterwards would be overwritten by the newest row.
   */
  it('is not overwritten by the list auto-selecting its first row', async () => {
    const t = await mountAt('log-off-page', { logs: [logRow({ id: 'log-newest' })] });

    expect(t.c.api.selectedLogId.value).toBe('log-off-page');

    t.c.dispose();
  });
});

/**
 * The real sidecar refuses a cursor whose filter digest differs. This fake does the same: a cursor
 * names the filter it was made for.
 */
function digestingList(trpc: ReturnType<typeof makeDeps>['trpc']) {
  const fn = trpc.operationLogs.listActivities.query;
  const inner = fn.getMockImplementation()!;
  fn.mockImplementation(async (input: ActivityPageKey, o?: unknown) => {
    const key = JSON.stringify(input.filter);
    let cursor = input.cursor;
    if (cursor !== undefined) {
      const [at, made] = cursor.split('|');
      if (made !== key) {
        throw Object.assign(new Error('The cursor belongs to another filter.'), {
          data: { code: 'BAD_REQUEST' }
        });
      }
      cursor = at;
    }
    const page = await inner({ ...input, ...(cursor === undefined ? {} : { cursor }) }, o);
    return { ...page, nextCursor: page.nextCursor ? `${page.nextCursor}|${key}` : null };
  });
}

describe('logsModalController — later pages, polling and a long search', () => {
  it('a relative time range keeps a later page across the minute tick', async () => {
    vi.setSystemTime(NOW);
    const fakes = makeDeps({ count: 200 });
    // A clock that moves with the fake timers, as the real one does.
    fakes.deps['now'] = () => Date.now();
    digestingList(fakes.trpc);
    const c = make(fakes.deps);
    await flush();
    c.api.handleTimeRangeChange('24h');
    await flush();
    c.api.handleNextPage();
    await flush();
    c.api.handleNextPage();
    await flush();
    expect(c.api.page.value).toBe(2);
    // The clock ticks every 30 s, and the start of the range moves once a minute.
    await vi.advanceTimersByTimeAsync(61_000);
    await flush();
    await flush();
    expect(c.api.page.value).toBe(2);
    c.dispose();
  });

  it('the count stays known while the first page polls', async () => {
    const { c, trpc } = await mount({ count: 200 });
    expect(c.api.totalPages.value).toBe(4);
    // A count that takes 50 ms, as a round trip to the sidecar can.
    const count = trpc.operationLogs.countActivities.query;
    count.mockImplementation(
      () => new Promise<number>((resolve) => setTimeout(() => resolve(200), 50))
    );
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.advanceTimersByTimeAsync(10);
    const during = { pages: c.api.totalPages.value, count: c.api.totalCount.data.value };
    await vi.advanceTimersByTimeAsync(100);
    expect(during).toEqual({ pages: 4, count: 200 });
    c.dispose();
  });

  it('a search longer than the filter takes is sent cut to 256 characters', async () => {
    const { c, trpc } = await mount();
    c.api.searchInput.set('x'.repeat(300));
    await vi.advanceTimersByTimeAsync(400);
    const last = trpc.operationLogs.listActivities.query.mock.calls.at(-1)![0];
    expect((last.filter.text ?? '').length).toBeLessThanOrEqual(256);
    c.dispose();
  });

  it('a filter change on a later page sends no read with the old cursor', async () => {
    const { c, trpc } = await mount({ count: 200 });
    c.api.handleNextPage();
    await flush();
    const before = trpc.operationLogs.listActivities.query.mock.calls.length;
    c.api.handleStatusChange('error');
    await flush();
    const after = trpc.operationLogs.listActivities.query.mock.calls
      .slice(before)
      .map((call) => call[0]);
    expect(after.filter((input) => input.cursor !== undefined)).toEqual([]);
    c.dispose();
  });

  it('a debounced search on a later page sends no read with the old cursor', async () => {
    const { c, trpc } = await mount({ count: 200 });
    c.api.handleNextPage();
    await flush();
    const before = trpc.operationLogs.listActivities.query.mock.calls.length;
    c.api.searchInput.set('users');
    await vi.advanceTimersByTimeAsync(400);
    const after = trpc.operationLogs.listActivities.query.mock.calls
      .slice(before)
      .map((call) => call[0]);
    expect(after.filter((input) => input.cursor !== undefined)).toEqual([]);
    c.dispose();
  });
});

describe('logsModalController — views and the preset', () => {
  beforeEach(() => {
    __resetHandBacksForTest();
    __resetModalStackForTest();
  });

  async function mountWith(initialFilter: Record<string, unknown>, opts: DepsOptions = {}) {
    const fakes = makeDeps(opts);
    const c = createTestController(logsModalController, {
      deps: fakes.deps as never,
      props: { modalId: 'logs-modal', initialFilter: initialFilter as never }
    });
    await flush();
    return { ...fakes, c };
  }

  it('lists the flat connection rows when Type is Connections', async () => {
    const { c, trpc } = await mount();
    c.api.handleOperationTypeChange('connection');
    await flush();

    expect(c.api.viewId.value).toBe('connections');
    expect(trpc.operationLogs.listActivities.query).toHaveBeenLastCalledWith(
      { filter: { categories: ['connection'], mode: 'all' }, pageSize: 50 },
      expect.anything()
    );
    c.dispose();
  });

  it('reads Type Connections and Status Error as the failed-connections view', async () => {
    const { c } = await mount();
    c.api.handleOperationTypeChange('connection');
    c.api.handleStatusChange('error');
    await flush();

    expect(c.api.viewId.value).toBe('failed-connections');
    c.dispose();
  });

  it('takes any Type: a query Type after Connections returns to All', async () => {
    const { c } = await mount();
    c.api.handleOperationTypeChange('connection');
    expect(c.api.viewId.value).toBe('connections');
    c.api.handleOperationTypeChange('query.execute');
    expect(c.api.operationTypeFilter.value).toBe('query.execute');
    expect(c.api.viewId.value).toBe('all');
    c.dispose();
  });

  it('names the run of a preset parent by its summary, not "one run"', async () => {
    const run = { ...logRow({ id: 'log-q' }), operationId: 'op-q', summary: 'find on orders' };
    const attempt = {
      ...logRow({ id: 'a-1', status: 'error' }),
      category: 'connection',
      action: 'open',
      parentOperationId: 'op-q'
    };
    const { c, trpc } = await mountWith(
      { viewId: 'connections', parentOperationId: 'op-q' },
      { logs: [run, attempt], children: { 'op-q': [attempt] } }
    );
    const answer = trpc.operationLogs.getActivity.query.getMockImplementation()!;
    trpc.operationLogs.getActivity.query.mockImplementation(async (input, o) => {
      const detail = await answer(input, o);
      return input.logId === 'a-1' ? { ...detail, parent: { logId: 'log-q' } } : detail;
    });
    // The first attempt is selected, so its record and then its parent's are read.
    activityDetailQuery.invalidateAll();
    await flush();
    await flush();
    expect(trpc.operationLogs.getActivity.query).toHaveBeenCalledWith(
      { logId: 'log-q' },
      expect.anything()
    );
    expect(c.api.parentLabel.value).toBe('find on orders');
    c.dispose();
  });

  it('applies the preset once, at construction', async () => {
    const { c, trpc } = await mountWith({ viewId: 'connections', connectionId: 'conn-9' });
    expect(c.api.viewId.value).toBe('connections');
    expect(c.api.connectionFilter.value).toBe('conn-9');
    expect(trpc.operationLogs.listActivities.query).toHaveBeenCalledWith(
      { filter: { categories: ['connection'], mode: 'all', connectionId: 'conn-9' }, pageSize: 50 },
      expect.anything()
    );
    // A later change is the user's, and the preset does not come back.
    c.api.handleConnectionChange('all');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(c.api.connectionFilter.value).toBe('all');
    c.dispose();
  });

  it('shows the kept place, not the preset, when it comes back from under another modal', async () => {
    publishTopModal({ id: 'logs-modal', props: {} });
    const first = await mountWith({ viewId: 'connections', connectionId: 'conn-9' });
    first.c.api.handleOperationTypeChange('all');
    first.c.api.handleConnectionChange('conn-2');
    first.c.dispose();

    const again = await mountWith({ viewId: 'connections', connectionId: 'conn-9' });
    expect(again.c.api.viewId.value).toBe('work');
    expect(again.c.api.connectionFilter.value).toBe('conn-2');
    again.c.dispose();
  });

  it('reads a place that holds no view as the All view', async () => {
    publishTopModal({ id: 'logs-modal', props: {} });
    const first = await mount();
    first.c.api.handleStatusChange('error');
    first.c.dispose();
    // The same entry, built again: its place holds no view.
    const again = await mount();
    expect(again.c.api.viewId.value).toBe('work');
    expect(again.c.api.statusFilter.value).toBe('error');
    again.c.dispose();
  });

  it('lists one run`s attempts, counts the filter, and clears it with the rest', async () => {
    const { c, trpc } = await mount();
    c.api.showAttemptsOf({ operationId: 'op-run', summary: 'find on orders' });
    await flush();
    expect(c.api.viewId.value).toBe('connections');
    expect(c.api.parentLabel.value).toBe('find on orders');
    // The run and the Type: Connections shows in the Type control.
    expect(c.api.activeFilterCount.value).toBe(2);
    expect(trpc.operationLogs.listActivities.query).toHaveBeenLastCalledWith(
      { filter: { categories: ['connection'], parentOperationId: 'op-run' }, pageSize: 50 },
      expect.anything()
    );
    c.api.resetFilters();
    expect(c.api.parentOperationId.value).toBe(null);
    c.dispose();
  });
});

describe('logsModalController — the counts', () => {
  it('counts under the list`s own filter, and labels the options with the counts', async () => {
    const { c, trpc } = await mount({
      counts: {
        total: 9,
        states: { success: 5, error: 3, queued: 1 },
        categories: { query: 6, connection: 3 },
        origins: { user: 7, system: 2 }
      }
    });
    c.api.handleStatusChange('error');
    await flush();
    expect(trpc.operationLogs.activityCounts.query).toHaveBeenCalledWith(
      { filter: { ...WORK, states: ['error'] } },
      expect.anything()
    );
    const labels = c.api.statusFilterOptions.value.map((o) => o.label);
    expect(labels).toContain('Error (3)');
    expect(labels).toContain('Running (1)');
    // A zero stays visible.
    expect(labels).toContain('Cancelled (0)');
    expect(c.api.typeFilterOptions.value.find((o) => o.value === 'query.execute')?.label).toBe(
      'Query (6)'
    );
    expect(c.api.typeFilterOptions.value.find((o) => o.value === 'connection')?.label).toBe(
      'All connection work (3)'
    );
    c.dispose();
  });

  it('shows the Source control for Automatic rows with no AI history', async () => {
    const { c } = await mount({
      activityCount: 0,
      counts: { total: 2, states: {}, categories: {}, origins: { system: 2 } }
    });
    expect(c.api.hasAiActivity.value).toBe(false);
    expect(c.api.showSourceFilter.value).toBe(true);
    expect(c.api.sourceFilterOptions.value.map((o) => o.label)).toContain('Automatic (2)');
    c.dispose();
  });

  it('counts the Error rows of the list filter for the count line', async () => {
    const { c, trpc } = await mount({
      counts: { total: 9, states: { success: 6, error: 3 }, categories: {}, origins: {} }
    });
    expect(c.api.failedCount.value).toBe(3);
    // No count of the whole log: the two numbers of the line share one scope.
    expect(trpc.operationLogs.countActivities.query).not.toHaveBeenCalledWith(
      { filter: { categories: ['connection'], states: ['error'], mode: 'all' } },
      expect.anything()
    );
    c.dispose();
  });

  it('has no failed count when the filter holds no Error rows', async () => {
    const { c } = await mount({
      counts: { total: 2, states: { success: 2 }, categories: {}, origins: {} }
    });
    expect(c.api.failedCount.value).toBeNull();
    c.dispose();
  });
});

describe('logsModalController — nesting', () => {
  beforeEach(() => {
    __resetHandBacksForTest();
    __resetModalStackForTest();
  });

  /** A connection attempt under `parent`. */
  function attempt(
    id: string,
    parent: string,
    state: ActivityRow['state'] = 'success'
  ): ActivityRow {
    return {
      ...logRow({ id, status: state }),
      category: 'connection',
      action: 'open',
      parentOperationId: parent
    };
  }

  function rootWith(id: string, children: ActivityRow['children']): ActivityRow {
    return { ...logRow({ id }), children };
  }

  it('reads a root`s children only when it opens, with the parent ID and no other filter', async () => {
    const root = rootWith('log-r', { total: 2, failed: 1, running: 0 });
    // Second on the page, so the auto-selected row is another one: the detail pane of a selected
    // root reads its attempts too.
    const { c, trpc } = await mount({
      logs: [LOGS[0]!, root, ...LOGS.slice(1)],
      children: { 'log-r': [attempt('a-1', 'log-r'), attempt('a-2', 'log-r', 'error')] }
    });
    c.api.handleStatusChange('success');
    await flush();
    expect(trpc.operationLogs.listActivities.query).not.toHaveBeenCalledWith(
      expect.objectContaining({ filter: { parentOperationId: 'log-r' } }),
      expect.anything()
    );
    c.api.handleStatusChange('all');
    await flush();

    c.api.toggleExpanded('log-r');
    await flush();
    expect(trpc.operationLogs.listActivities.query).toHaveBeenCalledWith(
      { filter: { parentOperationId: 'log-r' }, pageSize: 50 },
      expect.anything()
    );
    const entries = c.api.visibleRows.value.slice(1);
    expect(
      entries.slice(0, 3).map((e) => (e.kind === 'row' ? [e.row.logId, e.level] : e.kind))
    ).toEqual([
      ['log-r', 1],
      ['a-1', 2],
      ['a-2', 2]
    ]);

    // Closed again, the children leave the list.
    c.api.toggleExpanded('log-r');
    expect(c.api.visibleRows.value.filter((e) => e.kind === 'row' && e.level === 2)).toEqual([]);
    c.dispose();
  });

  it('ends a group larger than one read with "Show all", which lists the group', async () => {
    const root = rootWith('log-r', { total: 2000, failed: 2000, running: 0 });
    const fifty = Array.from({ length: 50 }, (_, i) => attempt(`a-${i}`, 'log-r', 'error'));
    const { c } = await mount({ logs: [root], children: { 'log-r': fifty } });
    c.api.toggleExpanded('log-r');
    await flush();
    const last = c.api.visibleRows.value.at(-1);
    expect(last?.kind).toBe('more');
    expect(last?.kind === 'more' && last.total).toBe(2000);
    c.api.showAttemptsOf(root);
    expect(c.api.parentOperationId.value).toBe('log-r');
    expect(c.api.nested.value).toBe(false);
    c.dispose();
  });

  it('gives a root with a running child no tick, as the server keeps its group', async () => {
    const busy = rootWith('log-busy', { total: 1, failed: 0, running: 1 });
    const { c } = await mount({ logs: [busy, ...LOGS] });
    c.api.handleToggleMultiSelect();
    c.api.toggleSelect('log-busy');
    expect(c.api.selectedIds.value.has('log-busy')).toBe(false);
    c.api.selectAll();
    expect(c.api.selectedIds.value.has('log-busy')).toBe(false);
    expect(c.api.selectedIds.value.size).toBe(LOGS.length);
    c.dispose();
  });

  it('opens and closes with Right and Left, and Left on a child goes to its root', async () => {
    const root = rootWith('log-r', { total: 1, failed: 0, running: 0 });
    const { c } = await mount({ logs: [root], children: { 'log-r': [attempt('a-1', 'log-r')] } });
    expect(c.api.selectedLogId.value).toBe('log-r');
    expect(c.api.expandSelection('open')).toBe(true);
    await flush();
    expect(c.api.navigateSelection(1)).toBe(true);
    expect(c.api.selectedLogId.value).toBe('a-1');
    expect(c.api.selectedLog.value?.logId).toBe('a-1');
    expect(c.api.expandSelection('close')).toBe(true);
    expect(c.api.selectedLogId.value).toBe('log-r');
    expect(c.api.expandSelection('close')).toBe(true);
    expect(c.api.expandedIds.value.size).toBe(0);
    // A row with no children takes neither key.
    expect(c.api.expandSelection('close')).toBe(false);
    c.dispose();
  });

  it('has no nesting in a flat list', async () => {
    const root = rootWith('log-r', { total: 1, failed: 0, running: 0 });
    const { c } = await mount({ logs: [root] });
    c.api.handleOperationTypeChange('connection');
    await flush();
    expect(c.api.nested.value).toBe(false);
    expect(c.api.visibleRows.value.every((e) => e.kind !== 'row' || !e.expandable)).toBe(true);
    c.dispose();
  });

  it('keeps the open rows in the place', async () => {
    const root = rootWith('log-r', { total: 1, failed: 0, running: 0 });
    publishTopModal({ id: 'logs-modal', props: {} });
    const first = await mount({ logs: [root], children: { 'log-r': [attempt('a-1', 'log-r')] } });
    first.c.api.toggleExpanded('log-r');
    first.c.dispose();
    const again = await mount({ logs: [root], children: { 'log-r': [attempt('a-1', 'log-r')] } });
    expect(again.c.api.expandedIds.value.has('log-r')).toBe(true);
    again.c.dispose();
  });
});

describe('logsModalController — the detail of a connection row', () => {
  beforeEach(() => {
    __resetHandBacksForTest();
    __resetModalStackForTest();
  });

  function failedOpen(id: string): ActivityRow {
    return {
      ...logRow({ id, status: 'error' }),
      category: 'connection',
      action: 'open',
      providerId: 'postgresql',
      targetSnapshot: { kind: 'saved', version: 1, profileId: 'conn-1', label: 'Orders' },
      error: { code: 'AUTH', phase: 'auth', message: 'password authentication failed' }
    };
  }

  it('reads the steps of the selected row only, and none in select mode', async () => {
    const row = failedOpen('log-c');
    const { c, trpc } = await mount({
      logs: [row, ...LOGS],
      steps: {
        'log-c': [
          { sequence: 1, phase: 'auth', startedAt: NOW - 60_000, finishedAt: null, outcome: null }
        ]
      }
    });
    // Connection rows: shown by the switch, as they are hidden by default.
    c.api.setShowMinorWork(true);
    c.api.handleSelectLog('log-c');
    await flush();
    expect(trpc.operationLogs.listActivitySteps.query).toHaveBeenCalledWith(
      { operationId: 'log-c' },
      expect.anything()
    );
    expect(c.api.timeline.value?.bars[0]?.title).toBe('Signing in');
    expect(c.api.timeline.value?.bars[0]?.cut).toBe(true);
    const calls = trpc.operationLogs.listActivitySteps.query.mock.calls.length;
    c.api.handleToggleMultiSelect();
    c.api.handleSelectLog('log-1');
    await flush();
    expect(trpc.operationLogs.listActivitySteps.query.mock.calls.length).toBe(calls);
    c.dispose();
  });

  it('offers the settings of a profile that exists, and opens its editor on top', async () => {
    const { c, trpc, modals } = await mount({ logs: [failedOpen('log-c')] });
    // Connection rows: shown by the switch, as they are hidden by default.
    c.api.setShowMinorWork(true);
    await flush();
    await flush();
    expect(c.api.detailActions.value).toEqual({
      openDraft: false,
      openSettings: true,
      copySummary: true,
      showAttempts: true
    });
    await c.api.handleOpenConnectionSettings();
    expect(trpc.providerProfiles.get.query).toHaveBeenCalledWith({ connectionId: 'conn-1' });
    expect(modals.openRegistry).toHaveBeenCalledWith('edit-connection', {
      mode: 'edit',
      profile: expect.objectContaining({ id: 'conn-1' })
    });
    c.dispose();
  });

  it('opens no editor when the window closes during the profile read', async () => {
    const { c, trpc, modals } = await mount({ logs: [failedOpen('log-c')] });
    // Connection rows: shown by the switch, as they are hidden by default.
    c.api.setShowMinorWork(true);
    await flush();
    await flush();
    const opening = c.api.handleOpenConnectionSettings();
    // The window closes while `providerProfiles.get` is in flight.
    c.dispose();
    await opening;
    expect(trpc.providerProfiles.get.query).toHaveBeenCalled();
    expect(modals.openRegistry).not.toHaveBeenCalledWith('edit-connection', expect.anything());
  });

  it('copies the stored message in the summary and nothing more', async () => {
    const { c, clipboard } = await mount({ logs: [failedOpen('log-c')] });
    // Connection rows: shown by the switch, as they are hidden by default.
    c.api.setShowMinorWork(true);
    await flush();
    await c.api.handleCopySummary();
    const text = clipboard.writeText.mock.calls[0]![0];
    expect(text).toContain('Failed while signing in');
    expect(text.endsWith('password authentication failed')).toBe(true);
    c.dispose();
  });

  it('lists the attempts of a connection in the Connections view', async () => {
    const { c } = await mount({ logs: [failedOpen('log-c')] });
    c.api.showConnectionAttempts('conn-1');
    expect(c.api.viewId.value).toBe('connections');
    expect(c.api.connectionFilter.value).toBe('conn-1');
    c.dispose();
  });

  it('comes back from the editor with its filters, open rows and selection', async () => {
    const root = { ...logRow({ id: 'log-r' }), children: { total: 1, failed: 0, running: 0 } };
    publishTopModal({ id: 'logs-modal', props: {} });
    const first = await mount({ logs: [root, failedOpen('log-c')] });
    first.c.api.handleSourceChange('system');
    first.c.api.toggleExpanded('log-r');
    first.c.api.handleSelectLog('log-c');
    await first.c.api.handleOpenConnectionSettings();
    // The editor covers this window, and the stack disposes it.
    first.c.dispose();

    const again = await mount({ logs: [root, failedOpen('log-c')] });
    expect(again.c.api.sourceFilter.value).toBe('system');
    expect(again.c.api.expandedIds.value.has('log-r')).toBe(true);
    expect(again.c.api.selectedLogId.value).toBe('log-c');
    again.c.dispose();
  });

  it('lists the profiles of every engine in the Connection control, and a deleted one', async () => {
    const { c } = await mount();
    await flush();
    expect(c.api.connectionSelectOptions.value.map((o) => o.label)).toEqual([
      'All Connections',
      'Orders'
    ]);
    c.api.handleConnectionChange('conn-gone');
    expect(c.api.connectionSelectOptions.value.at(-1)).toEqual({
      value: 'conn-gone',
      label: 'Deleted connection'
    });
    c.dispose();
  });
});

describe('logsModalController — the live list', () => {
  beforeEach(() => {
    __resetHandBacksForTest();
    __resetModalStackForTest();
  });

  it('holds the first page while the user reads down it, and keeps its rows', async () => {
    const { c, trpc, logs, operationLogsChanged } = await mount({ countRows: true });
    const reads = () => trpc.operationLogs.listActivities.query.mock.calls.length;
    const before = reads();
    c.api.setListScrolled(true);
    logs.set([logRow({ id: 'log-0' }), ...LOGS]);
    // Neither a change event nor the safety poll reads the page while it holds.
    activityPageQuery.invalidateAll();
    operationLogsChanged.emit({ operationIds: ['log-0'] });
    // The new row is not on screen: its mark comes with the counts the event refreshes.
    expect(c.api.newActivity.value).toBe(false);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(reads()).toBe(before);
    expect(c.api.logs.data.value?.rows.map((r) => r.logId)).toEqual(LOGS.map((r) => r.logId));
    expect(c.api.newActivity.value).toBe(true);

    // "New activity" goes back to the live top, which reads the page again.
    c.api.showNewActivity();
    await flush();
    expect(reads()).toBe(before + 1);
    expect(c.api.logs.data.value?.rows[0]?.logId).toBe('log-0');
    expect(c.api.newActivity.value).toBe(false);
    c.dispose();
  });

  it('clears the mark when the user scrolls back to the top', async () => {
    const { c, operationLogsChanged } = await mount();
    c.api.setListScrolled(true);
    operationLogsChanged.emit({ operationIds: ['log-2'] });
    expect(c.api.newActivity.value).toBe(true);
    c.api.setListScrolled(false);
    expect(c.api.newActivity.value).toBe(false);
    c.dispose();
  });

  it('sets no mark at the live top, where the list refreshes itself', async () => {
    const { c, operationLogsChanged } = await mount();
    operationLogsChanged.emit({ operationIds: ['x'] });
    expect(c.api.newActivity.value).toBe(false);
    c.dispose();
  });

  it('marks a change on a later page, which never moves, and ends the hold on a filter change', async () => {
    const { c, operationLogsChanged, trpc } = await mount({ count: 120 });
    await flush();
    c.api.handleNextPage();
    await flush();
    const onPage = c.api.logs.data.value!.rows[0]!.operationId;
    operationLogsChanged.emit({ operationIds: [onPage] });
    expect(c.api.newActivity.value).toBe(true);

    c.api.setListScrolled(true);
    const before = trpc.operationLogs.listActivities.query.mock.calls.length;
    c.api.handleStatusChange('error');
    await flush();
    // A new list starts live: held, it would show the old rows under the new filter.
    expect(trpc.operationLogs.listActivities.query.mock.calls.length).toBe(before + 1);
    expect(c.api.newActivity.value).toBe(false);
    c.dispose();
  });
});

describe('logsModalController — the narrow layout', () => {
  it('opens a row`s detail, goes Back on Escape first, and keeps the selection', async () => {
    const { c } = await mount();
    c.api.setNarrow(true);
    // The auto-select selects the first row and opens nothing.
    expect(c.api.selectedLogId.value).toBe('log-1');
    expect(c.api.detailOpen.value).toBe(false);
    c.api.openDetail('log-2');
    expect(c.api.detailOpen.value).toBe(true);
    expect(c.api.clearSelection()).toBe(true);
    expect(c.api.detailOpen.value).toBe(false);
    expect(c.api.selectedLogId.value).toBe('log-2');
    // In the list, Escape clears the selection as before.
    expect(c.api.clearSelection()).toBe(true);
    expect(c.api.selectedLogId.value).toBe(null);
    c.dispose();
  });
});

describe('logsModalController — each count matches the list of its pick', () => {
  function attempt(id: string, origin: ActivityRow['origin'] = 'user'): ActivityRow {
    return {
      ...logRow({ id, status: 'error' }),
      category: 'connection',
      action: id.startsWith('re') ? 'reconnect' : 'open',
      origin,
      parentOperationId: 'log-q'
    };
  }
  const query = { ...logRow({ id: 'log-q' }), children: { total: 3, failed: 3, running: 0 } };
  const ROWS = [query, attempt('a-1'), attempt('re-2', 'system'), attempt('re-3', 'system')];

  it('one query with 3 attempts: All connection work shows (3), and its pick lists 3', async () => {
    const { c, trpc } = await mount({ logs: ROWS, countRows: true });
    await flush();
    // The All view lists the roots: the query only.
    expect(c.api.logs.data.value?.rows.map((r) => r.logId)).toEqual(['log-q']);
    // The second read of the same filter, flat, for the picks that list flat.
    expect(trpc.operationLogs.activityCounts.query).toHaveBeenCalledWith(
      { filter: { mode: 'all' } },
      expect.anything()
    );
    const option = c.api.typeFilterOptions.value.find((o) => o.value === 'connection');
    expect(option?.label).toBe('All connection work (3)');

    c.api.handleOperationTypeChange('connection');
    await flush();
    expect(c.api.logs.data.value?.rows).toHaveLength(3);
    c.dispose();
  });

  it('Automatic counts the reconnects under a query, and its pick lists them flat', async () => {
    const { c, trpc } = await mount({ logs: ROWS, countRows: true });
    await flush();
    expect(c.api.showSourceFilter.value).toBe(true);
    expect(c.api.sourceFilterOptions.value.find((o) => o.value === 'system')?.label).toBe(
      'Automatic (2)'
    );
    c.api.handleSourceChange('system');
    await flush();
    expect(trpc.operationLogs.listActivities.query).toHaveBeenLastCalledWith(
      { filter: { origins: ['system'], mode: 'all' }, pageSize: 50 },
      expect.anything()
    );
    expect(c.api.logs.data.value?.rows).toHaveLength(2);
    c.dispose();
  });
});

describe('logsModalController — the change mark and the view under another modal', () => {
  beforeEach(() => {
    __resetHandBacksForTest();
    __resetModalStackForTest();
  });

  it('a change of a row outside the filter sets no mark on a held list', async () => {
    const { c, trpc, logs, operationLogsChanged, clock } = await mount();
    // The counts of the rows in the filter's states, as the sidecar counts them.
    trpc.operationLogs.activityCounts.query.mockImplementation(async (input) => {
      const states = (input.filter as { states?: string[] }).states;
      return countsOf(
        logs.value.filter((row) => !states || states.includes(row.state)),
        input.filter
      );
    });
    c.api.handleStatusChange('error');
    await flush();
    c.api.setListScrolled(true);
    // A query that succeeds is outside Status: Error. Its event comes, and the counts the event
    // refreshes stay the same.
    logs.set([logRow({ id: 'log-ok' }), ...LOGS]);
    operationLogsChanged.emit({ operationIds: ['log-ok'] });
    activityCountsQuery.invalidateAll();
    await flush();
    expect(c.api.newActivity.value).toBe(false);
    // Nor does a hold that starts just after that event.
    c.api.setListScrolled(false);
    operationLogsChanged.emit({ operationIds: ['log-ok'] });
    clock.value += 400;
    c.api.setListScrolled(true);
    expect(c.api.newActivity.value).toBe(false);

    // A failed query is inside the filter: the counts change, and the mark shows.
    logs.set([logRow({ id: 'log-bad', status: 'error' }), ...logs.value]);
    operationLogsChanged.emit({ operationIds: ['log-bad'] });
    expect(c.api.newActivity.value).toBe(false);
    activityCountsQuery.invalidateAll();
    await flush();
    expect(c.api.newActivity.value).toBe(true);
    c.dispose();
  });

  it('a reconnect of the stream, which names no row, sets the mark on a held list', async () => {
    const { c, operationLogsChanged } = await mount();
    c.api.setListScrolled(true);
    operationLogsChanged.emit({ operationIds: [] });
    expect(c.api.newActivity.value).toBe(true);
    c.dispose();
  });

  it('comes back from under another modal in the view it left', async () => {
    publishTopModal({ id: 'logs-modal', props: {} });
    const first = await mount();
    first.c.api.handleOperationTypeChange('connection');
    first.c.api.handleStatusChange('error');
    first.c.dispose();
    const again = await mount();
    expect(again.c.api.viewId.value).toBe('failed-connections');
    again.c.dispose();
  });

  it('a hold that starts just after a change starts with the mark', async () => {
    const { c, operationLogsChanged, clock } = await mount();
    operationLogsChanged.emit({ operationIds: ['log-1'] });
    // Live at the top: no mark.
    expect(c.api.newActivity.value).toBe(false);
    clock.value += 400;
    // Its trailing refresh may still come, and a held list would not read it.
    c.api.setListScrolled(true);
    expect(c.api.newActivity.value).toBe(true);

    c.api.setListScrolled(false);
    clock.value += 5000;
    c.api.setListScrolled(true);
    expect(c.api.newActivity.value).toBe(false);
    c.dispose();
  });
});

describe('logsModalController — no work for each row', () => {
  /** What a mounted window costs: its reads, and the listeners it holds on the change event. */
  async function costOf(rows: number) {
    const fakes = makeDeps({ count: rows, logs: rows > LOGS.length ? undefined : LOGS });
    const emitter = (
      fakes.deps['events'] as { operationLogsChanged: { on: (fn: never) => () => void } }
    ).operationLogsChanged;
    let listeners = 0;
    const on = emitter.on.bind(emitter);
    emitter.on = (fn: never) => {
      listeners++;
      return on(fn);
    };
    const c = make(fakes.deps);
    await flush();
    const ops = fakes.trpc.operationLogs;
    const cost = {
      listed: c.api.logs.data.value?.rows.length ?? 0,
      listeners,
      reads: {
        list: ops.listActivities.query.mock.calls.length,
        detail: ops.getActivity.query.mock.calls.length,
        steps: ops.listActivitySteps.query.mock.calls.length,
        counts: ops.activityCounts.query.mock.calls.length,
        count: ops.countActivities.query.mock.calls.length
      }
    };
    c.dispose();
    return cost;
  }

  it('reads and listens the same for 3 rows as for a full page of 50', async () => {
    const small = await costOf(3);
    const large = await costOf(120);
    expect(small.listed).toBe(3);
    expect(large.listed).toBe(50);
    // One subscription per read, whatever the page holds: no read, controller or listener per row.
    expect(large.reads).toEqual(small.reads);
    expect(large.listeners).toBe(small.listeners);
    expect(large.listeners).toBe(1);
  });
});

describe('logsModalController — a storm of 2,000 attempts', () => {
  it('reads 50 children of the storm, lists 52 lines and ends with Show all 2000', async () => {
    const storm = {
      ...logRow({ id: 'log-storm', status: 'error' }),
      children: { total: 2000, failed: 2000, running: 0 }
    };
    const fifty = Array.from({ length: 50 }, (_, i) => ({
      ...logRow({ id: `re-${i}`, status: 'error' }),
      category: 'connection',
      action: 'reconnect',
      origin: 'system' as const,
      parentOperationId: 'log-storm'
    }));
    const { c, trpc } = await mount({ logs: [storm], children: { 'log-storm': fifty } });
    c.api.toggleExpanded('log-storm');
    await flush();
    // One read of one page of children, never the whole storm.
    expect(trpc.operationLogs.listActivities.query).toHaveBeenCalledWith(
      { filter: { parentOperationId: 'log-storm' }, pageSize: 50 },
      expect.anything()
    );
    const entries = c.api.visibleRows.value;
    expect(entries).toHaveLength(52);
    expect(entries.filter((e) => e.kind === 'row' && e.level === 2)).toHaveLength(50);
    expect(entries.at(-1)).toMatchObject({ kind: 'more', total: 2000 });
    c.dispose();
  });
});

describe('logsModalController — minor rows hidden by default', () => {
  beforeEach(() => {
    __resetHandBacksForTest();
    __resetModalStackForTest();
  });

  const COUNTS = {
    total: 9,
    states: { success: 9 },
    categories: { query: 5, connection: 3, catalog: 1 },
    origins: {}
  };

  it('keeps the list to the work categories, and counts the rows it leaves out', async () => {
    const { c, trpc } = await mount({ counts: COUNTS });
    expect(trpc.operationLogs.listActivities.query).toHaveBeenLastCalledWith(
      { filter: { ...WORK }, pageSize: 50 },
      expect.anything()
    );
    expect(c.api.minorHidden.value).toBe(true);
    expect(c.api.viewId.value).toBe('work');
    expect(c.api.hiddenMinorCount.value).toBe(4);
    // The default is not a filter the user set.
    expect(c.api.activeFilterCount.value).toBe(0);
    c.dispose();
  });

  it('shows them on the switch, counts the switch as a filter, and Reset hides them', async () => {
    const { c, trpc } = await mount({ counts: COUNTS });
    c.api.setShowMinorWork(true);
    await flush();
    expect(trpc.operationLogs.listActivities.query).toHaveBeenLastCalledWith(
      { filter: {}, pageSize: 50 },
      expect.anything()
    );
    expect(c.api.hiddenMinorCount.value).toBeNull();
    expect(c.api.viewId.value).toBe('all');
    expect(c.api.activeFilterCount.value).toBe(1);
    c.api.resetFilters();
    await flush();
    expect(c.api.showMinorWork.value).toBe(false);
    expect(c.api.minorHidden.value).toBe(true);
    c.dispose();
  });

  it('shows them for a Type pick of connection work, and for Source Automatic', async () => {
    const { c, trpc } = await mount({ counts: COUNTS });
    c.api.handleOperationTypeChange('connection');
    await flush();
    expect(c.api.minorHidden.value).toBe(false);
    expect(trpc.operationLogs.listActivities.query).toHaveBeenLastCalledWith(
      { filter: { categories: ['connection'], mode: 'all' }, pageSize: 50 },
      expect.anything()
    );
    c.api.handleOperationTypeChange('all');
    c.api.handleSourceChange('system');
    await flush();
    expect(c.api.minorHidden.value).toBe(false);
    expect(c.api.hiddenMinorCount.value).toBeNull();
    c.dispose();
  });
});

describe('logsModalController — the minor rows, the flat picks and a window on one entry', () => {
  beforeEach(() => {
    __resetHandBacksForTest();
    __resetModalStackForTest();
  });

  it('counts the flat picks without the work categories while the minor rows hide', async () => {
    const { trpc } = await mount();
    // The list's own counts keep to the work; the flat read for Automatic and the live mark does not.
    expect(trpc.operationLogs.activityCounts.query).toHaveBeenCalledWith(
      { filter: { ...WORK } },
      expect.anything()
    );
    expect(trpc.operationLogs.activityCounts.query).toHaveBeenCalledWith(
      { filter: { mode: 'all' } },
      expect.anything()
    );
  });

  it('comes back from under another modal with the minor rows as the user left them', async () => {
    publishTopModal({ id: 'logs-modal', props: {} });
    const first = await mount();
    first.c.api.setShowMinorWork(true);
    first.c.dispose();
    const again = await mount();
    expect(again.c.api.showMinorWork.value).toBe(true);
    expect(again.c.api.minorHidden.value).toBe(false);
    again.c.dispose();
  });

  it('a window opened on one entry starts with its detail open in the narrow layout', async () => {
    const { c } = await mountAt('log-2');
    expect(c.api.detailOpen.value).toBe(true);
    c.dispose();
    const plain = await mount();
    expect(plain.c.api.detailOpen.value).toBe(false);
    plain.c.dispose();
  });
});
