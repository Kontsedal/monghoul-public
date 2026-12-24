import { createTestController } from '@kontsedal/olas-core/testing';
import { applyOperationEvent, resetOperationsFeed } from '@renderer/data/operationsFeed';
import { providerProfilesListQuery } from '@renderer/data/queries/connections/providerProfiles';
import { tabGetQuery } from '@renderer/data/queries/tab';
import {
  publishReviewedTabs,
  UNDER_REVIEW_RUN_HINT
} from '@renderer/features/aiActivity/reviewedTabs';
import { PARAMETER_SCAN_DEBOUNCE_MS } from '@renderer/features/sqlQuery/parameters/providerQuery.parameters';
import { LOAD_DELAY_MS } from '@renderer/features/sqlQuery/providerQuery.completionColumns';
import {
  ANALYSIS_DEBOUNCE_MS,
  type ProviderQueryApi,
  providerQueryController
} from '@renderer/features/sqlQuery/providerQuery.controller';
import { createAppEvents } from '@renderer/platform/events';
import type {
  SqlCompletionSource,
  SqlMarker,
  SqlOffsets,
  SqlStatementMark
} from '@renderer/platform/services/platform';
import { REQUEST_SAVE_DEBOUNCE_MS } from '@renderer/workspace/providers/saveLanes';
import {
  clickhouseDatabaseLocator,
  clickhouseLocatorKey
} from '@shared/providers/clickhouse/clickhouseNavigation';
import { postgresqlLocatorKey } from '@shared/providers/postgresql/postgresqlNavigation';
import { EXPLAIN_ESTIMATE } from '@shared/providers/postgresql/postgresqlPlan';
import type { ProviderQueryTab, ProviderRequestSave } from '@shared/providers/providerTab';
import { DEFAULT_POSTGRESQL_TREE } from '@shared/providers/providerUiState';
import type { SqlAnalysis } from '@shared/providers/sql/sqlAnalysis';
import type { SqlExplainRequest } from '@shared/providers/sql/sqlExplain';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import {
  columnSignatureKey,
  type SqlColumn,
  type SqlResult,
  tabularOf
} from '@shared/providers/sql/sqlResult';
import { SEVERAL_SELECTIONS_TEXT } from '@shared/query/querySelection';
import { fakeCommands } from '@tests/helpers/client/fakeCommands';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * A PostgreSQL draft's surface: the record seeds the request, an edit saves through the request
 * lane with its revision, another window's save is a conflict that keeps the local text, the target
 * changes save a revision, and a deleted connection shows.
 */

const request = (text: string, patch: Partial<SqlRequest> = {}): SqlRequest => ({
  version: 1,
  providerId: 'postgresql',
  kind: 'sql',
  database: 'shop',
  schema: null,
  text,
  parameters: [],
  ...patch
});

/** An analysis that finds one read and nothing wrong. */
const emptyAnalysis = (): SqlAnalysis => ({
  sourceHash: 'h',
  requestRevision: 1,
  statements: [],
  diagnostics: [],
  selection: { state: 'refused', reasonCode: 'EMPTY_QUERY' }
});

/** A stored read result. */
const result = (patch: Partial<SqlResult> = {}): SqlResult => ({
  version: 1,
  providerId: 'postgresql',
  operationId: 'op-1',
  requestDigest: 'd',
  status: 'success',
  executedAt: '2026-10-21T20:00:00.000Z',
  executionTimeMs: 32,
  connectionTimeMs: 1,
  resultLimit: 1000,
  statementClass: 'read',
  requestRevision: 1,
  ...patch
});

const record = (patch: Partial<ProviderQueryTab> = {}): ProviderQueryTab => ({
  id: 't1',
  type: 'provider-query',
  title: 'orders',
  order: 0,
  active: true,
  connectionId: 'pg1',
  providerId: 'postgresql',
  request: request('SELECT 1'),
  requestRevision: 1,
  resultLimit: 1000,
  view: 'table',
  table: { columnOrder: [], columnWidths: {}, pinnedColumns: [], pageSize: 100 },
  ...patch
});

function setup(
  options: {
    profiles?: unknown[];
    /** The `archive` database's schema listing waits for it. */
    archiveGate?: Promise<void>;
    /** Every save fails with this error. */
    saveError?: Error;
    /** The record `tab.get` answers, over the default. */
    recordPatch?: Partial<ProviderQueryTab>;
    /** `providerProfiles.list` answers only when it resolves. */
    profilesGate?: Promise<void>;
    /** What `analyzeSql` answers for a text; the default finds nothing. */
    analyze?: (text: string) => Promise<SqlAnalysis>;
    /** `providerTabs.execute` waits for it. */
    executeGate?: Promise<void>;
    /** The schema's relation listing has another page. */
    moreRelations?: boolean;
    /** What the confirm answers: the pending grid edits' question. */
    confirm?: boolean;
    /** The database's schema listing has another page. */
    moreSchemas?: boolean;
    /** The `staging` relation listing answers only when it resolves. */
    publicGate?: Promise<void>;
    /** The databases a connection lists; `shop` and `archive` when absent. */
    databasesOf?: (connectionId: string) => string[];
    /** The session password prompt. */
    passwordPrompt?: { ask(options: { message: string }): Promise<string | null> };
    /** The window's current tab in its shell; `t1` when absent. */
    currentTab?: string;
    /** The tab a detached window shows (`ctx.deps.detachedTabId`). */
    detachedTabId?: string;
    /** The first answer of `providerProfiles.list`, before the default (a list read too early). */
    profilesFirst?: unknown[];
    /** What `listChildren` answers, over the PostgreSQL listing (a ClickHouse draft). */
    listing?: (input: { providerId?: string; parent: { database: string } | null }) => unknown;
    /** The saved Database Map's lines `databaseMap.getHints` answers. */
    mapHints?: unknown[];
    /** `describe` fails this many times before it answers. */
    describeFailures?: number;
    /** The profile's config as `providerProfiles.get` answers it. */
    profileConfig?: Record<string, unknown>;
    /** The features the Interface settings hide. */
    hiddenFeatures?: readonly string[];
    /** The connection's saved Explain choice. */
    savedExplain?: SqlExplainRequest;
  } = {}
) {
  const events = createAppEvents();
  const stored: {
    request: SqlRequest;
    revision: number;
    result?: SqlResult;
    connectionId: string;
  } = { request: request('SELECT 1'), revision: 1, connectionId: 'pg1' };
  /** The moves `updateRequest` received. */
  const moves: string[] = [];
  const buffer = new Map<string, string>();
  const synced: string[] = [];
  events.editorCodeSync.on(({ code }) => synced.push(code));
  const sent: { expected: number; text: string }[] = [];
  const copied: string[] = [];
  const toast = { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() };
  // The SQL editor seam and the run route.
  const offsetListeners = new Set<(offsets: SqlOffsets) => void>();
  // The statements of each analysis, as the editor store keeps them.
  const statementLists: (readonly SqlStatementMark[] | null)[] = [];
  const statementListeners = new Set<(list: readonly SqlStatementMark[] | null) => void>();
  const markers: SqlMarker[][] = [];
  const completions: SqlCompletionSource[] = [];
  const reveals: Array<[number, number]> = [];
  const analyzed: string[] = [];
  /** The engine each analysis call names. */
  const analyzedEngines: string[] = [];
  const executed: Array<Record<string, unknown>> = [];
  const views: Array<Record<string, unknown>> = [];
  const opened: Array<{ id: string; props: unknown }> = [];
  /** The drafts `providerTabs.create` received (Inspect database). */
  const created: Array<Record<string, unknown>> = [];
  const stopped: string[] = [];
  const editor = {
    offsets: undefined as SqlOffsets | undefined,
    move(offsets: SqlOffsets) {
      editor.offsets = offsets;
      for (const listener of offsetListeners) listener(offsets);
    }
  };
  const tabGet = vi.fn(async () =>
    record({
      request: stored.request,
      requestRevision: stored.revision,
      connectionId: stored.connectionId,
      ...options.recordPatch,
      ...(stored.result ? { result: stored.result } : {})
    })
  );
  const catalogReads: string[] = [];
  /** How `databaseMap.getHints` was asked: always `savedOnly` from the editor. */
  const mapReads: string[] = [];
  /** The locators `describe` received, as `schema.name:kind`. */
  const described: string[] = [];
  /** The connections the database and schema listings asked. */
  const listed: string[] = [];
  const listing = (input: {
    parent: { kind?: string; database: string } | null;
    connectionId?: string;
  }) =>
    input.parent?.kind === 'schema'
      ? {
          // A schema's relations.
          providerId: 'postgresql',
          items: ((input.parent as { schema?: string }).schema !== 'sales'
            ? [{ name: 'accounts', kind: 'table' }]
            : [
                { name: 'orders', kind: 'table' },
                { name: 'Order Lines', kind: 'view' }
              ]
          ).map((item) => ({
            ...item,
            parentKey: postgresqlLocatorKey(input.parent as never)
          })),
          nextToken: options.moreRelations ? 'next' : null,
          observedAt: 1,
          complete: true,
          coverage: 'complete',
          listedAt: 1
        }
      : {
          providerId: 'postgresql',
          // A schema row names its database's key, as the sidecar's rows do.
          items: (input.parent === null
            ? (options.databasesOf?.(input.connectionId ?? '') ?? ['shop', 'archive'])
            : input.parent.database === 'archive'
              ? ['old_sales']
              : ['public', 'sales']
          ).map((name) => ({
            name,
            parentKey:
              input.parent === null
                ? 'root'
                : postgresqlLocatorKey({
                    ...input.parent,
                    version: 1,
                    providerId: 'postgresql',
                    kind: 'database'
                  } as never)
          })),
          nextToken: options.moreSchemas && input.parent?.kind === 'database' ? 'next' : null,
          observedAt: 1,
          complete: true,
          coverage: 'complete',
          listedAt: 1
        };
  const confirmAsk = vi.fn(async (_o: unknown) => options.confirm ?? true);
  /** The connection's Explain choice, as `uiState` keeps it. */
  const explainState: { saved: SqlExplainRequest | null } = {
    saved: options.savedExplain ?? null
  };
  const deps = {
    commands: fakeCommands(() => deps),
    confirm: { ask: confirmAsk },
    passwordPrompt: options.passwordPrompt,
    detachedTabId: options.detachedTabId ?? null,
    events,
    toast,
    clipboard: { writeText: async (text: string) => copied.push(text) },
    editorBuffer: {
      getCode: (id: string) => buffer.get(id),
      setCode: (id: string, code: string) => buffer.set(id, code),
      sqlOffsets: () => editor.offsets,
      onSqlOffsets: (_id: string, listener: (offsets: SqlOffsets) => void) => {
        offsetListeners.add(listener);
        return () => offsetListeners.delete(listener);
      },
      setSqlMarkers: (_id: string, next: SqlMarker[]) => markers.push(next),
      setSqlCompletion: (_id: string, source: SqlCompletionSource) => completions.push(source),
      setSqlStatements: (_id: string, list: readonly SqlStatementMark[] | null) => {
        statementLists.push(list);
        for (const listener of statementListeners) listener(list);
      },
      sqlStatements: () => statementLists.at(-1) ?? null,
      onSqlStatements: (
        _id: string,
        listener: (list: readonly SqlStatementMark[] | null) => void
      ) => {
        statementListeners.add(listener);
        return () => statementListeners.delete(listener);
      },
      revealSqlRange: (_id: string, start: number, end: number) => {
        reveals.push([start, end]);
        return true;
      }
    },
    features: { isVisible: (id: string) => !options.hiddenFeatures?.includes(id) },
    modals: {
      openRegistry: (id: string, props: unknown) => opened.push({ id, props }),
      close: () => {}
    },
    trpc: {
      tab: {
        get: { query: tabGet },
        stopOperation: {
          mutate: async (vars: { operationId: string }) => {
            stopped.push(vars.operationId);
            return { stopped: true };
          }
        }
      },
      operations: { listOperations: { query: async () => [] } },
      uiState: {
        getProviderState: {
          query: async () => ({
            tree: DEFAULT_POSTGRESQL_TREE,
            navigation: null,
            explain: explainState.saved
          })
        },
        setProviderExplain: {
          mutate: async (vars: { explain: SqlExplainRequest }) => {
            explainState.saved = vars.explain;
          }
        }
      },
      workspace: {
        getShell: {
          query: async () => ({
            activePanelId: 'p1',
            panels: { p1: { activeTabId: options.currentTab ?? 't1' } }
          })
        }
      },
      providerProfiles: {
        get: {
          query: async () => ({
            availability: 'available',
            providerId: 'postgresql',
            config: options.profileConfig ?? {}
          })
        },
        list: {
          query: async () => {
            if (options.profilesGate) await options.profilesGate;
            if (options.profilesFirst) {
              const first = options.profilesFirst;
              options.profilesFirst = undefined;
              return first;
            }
            return (
              options.profiles ?? [
                {
                  id: 'pg1',
                  providerId: 'postgresql',
                  name: 'Analytics',
                  color: null,
                  sortOrder: 0,
                  configRevision: 3,
                  availability: 'available'
                }
              ]
            );
          }
        }
      },
      databaseMap: {
        getHints: {
          query: async (input: { savedOnly?: boolean }) => {
            mapReads.push(input.savedOnly === true ? 'savedOnly' : 'any');
            return { relationships: options.mapHints ?? [] };
          }
        }
      },
      providerCatalog: {
        listChildren: {
          query: async (input: {
            parent: { database: string } | null;
            parentKey?: string;
            connectionId?: string;
          }) => {
            catalogReads.push('listChildren');
            if (input.connectionId) listed.push(input.connectionId);
            if (input.parent?.database === 'archive' && options.archiveGate) {
              await options.archiveGate;
            }
            const parent = input.parent as { kind?: string; schema?: string } | null;
            if (parent?.kind === 'schema' && parent.schema === 'staging' && options.publicGate) {
              await options.publicGate;
            }
            return options.listing ? options.listing(input) : listing(input);
          }
        },
        describe: {
          query: async (input?: {
            locator?: { schema?: string; name?: string; kind?: string };
          }) => {
            catalogReads.push('describe');
            const locator = input?.locator;
            if (locator) described.push(`${locator.schema}.${locator.name}:${locator.kind}`);
            // No relation answers to `missing`, and `audit` is a view.
            if (locator?.name === 'missing') throw new Error('The object does not exist.');
            if (options.describeFailures) {
              options.describeFailures--;
              throw new Error('connect ECONNREFUSED');
            }
            if (locator?.name === 'audit' && locator.kind !== 'view') {
              throw new Error('The object does not exist.');
            }
            return {
              kind: 'table',
              // `orders` has a comment, and so has its `customer_id`.
              ...(locator?.name === 'orders' ? { comment: 'Placed orders.' } : {}),
              columns: [
                {
                  name: 'id',
                  type: 'bigint',
                  nullable: false,
                  privileges: { select: true }
                },
                { name: 'secret', type: 'text', nullable: true, privileges: { select: false } },
                // The role writes `pin` but may not read it.
                {
                  name: 'pin',
                  type: 'text',
                  nullable: true,
                  privileges: { select: false, insert: true, update: false }
                },
                {
                  name: 'Total Due',
                  type: 'numeric',
                  nullable: false,
                  privileges: { select: true }
                },
                {
                  name: 'customer_id',
                  type: 'bigint',
                  nullable: true,
                  privileges: { select: true },
                  ...(locator?.name === 'orders' ? { comment: 'Who placed it.' } : {})
                },
                {
                  name: 'state',
                  type: 'sales.state',
                  nullable: true,
                  privileges: { select: true },
                  enumLabels: ['open', 'closed']
                }
              ],
              primaryKey: { name: 'pk', columns: ['id'], deferrable: false },
              foreignKeys: [
                {
                  name: 'fk',
                  columns: ['customer_id'],
                  references: { schema: 'sales', name: 'customers', columns: ['id'] },
                  deferrable: false
                }
              ]
            };
          }
        }
      },
      providerTabs: {
        create: {
          mutate: async (vars: Record<string, unknown>) => {
            created.push(vars);
            return { id: 't-new' };
          }
        },
        updateRequest: {
          mutate: async (vars: {
            expectedRequestRevision: number;
            request: SqlRequest;
            connectionId?: string;
          }): Promise<ProviderRequestSave> => {
            sent.push({ expected: vars.expectedRequestRevision, text: vars.request.text });
            if (vars.connectionId !== undefined) moves.push(vars.connectionId);
            if (options.saveError) throw options.saveError;
            if (vars.expectedRequestRevision !== stored.revision) {
              return {
                status: 'conflict',
                code: 'REQUEST_CONFLICT',
                requestRevision: stored.revision,
                request: stored.request
              };
            }
            stored.request = vars.request;
            stored.revision += 1;
            if (vars.connectionId !== undefined) stored.connectionId = vars.connectionId;
            return { status: 'saved', requestRevision: stored.revision };
          }
        },
        updateView: {
          mutate: async (vars: { patch: Record<string, unknown> }) => {
            views.push(vars.patch);
          }
        },
        analyzeSql: {
          mutate: async (vars: { text: string; providerId: string }) => {
            analyzed.push(vars.text);
            analyzedEngines.push(vars.providerId);
            return options.analyze ? options.analyze(vars.text) : emptyAnalysis();
          }
        },
        execute: {
          mutate: async (vars: Record<string, unknown>) => {
            executed.push(vars);
            if (options.executeGate) await options.executeGate;
            return {
              operationId: vars['operationId'],
              status: 'error',
              result: {},
              // Explain's prefix, as the route answers it.
              statement: {
                sourceStartUtf16: 10,
                sourceEndUtf16: 17,
                prefixUtf16: vars['explain'] ? 8 : 0
              }
            };
          }
        }
      }
    }
  };
  const c = createTestController(providerQueryController, {
    deps: deps as never,
    props: { tabId: 't1', initialActive: true }
  });
  return {
    c,
    api: c.api,
    deps,
    confirmAsk,
    stored,
    moves,
    buffer,
    synced,
    sent,
    copied,
    toast,
    tabGet,
    events,
    editor,
    markers,
    statementLists,
    reveals,
    analyzed,
    analyzedEngines,
    executed,
    stopped,
    completions,
    catalogReads,
    described,
    mapReads,
    listed,
    views,
    opened,
    created
  };
}

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

/**
 * For a test that says a timer has NOT fired yet: on real time, a slow machine takes longer over
 * `settle` than the delay under test. The body advances the clock itself.
 */
const onFakeClock = async (body: (advance: (ms: number) => Promise<void>) => Promise<void>) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await body(async (ms) => {
      await vi.advanceTimersByTimeAsync(ms);
      for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(0);
    });
  } finally {
    vi.useRealTimers();
  }
};

describe('the provider-query surface', () => {
  it('the record seeds the request, the editor text and the target choices', async () => {
    const { api, buffer, c } = setup();
    await settle();
    expect(api.request.peek()).toEqual(request('SELECT 1'));
    expect(buffer.get('t1')).toBe('SELECT 1');
    expect(api.initialText()).toBe('SELECT 1');
    expect(api.connectionName.peek()).toBe('Analytics');
    expect(api.databases.peek()).toEqual(['shop', 'archive']);
    expect(api.schemas.peek()).toEqual(['public', 'sales']);
    expect(api.state.peek()).toBe('saved');
    expect(api.connectionGone.peek()).toBe(false);
    c.dispose();
  });

  it('a failed format says why in a warning, and the text stays', async () => {
    const { api, toast, buffer, c } = setup();
    await settle();
    api.onFormatError('parse', 'Parse error at line 1 column 8');
    expect(toast.warning).toHaveBeenCalledWith('Could not format the SQL', {
      detail: 'Parse error at line 1 column 8'
    });
    api.onFormatError('too-long', 'The text is too long to format.');
    expect(toast.warning).toHaveBeenLastCalledWith('Could not format the SQL', {
      detail: 'The text is too long to format. Select one statement and format that.'
    });
    expect(buffer.get('t1')).toBe('SELECT 1');
    c.dispose();
  });

  it('an edit saves 250 ms later with the revision it was based on', async () => {
    const { api, sent, stored, c } = setup();
    await settle();
    api.onTextChange('SELECT 2');
    expect(api.state.peek()).toBe('saving');
    // The same text again (a reload pushing it) sends nothing new.
    api.onTextChange('SELECT 2');
    await new Promise((resolve) => setTimeout(resolve, REQUEST_SAVE_DEBOUNCE_MS + 20));
    await settle();
    expect(sent).toEqual([{ expected: 1, text: 'SELECT 2' }]);
    expect(stored).toMatchObject({ revision: 2, request: request('SELECT 2') });
    expect(api.state.peek()).toBe('saved');
    c.dispose();
  });

  it('a new database clears the schema, and a schema change keeps the text; both save', async () => {
    const { api, stored, c } = setup();
    await settle();
    api.setSchema('sales');
    expect(api.request.peek()).toMatchObject({ database: 'shop', schema: 'sales' });
    api.setDatabase('archive');
    expect(api.request.peek()).toMatchObject({
      database: 'archive',
      schema: null,
      text: 'SELECT 1'
    });
    await new Promise((resolve) => setTimeout(resolve, REQUEST_SAVE_DEBOUNCE_MS + 20));
    await settle();
    expect(stored.request).toMatchObject({ database: 'archive', schema: null });
    c.dispose();
  });

  it('another window saved first: the conflict keeps the local text; Reload takes the stored one', async () => {
    const { api, stored, synced, buffer, c } = setup();
    await settle();
    stored.request = request('SELECT theirs');
    stored.revision = 2;
    api.onTextChange('SELECT mine');
    await new Promise((resolve) => setTimeout(resolve, REQUEST_SAVE_DEBOUNCE_MS + 20));
    await settle();
    expect(api.state.peek()).toBe('conflict');
    expect(api.conflict.peek()).toMatchObject({ requestRevision: 2 });
    expect(api.request.peek()?.text).toBe('SELECT mine');
    api.reloadSaved();
    expect(api.request.peek()?.text).toBe('SELECT theirs');
    expect(buffer.get('t1')).toBe('SELECT theirs');
    expect(synced.at(-1)).toBe('SELECT theirs');
    expect(api.conflict.peek()).toBeNull();
    c.dispose();
  });

  it('Use mine saves the local request over the stored revision', async () => {
    await tabGetQuery.invalidate('t1');
    const { api, stored, copied, c } = setup();
    await settle();
    stored.request = request('SELECT theirs');
    stored.revision = 2;
    api.onTextChange('SELECT mine');
    await new Promise((resolve) => setTimeout(resolve, REQUEST_SAVE_DEBOUNCE_MS + 20));
    await settle();
    api.copyQuery();
    await settle();
    expect(copied).toEqual(['SELECT mine']);
    api.useMine();
    await settle();
    expect(stored).toMatchObject({ request: request('SELECT mine'), revision: 3 });
    expect(api.request.peek()?.text).toBe('SELECT mine');
    expect(api.conflict.peek()).toBeNull();
    expect(api.state.peek()).toBe('saved');
    c.dispose();
  });

  it('a deleted connection shows: no profile holds the draft', async () => {
    const { api, c } = setup({ profiles: [] });
    await settle();
    expect(api.connectionGone.peek()).toBe(true);
    c.dispose();
  });

  it('the same text saves nothing', async () => {
    const { api, sent, c } = setup();
    await settle();
    api.onTextChange('SELECT 1');
    await new Promise((resolve) => setTimeout(resolve, REQUEST_SAVE_DEBOUNCE_MS + 20));
    await settle();
    expect(sent).toEqual([]);
    expect(api.state.peek()).toBe('saved');
    c.dispose();
  });

  it('a record read while the lane holds an unsaved edit keeps the local text', async () => {
    const { api, stored, tabGet, c } = setup();
    await settle();
    stored.request = request('SELECT theirs');
    stored.revision = 2;
    api.onTextChange('SELECT mine');
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(tabGet).toHaveBeenCalledTimes(2);
    expect(api.request.peek()?.text).toBe('SELECT mine');
    c.dispose();
  });

  it('a database or a schema the cached listing lacks is offered first', async () => {
    const { api, c } = setup();
    await settle();
    api.setDatabase('legacy');
    await settle();
    expect(api.databases.peek()).toEqual(['legacy', 'shop', 'archive']);
    api.setSchema('reports');
    expect(api.schemas.peek()).toEqual(['reports', 'public', 'sales']);
    c.dispose();
  });

  it('after a database change, the schema choices hold no schema of the old one', async () => {
    let open!: () => void;
    const archiveGate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const { api, c } = setup({ archiveGate });
    await settle();
    expect(api.schemas.peek()).toEqual(['public', 'sales']);
    api.setDatabase('archive');
    await settle();
    expect(api.schemas.peek()).toEqual([]);
    open();
    await settle();
    expect(api.schemas.peek()).toEqual(['old_sales']);
    c.dispose();
  });

  it('Use mine does nothing without a conflict', async () => {
    const { api, sent, c } = setup();
    await settle();
    api.useMine();
    await settle();
    expect(sent).toEqual([]);
    c.dispose();
  });

  it('the deleted-connection view waits for the profile list', async () => {
    let open!: () => void;
    const profilesGate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const { api, c } = setup({ profilesGate });
    await settle();
    expect(api.connectionGone.peek()).toBe(false);
    open();
    await settle();
    expect(api.connectionGone.peek()).toBe(false);
    c.dispose();
  });

  it('a failed save says why in a toast', async () => {
    const { api, toast, c } = setup({ saveError: new Error('network down') });
    await settle();
    api.onTextChange('SELECT 2');
    await new Promise((resolve) => setTimeout(resolve, REQUEST_SAVE_DEBOUNCE_MS + 20));
    await settle();
    expect(toast.error).toHaveBeenCalledWith('Could not save the query', {
      detail: 'network down'
    });
    expect(api.state.peek()).toBe('failed');
    c.dispose();
  });

  it('Reload saved version reads the record again', async () => {
    const { api, stored, tabGet, c } = setup();
    await settle();
    stored.request = request('SELECT theirs');
    stored.revision = 2;
    api.onTextChange('SELECT mine');
    await new Promise((resolve) => setTimeout(resolve, REQUEST_SAVE_DEBOUNCE_MS + 20));
    await settle();
    const reads = tabGet.mock.calls.length;
    api.reloadSaved();
    await settle();
    expect(tabGet.mock.calls.length).toBe(reads + 1);
    c.dispose();
  });

  it('an unavailable record seeds no editable request', async () => {
    const { api, c } = setup({ recordPatch: { unavailable: 'provider' } });
    await settle();
    expect(api.request.peek()).toBeNull();
    c.dispose();
  });
});

/** Past the analysis debounce, with the answer settled. */
/** Two PostgreSQL profiles that run, one that does not, and a MongoDB one. */
const MOVE_PROFILES = [
  ['pg1', 'postgresql', 'Analytics', 'available'],
  ['pg2', 'postgresql', 'Reporting', 'credentials-required'],
  ['pg3', 'postgresql', 'Newer', 'unsupported'],
  ['m1', 'mongodb', 'Mongo', 'available']
].map(([id, providerId, name, availability], index) => ({
  id,
  providerId,
  name,
  color: id === 'pg2' ? '#ff0000' : null,
  sortOrder: index,
  configRevision: 3,
  availability
}));

describe('a move to another connection', () => {
  it('once the record shows the move, a later record names the connection', async () => {
    await tabGetQuery.invalidate('t1');
    const { api, stored, c } = setup({ profiles: MOVE_PROFILES });
    await settle();
    api.setConnection('pg2');
    await settle();
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.connectionId.peek()).toBe('pg2');
    // Another window moves it back.
    stored.connectionId = 'pg1';
    stored.revision += 1;
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.connectionId.peek()).toBe('pg1');
    c.dispose();
  });

  it('a move to a profile the list lacks leaves the draft editable', async () => {
    await tabGetQuery.invalidate('t1');
    const { api, c } = setup({ profiles: MOVE_PROFILES, saveError: new Error('offline') });
    await settle();
    api.setConnection('gone');
    expect(api.connectionGone.peek()).toBe(false);
    c.dispose();
  });

  it('the list holds the PostgreSQL profiles this build runs', async () => {
    const { api, c } = setup({ profiles: MOVE_PROFILES });
    await settle();
    expect(api.connections.peek()).toEqual([
      { value: 'pg1', label: 'Analytics', color: undefined },
      { value: 'pg2', label: 'Reporting', color: '#ff0000' }
    ]);
    expect(api.connectionId.peek()).toBe('pg1');
    c.dispose();
  });

  it('a move saves at once with the request; the database and schema stay; the record takes it', async () => {
    await tabGetQuery.invalidate('t1');
    const { api, moves, sent, stored, c } = setup({ profiles: MOVE_PROFILES });
    await settle();
    api.setSchema('sales');
    api.setConnection('pg2');
    // The toolbar shows the new connection before the save answers.
    expect(api.connectionId.peek()).toBe('pg2');
    expect(api.connectionName.peek()).toBe('Reporting');
    await settle();
    expect(moves).toEqual(['pg2']);
    expect(sent).toEqual([{ expected: 1, text: 'SELECT 1' }]);
    expect(stored).toMatchObject({ connectionId: 'pg2', revision: 2 });
    expect(stored.request).toMatchObject({ database: 'shop', schema: 'sales' });
    // The same connection again sends nothing.
    api.setConnection('pg2');
    await settle();
    expect(moves).toEqual(['pg2']);
    // Another window's record names the connection: this window keeps it.
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.record.peek()?.connectionId).toBe('pg2');
    expect(api.connectionId.peek()).toBe('pg2');
    expect(api.connectionGone.peek()).toBe(false);
    c.dispose();
  });

  it('a conflict keeps the move: Use mine saves it; Reload goes back', async () => {
    await tabGetQuery.invalidate('t1');
    const theirs = setup({ profiles: MOVE_PROFILES });
    await settle();
    theirs.stored.request = request('SELECT theirs');
    theirs.stored.revision = 2;
    theirs.api.onTextChange('SELECT mine');
    theirs.api.setConnection('pg2');
    await settle();
    expect(theirs.api.state.peek()).toBe('conflict');
    expect(theirs.api.connectionId.peek()).toBe('pg2');
    theirs.api.reloadSaved();
    // The reload took the stored request, on the stored connection.
    expect(theirs.api.request.peek()?.text).toBe('SELECT theirs');
    expect(theirs.api.connectionId.peek()).toBe('pg1');
    expect(theirs.stored.connectionId).toBe('pg1');
    theirs.c.dispose();

    await tabGetQuery.invalidate('t1');
    const mine = setup({ profiles: MOVE_PROFILES });
    await settle();
    mine.stored.request = request('SELECT theirs');
    mine.stored.revision = 2;
    mine.api.onTextChange('SELECT mine');
    mine.api.setConnection('pg2');
    await settle();
    mine.api.useMine();
    await settle();
    expect(mine.stored).toMatchObject({ connectionId: 'pg2', request: request('SELECT mine') });
    expect(mine.moves).toEqual(['pg2', 'pg2']);
    mine.c.dispose();
  });

  it('a Run, Explain and a margin run wait for a missing value and ask for it', async () => {
    await tabGetQuery.invalidate('t1');
    const { api, executed, toast, c } = setup({
      recordPatch: {
        request: request('SELECT $1, $2', { parameters: [{ name: '1', typeOid: null, text: 'a' }] })
      }
    });
    await settle();
    api.run();
    api.explain();
    api.runRange(0, 13);
    await settle();
    expect(executed).toHaveLength(0);
    expect(toast.warning).toHaveBeenCalledWith('A value is missing', {
      detail: 'Enter a value for $2.'
    });
    expect(api.parameters.focusRequest.peek()?.name).toBe('2');
    c.dispose();
  });

  it('Run script waits for a value of any statement of the whole text', async () => {
    await tabGetQuery.invalidate('t1');
    const { deps, executed, toast, editor, c } = setup({
      recordPatch: {
        request: request('SELECT $1; SELECT $2', {
          parameters: [{ name: '1', typeOid: null, text: 'a' }]
        })
      }
    });
    await settle();
    // The caret sits in the first statement, whose value is there; the script needs $2 too.
    const mark = (startUtf16: number, endUtf16: number) => ({
      startUtf16,
      endUtf16,
      allowed: true,
      semicolon: startUtf16 === 0,
      write: false
    });
    deps.editorBuffer.setSqlStatements('t1', [mark(0, 9), mark(11, 20)]);
    editor.move({ selectionStart: 3, selectionEnd: 3, cursorOffset: 3 });
    expect(await deps.commands.runs().execute('t1', { script: true })).toBe('notRun');
    expect(executed).toHaveLength(0);
    expect(toast.warning).toHaveBeenCalledWith('A value is missing', {
      detail: 'Enter a value for $2.'
    });
    c.dispose();
  });

  it('a ClickHouse write asks for no value; the sidecar refuses it at once', async () => {
    const profiles = [
      {
        id: 'pg1',
        providerId: 'clickhouse',
        name: 'Events',
        color: null,
        sortOrder: 0,
        configRevision: 3,
        availability: 'available'
      }
    ];
    const analysisOf = (statementClass: 'read' | 'dml') => async (text: string) => ({
      ...emptyAnalysis(),
      statements: [
        {
          startUtf16: 0,
          endUtf16: text.length,
          command: statementClass === 'dml' ? 'ALTER TABLE' : 'SELECT',
          statementClass,
          allowed: true,
          requiresDestructiveReview: false
        }
      ]
    });
    for (const [text, statementClass, runs] of [
      ['ALTER TABLE t UPDATE n = {p:UInt8} WHERE id = 1', 'dml', 1],
      ['SELECT {p:UInt8}', 'read', 0]
    ] as const) {
      await tabGetQuery.invalidate('t1');
      const { api, executed, toast, c } = setup({
        profiles,
        analyze: analysisOf(statementClass),
        recordPatch: {
          providerId: 'clickhouse',
          request: request(text, { providerId: 'clickhouse', database: 'events' })
        }
      });
      await settle();
      api.onTextChange(text);
      await afterAnalysis();
      api.run();
      await settle();
      expect({ text, runs: executed.length }).toEqual({ text, runs });
      expect(toast.warning).toHaveBeenCalledTimes(runs === 1 ? 0 : 1);
      c.dispose();
    }
  });

  it('a Run reads the connection list again before it calls a new connection unavailable', async () => {
    await tabGetQuery.invalidate('t1');
    await providerProfilesListQuery.invalidate();
    const { api, executed, toast, c } = setup({ profilesFirst: [] });
    await settle();
    api.run();
    await settle();
    expect(toast.error).not.toHaveBeenCalled();
    expect(executed).toHaveLength(1);
    c.dispose();
  });

  it('a draft in conflict does not run; after Reload the Run sends the stored revision', async () => {
    await tabGetQuery.invalidate('t1');
    const { api, stored, executed, toast, c } = setup();
    await settle();
    stored.request = request('SELECT theirs');
    stored.revision = 2;
    api.onTextChange('SELECT mine');
    api.run();
    await settle();
    expect(api.state.peek()).toBe('conflict');
    expect(executed).toEqual([]);
    expect(toast.error).toHaveBeenCalledWith('The query was not run', expect.anything());
    expect(api.phase.peek()).toBe('idle');
    api.reloadSaved();
    await settle();
    api.run();
    await settle();
    expect(executed).toHaveLength(1);
    expect(executed[0]).toMatchObject({ expectedRequestRevision: 2 });
    c.dispose();
  });

  it('a Run with a move not saved yet asks the new connection for its password', async () => {
    await tabGetQuery.invalidate('t1');
    const asked: string[] = [];
    const { api, executed, toast, listed, c } = setup({
      profiles: MOVE_PROFILES,
      // The move cannot save, so it stays in the lane.
      saveError: new Error('offline'),
      passwordPrompt: {
        ask: async ({ message }) => {
          asked.push(message);
          return null;
        }
      }
    });
    await settle();
    api.setConnection('pg2');
    api.run();
    await settle();
    // `pg2` does not store its password: the Run asks for it, and a cancel runs nothing.
    expect(toast.error.mock.calls.filter(([m]) => m === 'The query was not run')).toEqual([]);
    expect(asked).toEqual(['"Reporting" does not store its password.']);
    expect(executed).toEqual([]);
    // The database list is the new connection's, before the move saves.
    expect(listed).toContain('pg2');
    c.dispose();
  });
});

const afterAnalysis = async () => {
  await new Promise((resolve) => setTimeout(resolve, ANALYSIS_DEBOUNCE_MS + 20));
  await settle();
};

describe('Run, Stop and Explain of a draft', () => {
  it('Run sends the saved revision and the offsets; the phase runs until the answer; Stop sends its ID', async () => {
    let open: () => void = () => {};
    const gate = new Promise<void>((resolve) => (open = resolve));
    const { api, editor, executed, stopped, c } = setup({ executeGate: gate });
    await settle();
    editor.move({ selectionStart: 0, selectionEnd: 0, cursorOffset: 3 });
    expect(api.phase.peek()).toBe('idle');
    api.run();
    await settle();
    expect(executed).toHaveLength(1);
    expect(executed[0]).toMatchObject({
      tabId: 't1',
      expectedRequestRevision: 1,
      selectionStart: 0,
      selectionEnd: 0,
      cursorOffset: 3,
      resultLimit: 1000
    });
    expect(executed[0]).not.toHaveProperty('explain');
    expect(api.phase.peek()).toBe('running');
    api.stop();
    expect(api.phase.peek()).toBe('stopping');
    await settle();
    expect(stopped).toEqual([executed[0]?.['operationId']]);
    open();
    await settle();
    expect(api.phase.peek()).toBe('idle');
    c.dispose();
  });

  it('Explain sends `explain`; the stored mark alone shows the run, and Explain then waits', async () => {
    const idle = setup();
    await tabGetQuery.invalidate('t1');
    await settle();
    idle.api.explain();
    await settle();
    // With no choice saved, Explain names no request, and the engine's default applies.
    expect(idle.executed[0]).toMatchObject({ explain: true });
    expect(idle.executed[0]).not.toHaveProperty('explainRequest');
    // A choice in the Explain menu: the next Explain sends it, so a read does not run.
    idle.api.toolbar.chooseExplain(EXPLAIN_ESTIMATE);
    await settle();
    idle.api.explain();
    await settle();
    expect(idle.executed[1]).toMatchObject({ explain: true, explainRequest: EXPLAIN_ESTIMATE });
    idle.c.dispose();

    const { api, executed, c } = setup({
      recordPatch: { execution: { operationId: 'other', startedAt: '2026-10-21T20:00:00.000Z' } }
    });
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.phase.peek()).toBe('running');
    api.explain();
    await settle();
    expect(executed).toEqual([]);
    c.dispose();
  });

  it("Explain sends the connection's saved choice, from the toolbar and the shortcut alike", async () => {
    const choice: SqlExplainRequest = {
      mode: 'analyze',
      options: ['ANALYZE', 'WAL', 'TIMING OFF']
    };
    const { api, executed, c } = setup({ savedExplain: choice });
    await tabGetQuery.invalidate('t1');
    await settle();
    api.explain();
    await settle();
    expect(executed[0]).toMatchObject({ explain: true, explainRequest: choice });
    // A plain Run names no Explain request.
    api.run();
    await settle();
    expect(executed[1]).not.toHaveProperty('explainRequest');
    c.dispose();
  });

  it('the Run button follows the editor selection', async () => {
    const { api, editor, c } = setup();
    await settle();
    expect(api.hasSelection.peek()).toBe(false);
    editor.move({ selectionStart: 2, selectionEnd: 6, cursorOffset: 6 });
    expect(api.hasSelection.peek()).toBe(true);
    editor.move({ selectionStart: 4, selectionEnd: 4, cursorOffset: 4 });
    expect(api.hasSelection.peek()).toBe(false);
    c.dispose();
  });

  it('the analysis runs once after the last change; parse errors and refused statements are markers', () =>
    onFakeClock(async (advance) => {
      const { api, analyzed, markers, c } = setup({
        analyze: async (text) => ({
          ...emptyAnalysis(),
          statements: [
            {
              startUtf16: 0,
              endUtf16: 8,
              command: 'SELECT',
              statementClass: 'read',
              allowed: true,
              requiresDestructiveReview: false
            },
            {
              startUtf16: 10,
              endUtf16: text.length,
              command: 'DELETE',
              statementClass: 'dml',
              allowed: true,
              requiresDestructiveReview: true
            },
            {
              startUtf16: 0,
              endUtf16: 4,
              command: 'COPY',
              statementClass: 'unsupported',
              allowed: false,
              requiresDestructiveReview: false,
              reasonCode: 'copy'
            }
          ],
          diagnostics: [{ message: 'syntax error at end of input', startUtf16: 3, endUtf16: 4 }]
        })
      });
      await advance(0);
      api.onTextChange('SELECT 1; DELETE FROM t');
      api.onTextChange('SELECT 1; DELETE FROM t2');
      await advance(ANALYSIS_DEBOUNCE_MS);
      expect(analyzed).toEqual(['SELECT 1; DELETE FROM t2']);
      expect(markers.at(-1)).toEqual([
        { startUtf16: 3, endUtf16: 4, message: 'syntax error at end of input', severity: 'error' },
        {
          startUtf16: 10,
          endUtf16: 24,
          message: 'This statement can drop data or change every row. Run asks you to confirm it.',
          severity: 'warning'
        },
        {
          startUtf16: 0,
          endUtf16: 4,
          message: 'COPY does not run in Monghoul.',
          severity: 'warning'
        }
      ]);
      c.dispose();
    }));

  it('the analysis keeps its statements; Run says what the caret or the selection takes', async () => {
    const statement = (startUtf16: number, endUtf16: number) => ({
      startUtf16,
      endUtf16,
      command: 'SELECT',
      statementClass: 'read' as const,
      allowed: true,
      requiresDestructiveReview: false
    });
    const { api, statementLists, editor, c } = setup({
      analyze: async (text) => ({
        ...emptyAnalysis(),
        statements: text.includes(';') ? [statement(0, 8), statement(10, 18)] : [statement(0, 8)]
      })
    });
    await settle();
    expect(api.toolbar.runLabel.peek()).toBe('Run');
    api.onTextChange('SELECT 1; SELECT 2');
    await afterAnalysis();
    expect(statementLists.at(-1)).toEqual([
      { startUtf16: 0, endUtf16: 8, allowed: true, semicolon: true, write: false },
      { startUtf16: 10, endUtf16: 18, allowed: true, semicolon: false, write: false }
    ]);
    editor.move({ selectionStart: 12, selectionEnd: 12, cursorOffset: 12 });
    expect(api.toolbar.runLabel.peek()).toBe('Run statement');
    editor.move({ selectionStart: 10, selectionEnd: 14, cursorOffset: 14 });
    expect(api.toolbar.runLabel.peek()).toBe('Run selection');
    expect(api.hasSelection.peek()).toBe(true);
    // One statement again: the common word.
    editor.move({ selectionStart: 3, selectionEnd: 3, cursorOffset: 3 });
    api.onTextChange('SELECT 1');
    await afterAnalysis();
    expect(api.toolbar.runLabel.peek()).toBe('Run');
    c.dispose();
  });

  it('a parse error while typing keeps the words; a margin button runs its range', async () => {
    const statement = (startUtf16: number, endUtf16: number) => ({
      startUtf16,
      endUtf16,
      command: 'SELECT',
      statementClass: 'read' as const,
      allowed: true,
      requiresDestructiveReview: false
    });
    const { api, editor, executed, c } = setup({
      analyze: async (text) => ({
        ...emptyAnalysis(),
        statements: text.endsWith('(') ? [] : [statement(0, 8), statement(10, 18)]
      })
    });
    await settle();
    api.onTextChange('SELECT 1; SELECT 2');
    await afterAnalysis();
    editor.move({ selectionStart: 12, selectionEnd: 12, cursorOffset: 12 });
    expect(api.toolbar.runLabel.peek()).toBe('Run statement');
    // A half-typed text that does not parse: no flicker back to Run.
    api.onTextChange('SELECT 1; SELECT 2; SELECT (');
    await afterAnalysis();
    expect(api.toolbar.runLabel.peek()).toBe('Run statement');
    api.runRange(10, 18);
    await settle();
    expect(executed.at(-1)).toMatchObject({
      selectionStart: 10,
      selectionEnd: 18,
      cursorOffset: 10
    });
    c.dispose();
  });

  it('a failed analysis keeps no statements', async () => {
    const { api, statementLists, c } = setup({
      analyze: async () => {
        throw new Error('no parser');
      }
    });
    await settle();
    api.onTextChange('SELECT 1; SELECT 2');
    await afterAnalysis();
    expect(statementLists.at(-1)).toBeNull();
    expect(api.toolbar.runLabel.peek()).toBe('Run');
    c.dispose();
  });

  it('an answer for older text does not replace the markers of newer text', async () => {
    let releaseOld: () => void = () => {};
    const oldGate = new Promise<void>((resolve) => (releaseOld = resolve));
    const { api, markers, c } = setup({
      analyze: async (text) => {
        if (text === 'SELECT 1') await oldGate;
        return {
          ...emptyAnalysis(),
          diagnostics: [{ message: `for ${text}`, startUtf16: 0, endUtf16: 1 }]
        };
      }
    });
    await settle();
    // The first analysis (the record's text) waits; the user types meanwhile.
    await afterAnalysis();
    api.onTextChange('SELECT 2');
    await afterAnalysis();
    releaseOld();
    await settle();
    expect(markers.map((m) => m[0]?.message)).toEqual(['for SELECT 2']);
    c.dispose();
  });

  it('a late analysis after the dispose sets no markers', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { markers, c } = setup({
      analyze: async () => {
        await gate;
        return emptyAnalysis();
      }
    });
    await afterAnalysis();
    c.dispose();
    release();
    await settle();
    expect(markers).toEqual([]);
  });

  it('a result of the current request is current; an edit makes it the previous one', async () => {
    const { api, stored, c } = setup();
    stored.result = result({ requestRevision: 1 });
    // The record cache outlives a case: read the record again.
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.outcome.peek().kind).toBe('success');
    expect(api.previous.peek()).toBe(false);
    api.onTextChange('SELECT 2');
    expect(api.previous.peek()).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, REQUEST_SAVE_DEBOUNCE_MS + 20));
    await settle();
    // Saved: the tab's revision is above the result's.
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.previous.peek()).toBe(true);
    c.dispose();
  });

  it("a script's summary asks no edit facts, and a plain read does", async () => {
    const { deps, stored, c } = setup();
    const editState = vi.fn(async () => ({ editable: false, refusal: 'not-a-table' }));
    (deps.trpc as unknown as Record<string, unknown>)['providerMutations'] = {
      editState: { query: editState },
      setPending: { mutate: async () => {} }
    };
    const table = {
      kind: 'tabular' as const,
      columns: [],
      rows: [],
      completeness: {
        rowsComplete: true,
        valuesComplete: true,
        reason: 'complete' as const,
        continuation: null,
        rerunRequired: false
      }
    };
    stored.result = result({ payload: table, script: { steps: [], results: [] } });
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(editState).not.toHaveBeenCalled();
    stored.result = result({ operationId: 'op-2', payload: table });
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(editState).toHaveBeenCalled();
    c.dispose();
  });

  it("the grid shows a script's kept grid; Retry of a script runs it as a script", async () => {
    const { api, deps, stored, c } = setup();
    const scripts: Array<Record<string, unknown>> = [];
    (deps.trpc.providerTabs as unknown as Record<string, unknown>)['executeScript'] = {
      mutate: async (vars: Record<string, unknown>) => {
        scripts.push(vars);
        return {
          operationId: vars['operationId'],
          status: 'success',
          result: {},
          statement: { sourceStartUtf16: 0, sourceEndUtf16: 8, prefixUtf16: 0 }
        };
      }
    };
    const column = (name: string): SqlColumn => ({
      id: name,
      ordinal: 0,
      name,
      typeOid: 25,
      typeName: 'text',
      format: 'postgres-text',
      category: 'text'
    });
    const table = (name: string) => ({
      kind: 'tabular' as const,
      columns: [column(name)],
      rows: [['v']],
      completeness: {
        rowsComplete: true,
        valuesComplete: true,
        reason: 'complete' as const,
        continuation: null,
        rerunRequired: false
      }
    });
    stored.result = result({
      payload: table('statement'),
      statement: { sourceStartUtf16: 0, sourceEndUtf16: 8 },
      script: {
        steps: [
          {
            index: 0,
            sourceStartUtf16: 0,
            sourceEndUtf16: 8,
            command: 'SELECT',
            status: 'success',
            executionTimeMs: 1,
            rowCount: 1,
            result: 0
          }
        ],
        results: [result({ operationId: 'op-kept', payload: table('kept') })]
      }
    });
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.script.activeTab.peek()).toBe('result:0');
    expect(api.grid.displayColumns.peek().map((col) => col.name)).toEqual(['kept']);
    api.script.selectTab('statements');
    expect(api.grid.displayColumns.peek().map((col) => col.name)).toEqual(['statement']);
    api.retry();
    await settle();
    expect(scripts).toEqual([
      expect.objectContaining({ selectionStart: 0, selectionEnd: 8, onError: 'stop' })
    ]);
    c.dispose();
  });

  it('the error link selects the place in an unchanged draft, and shows the executed text in an edited one', async () => {
    let n = 0;
    vi.spyOn(crypto, 'randomUUID').mockImplementation(
      () => `00000000-0000-4000-8000-00000000000${++n}` as never
    );
    const { api, stored, reveals, c } = setup();
    stored.request = request('SELECT 1; SELEC 2');
    await tabGetQuery.invalidate('t1');
    await settle();
    api.run();
    await settle();
    // The run's result, with its error 6 units into `SELEC 2` (the answer's place is 10..17).
    stored.result = result({
      operationId: '00000000-0000-4000-8000-000000000001',
      status: 'error',
      error: { code: 'QUERY_SYNTAX', message: 'syntax error', retryable: false, position: 6 }
    });
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.errorLink.peek()).toEqual({ kind: 'source', offset: 16 });
    expect(api.goToError()).toBe(true);
    expect(reveals).toEqual([[16, 16]]);

    api.onTextChange('SELECT 1; SELECT 2');
    expect(api.errorLink.peek()).toEqual({
      kind: 'executed',
      text: 'SELEC 2',
      position: 6
    });
    expect(api.goToError()).toBe(false);
    vi.restoreAllMocks();
    c.dispose();
  });

  it('an error of another run than the one this window placed has no link', async () => {
    const { api, stored, c } = setup();
    await tabGetQuery.invalidate('t1');
    await settle();
    api.run();
    await settle();
    // Another window's run of the tab answered later: its result is the tab's now.
    stored.result = result({
      operationId: 'op-from-another-window',
      status: 'error',
      error: { code: 'QUERY_SYNTAX', message: 'syntax error', retryable: false, position: 2 }
    });
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.outcome.peek().kind).toBe('error');
    expect(api.errorLink.peek()).toBeNull();
    c.dispose();
  });

  it('Stop of a run the tab knows only by its stored mark stops that run', async () => {
    const { api, stopped, c } = setup({
      recordPatch: {
        execution: { operationId: 'op-marked', startedAt: '2026-10-21T20:00:00.000Z' }
      }
    });
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.phase.peek()).toBe('running');
    api.stop();
    await settle();
    expect(stopped).toEqual(['op-marked']);
    c.dispose();
  });

  it('an error of a run this window did not send has no link', async () => {
    const { api, stored, c } = setup();
    stored.result = result({
      status: 'error',
      error: { code: 'QUERY_SYNTAX', message: 'syntax error', retryable: false, position: 2 }
    });
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.outcome.peek().kind).toBe('error');
    expect(api.errorLink.peek()).toBeNull();
    c.dispose();
  });
});

const BROWSED = {
  version: 1,
  providerId: 'postgresql',
  kind: 'table',
  database: 'shop',
  schema: 'sales',
  name: 'orders'
} as const;

describe('SQL completion of a draft', () => {
  const labels = (source: SqlCompletionSource | undefined, kind: string) =>
    (source?.entries ?? []).filter((entry) => entry.kind === kind).map((entry) => entry.insertText);

  it('offers the readable columns of the Browse relation, the relations of the schema and the schemas', async () => {
    const { completions, c } = setup({
      recordPatch: { originResource: BROWSED, request: request('SELECT 1', { schema: 'sales' }) }
    });
    await tabGetQuery.invalidate('t1');
    await settle();
    const source = completions.at(-1);
    expect(labels(source, 'column')).toEqual(['id', '"Total Due"', 'customer_id', 'state']);
    expect(labels(source, 'relation')).toEqual(['orders', '"Order Lines"']);
    expect(labels(source, 'schema')).toEqual(['public', 'sales']);
    expect(labels(source, 'keyword')).toContain('SELECT');
    expect(source?.incomplete).toBe(false);
    c.dispose();
  });

  it('the default search path offers the relations of public; a listing with more rows marks the list', async () => {
    const { completions, c } = setup({ moreRelations: true });
    await tabGetQuery.invalidate('t1');
    await settle();
    const source = completions.at(-1);
    expect(labels(source, 'relation')).toEqual(['accounts']);
    expect(labels(source, 'column')).toEqual([]);
    expect(source?.incomplete).toBe(true);
    c.dispose();
  });

  it('typing 50 characters reads nothing from the catalog', async () => {
    const { api, catalogReads, c } = setup({
      recordPatch: { originResource: BROWSED, request: request('SELECT 1', { schema: 'sales' }) }
    });
    await tabGetQuery.invalidate('t1');
    await settle();
    const before = catalogReads.length;
    let text = 'SELECT 1';
    for (let i = 0; i < 50; i++) {
      text += 'x';
      api.onTextChange(text);
    }
    await new Promise((resolve) => setTimeout(resolve, ANALYSIS_DEBOUNCE_MS + 20));
    await settle();
    expect(catalogReads.length).toBe(before);
    c.dispose();
  });

  it('a Browse relation of another database offers no columns', async () => {
    const { completions, c } = setup({
      recordPatch: { originResource: { ...BROWSED, database: 'archive' } }
    });
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(labels(completions.at(-1), 'column')).toEqual([]);
    c.dispose();
  });

  /** The loader reads the server after a pause in the asks. */
  const pause = async () => {
    await new Promise((resolve) => setTimeout(resolve, LOAD_DELAY_MS + 20));
    await settle();
  };

  it('the loader describes a named relation once and gives its facts', async () => {
    const { completions, described, c } = setup({
      recordPatch: { request: request('SELECT 1', { schema: 'sales' }) }
    });
    await tabGetQuery.invalidate('t1');
    await settle();
    const source = completions.at(-1) as SqlCompletionSource;
    expect(source.columnsOf?.({ name: 'orders' })).toBeUndefined();
    source.load?.([{ name: 'orders' }, { schema: 'sales', name: 'orders' }]);
    source.load?.([{ name: 'orders' }]);
    await pause();
    expect(described).toEqual(['sales.orders:table']);
    expect(source.columnsOf?.({ schema: 'sales', name: 'orders' })).toEqual([
      { name: 'id', type: 'bigint', primaryKey: true, notNull: true },
      { name: 'Total Due', type: 'numeric', notNull: true },
      { name: 'customer_id', type: 'bigint', foreignKey: true, comment: 'Who placed it.' },
      { name: 'state', type: 'sales.state', values: ['open', 'closed'] }
    ]);
    // A write's lists also take the column the role writes but may not read.
    expect(
      source.writeColumnsOf?.({ schema: 'sales', name: 'orders' })?.map((column) => column.name)
    ).toEqual(['id', 'pin', 'Total Due', 'customer_id', 'state']);
    expect(source.writeColumnsOf?.({ name: 'orders' })?.[1]).toEqual({
      name: 'pin',
      type: 'text',
      canUpdate: false,
      canSelect: false
    });
    // The relation's comment, for the hover; a relation with none gives none.
    expect(source.commentOf?.({ name: 'orders' })).toBe('Placed orders.');
    expect(source.commentOf?.({ name: 'customers' })).toBeUndefined();
    source.load?.([{ name: 'orders' }]);
    await pause();
    expect(described).toHaveLength(1);
    c.dispose();
  });

  it('linksOf gives a relation its keys, and the keys of other loaded relations to it', async () => {
    const { completions, c } = setup({
      moreRelations: true,
      recordPatch: { request: request('SELECT 1', { schema: 'sales' }) }
    });
    await tabGetQuery.invalidate('t1');
    await settle();
    const source = completions.at(-1) as SqlCompletionSource;
    expect(source.linksOf?.({ name: 'orders' })).toBeUndefined();
    source.load?.([{ name: 'orders' }, { name: 'customers' }]);
    await pause();
    // The mock's key: customer_id to sales.customers (id).
    const key = {
      columns: ['customer_id'],
      other: { schema: 'sales', name: 'customers' },
      otherColumns: ['id'],
      kind: 'foreign-key',
      name: 'fk'
    };
    expect(source.linksOf?.({ name: 'orders' })).toEqual([key]);
    expect(source.linksOf?.({ name: 'customers' })).toEqual([
      key,
      {
        columns: ['id'],
        other: { schema: 'sales', name: 'orders' },
        otherColumns: ['customer_id'],
        kind: 'foreign-key',
        name: 'fk'
      }
    ]);
    expect(source.resolve?.({ name: 'orders' })).toEqual({ schema: 'sales', name: 'orders' });
    c.dispose();
  });

  it('the saved map adds its lines both ways, likely marked, a repeated key left out', async () => {
    const { completions, mapReads, c } = setup({
      moreRelations: true,
      mapHints: [
        {
          id: 'a',
          source: { collection: 'sales.orders', path: 'customer_id', columns: ['customer_id'] },
          target: { collection: 'sales.customers', path: 'id', columns: ['id'] },
          shown: 'verified'
        },
        {
          id: 'b',
          source: { collection: 'sales.payments', path: 'order_ref' },
          target: { collection: 'sales.orders', path: 'id' },
          shown: 'likely'
        }
      ],
      recordPatch: { request: request('SELECT 1', { schema: 'sales' }) }
    });
    await tabGetQuery.invalidate('t1');
    await settle();
    const source = completions.at(-1) as SqlCompletionSource;
    source.load?.([{ name: 'orders' }]);
    await pause();
    expect(mapReads.length).toBeGreaterThan(0);
    expect(mapReads.every((read) => read === 'savedOnly')).toBe(true);
    expect(source.linksOf?.({ name: 'orders' })).toEqual([
      {
        columns: ['customer_id'],
        other: { schema: 'sales', name: 'customers' },
        otherColumns: ['id'],
        kind: 'foreign-key',
        name: 'fk'
      },
      {
        columns: ['id'],
        other: { schema: 'sales', name: 'payments' },
        otherColumns: ['order_ref'],
        kind: 'likely'
      }
    ]);
    c.dispose();
  });

  it('a run of asks reads nothing until a pause; a complete listing without the name describes nothing', () =>
    onFakeClock(async (advance) => {
      const { completions, described, catalogReads, c } = setup({
        recordPatch: { request: request('SELECT 1', { schema: 'sales' }) }
      });
      await tabGetQuery.invalidate('t1');
      await advance(0);
      const source = completions.at(-1) as SqlCompletionSource;
      const before = catalogReads.length;
      // Fifty keystrokes, each asking for the half-typed name.
      for (let i = 1; i <= 50; i++) source.load?.([{ name: 'audit'.slice(0, (i % 5) + 1) }]);
      await advance(0);
      expect(catalogReads.length).toBe(before);
      await advance(LOAD_DELAY_MS);
      // The cached listing of `sales` is complete: none of the names is there, so no describe.
      expect(described).toEqual([]);
      expect(source.columnsOf?.({ name: 'audit' })).toEqual([]);
      c.dispose();
    }));

  it('with a listing of more pages, a name it lacks is described as each kind; none answers, no columns, asked once', async () => {
    const { completions, described, c } = setup({
      moreRelations: true,
      recordPatch: { request: request('SELECT 1', { schema: 'sales' }) }
    });
    await tabGetQuery.invalidate('t1');
    await settle();
    const source = completions.at(-1) as SqlCompletionSource;
    source.load?.([{ name: 'audit' }, { name: 'missing' }]);
    await pause();
    expect(described.filter((entry) => entry.startsWith('sales.audit'))).toEqual([
      'sales.audit:table',
      'sales.audit:view'
    ]);
    expect(described.filter((entry) => entry.startsWith('sales.missing'))).toEqual([
      'sales.missing:table',
      'sales.missing:view',
      'sales.missing:materialized-view',
      'sales.missing:foreign-table'
    ]);
    expect(source.columnsOf?.({ name: 'audit' })?.map((column) => column.name)).toEqual([
      'id',
      'Total Due',
      'customer_id',
      'state'
    ]);
    expect(source.columnsOf?.({ name: 'missing' })).toEqual([]);
    source.load?.([{ name: 'missing' }]);
    await pause();
    expect(described).toHaveLength(6);
    c.dispose();
  });

  it('one round describes at most 8 relations; the schema listing loads for relationsIn', async () => {
    const { completions, described, c } = setup({
      moreRelations: true,
      recordPatch: { request: request('SELECT 1', { schema: 'sales' }) }
    });
    await tabGetQuery.invalidate('t1');
    await settle();
    const source = completions.at(-1) as SqlCompletionSource;
    source.load?.(
      Array.from({ length: 10 }, (_, i) => ({ schema: 'public', name: `t${i}` })),
      ['public']
    );
    await pause();
    expect(new Set(described.map((entry) => entry.split(':')[0])).size).toBe(8);
    expect(source.relationsIn?.('public')?.[0]).toEqual({ name: 'accounts', detail: 'table' });
    expect(source.relationsIn?.('sales')).toBeUndefined();
    c.dispose();
  });

  it('a failed describe is read again at the next ask; a write on the connection drops the answers', async () => {
    const { completions, described, events, c } = setup({
      describeFailures: 1,
      recordPatch: { request: request('SELECT 1', { schema: 'sales' }) }
    });
    await tabGetQuery.invalidate('t1');
    await settle();
    const source = completions.at(-1) as SqlCompletionSource;
    source.load?.([{ name: 'orders' }]);
    await pause();
    expect(described).toEqual(['sales.orders:table']);
    expect(source.columnsOf?.({ name: 'orders' })).toBeUndefined();
    source.load?.([{ name: 'orders' }]);
    await pause();
    expect(source.columnsOf?.({ name: 'orders' })).toHaveLength(4);
    // Another connection's write changes nothing here; this one's drops the answers.
    events.providerDataChanged.emit({ connectionId: 'other', database: 'shop', operationId: 'o1' });
    expect(source.columnsOf?.({ name: 'orders' })).toHaveLength(4);
    expect(source.commentOf?.({ name: 'orders' })).toBe('Placed orders.');
    events.providerDataChanged.emit({ connectionId: 'pg1', database: 'shop', operationId: 'o2' });
    expect(source.columnsOf?.({ name: 'orders' })).toBeUndefined();
    // A COMMENT ON is a write too: the comment goes with the columns.
    expect(source.commentOf?.({ name: 'orders' })).toBeUndefined();
    c.dispose();
  });

  it('a catalog change drops the missing names; a listing read before it is not kept', async () => {
    let open: () => void = () => {};
    const publicGate = new Promise<void>((resolve) => (open = resolve));
    const { completions, events, c } = setup({
      publicGate,
      recordPatch: { request: request('SELECT 1', { schema: 'sales' }) }
    });
    await tabGetQuery.invalidate('t1');
    await settle();
    const source = completions.at(-1) as SqlCompletionSource;
    // A name the complete sales listing lacks is missing until the catalog changes.
    source.load?.([{ name: 'fresh' }]);
    await pause();
    expect(source.columnsOf?.({ name: 'fresh' })).toEqual([]);
    events.sqlCatalogChanged.emit({ connectionId: 'pg1' });
    expect(source.columnsOf?.({ name: 'fresh' })).toBeUndefined();
    // A listing of staging is on its way when the catalog changes: its answer is not kept.
    source.load?.([{ schema: 'staging', name: 'fresh' }]);
    await pause();
    events.sqlCatalogChanged.emit({ connectionId: 'pg1' });
    open();
    await settle();
    expect(source.columnsOf?.({ schema: 'staging', name: 'fresh' })).toBeUndefined();
    c.dispose();
  });

  it('a context change while a listing waits starts no describe on the old one', async () => {
    let open: () => void = () => {};
    const publicGate = new Promise<void>((resolve) => (open = resolve));
    const { api, completions, described, c } = setup({
      publicGate,
      recordPatch: { request: request('SELECT 1', { schema: 'sales' }) }
    });
    await tabGetQuery.invalidate('t1');
    await settle();
    const source = completions.at(-1) as SqlCompletionSource;
    source.load?.([{ schema: 'staging', name: 'accounts' }]);
    await pause();
    // The staging listing waits; the draft moves to another database, and the editor asks again.
    api.setDatabase('archive');
    await settle();
    source.columnsOf?.({ name: 'accounts' });
    open();
    await settle();
    expect(described).not.toContain('staging.accounts:table');
    c.dispose();
  });

  it('a schema change offers none of the old schema while the new listing loads', async () => {
    let open: () => void = () => {};
    const publicGate = new Promise<void>((resolve) => (open = resolve));
    const { api, completions, c } = setup({
      publicGate,
      recordPatch: { request: request('SELECT 1', { schema: 'sales' }) }
    });
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(labels(completions.at(-1), 'relation')).toEqual(['orders', '"Order Lines"']);
    api.setSchema('staging');
    await settle();
    expect(labels(completions.at(-1), 'relation')).toEqual([]);
    open();
    await settle();
    expect(labels(completions.at(-1), 'relation')).toEqual(['accounts']);
    c.dispose();
  });
});

const COLUMNS: SqlColumn[] = [
  {
    id: 'c0',
    ordinal: 0,
    name: 'id',
    typeOid: 20,
    typeName: 'int8',
    format: 'postgres-text',
    category: 'integer'
  },
  {
    id: 'c1',
    ordinal: 1,
    name: 'id',
    typeOid: 25,
    typeName: 'text',
    format: 'postgres-text',
    category: 'text'
  }
];

/** A read of `count` rows: ids 1..count, the text `r<n>`; the cap stops it when `capped`. */
const read = (count: number, capped = false, patch: Partial<SqlResult> = {}) =>
  result({
    payload: {
      kind: 'tabular',
      columns: COLUMNS,
      rows: Array.from({ length: count }, (_, i) => [String(i + 1), `r${i + 1}`]),
      completeness: {
        rowsComplete: !capped,
        valuesComplete: true,
        reason: capped ? 'row-limit' : 'complete',
        continuation: null,
        rerunRequired: false
      }
    },
    ...patch
  });

describe('the result grid of a draft', () => {
  it('pages the loaded rows by the tab page size; the sort resets the page; the search dims; no SQL runs', async () => {
    const { api, stored, executed, c } = setup();
    stored.result = read(250);
    await tabGetQuery.invalidate('t1');
    await settle();
    const { grid } = api;
    expect(grid.pageCount.peek()).toBe(3);
    expect(grid.pageIndexes.peek()).toHaveLength(100);
    grid.setPage(3);
    expect(grid.pageIndexes.peek()[0]).toBe(200);
    grid.toggleSort('c0');
    expect(grid.page.peek()).toBe(1);
    grid.toggleSort('c0');
    expect(grid.sort.peek()).toEqual({ columnId: 'c0', direction: 'desc' });
    expect(grid.pageIndexes.peek()[0]).toBe(249);
    grid.toggleSort('c0');
    expect(grid.sort.peek()).toBeNull();
    grid.setSearch('r25');
    expect(grid.matchCount.peek()).toBe(2);
    // The search hides no row: page 1 still holds 100, all but row 25 dimmed.
    expect(grid.pageIndexes.peek()).toHaveLength(100);
    expect(grid.dimmed.peek()?.size).toBe(248);
    expect(grid.dimmed.peek()?.has(24)).toBe(false);
    expect([...grid.pageMatches.peek().entries()]).toEqual([[24, new Set([1])]]);
    // The next page with a match is page 3 (r250), then page 1 again.
    expect(grid.findPageWithMatch(1, 'next')).toBe(3);
    expect(grid.findPageWithMatch(3, 'next')).toBe(1);
    expect(grid.findPageWithMatch(1, 'prev')).toBe(3);
    expect(executed).toEqual([]);
    c.dispose();
  });

  it('a page change by hand clears the search and the selection; a move to a match keeps the search', async () => {
    const { api, stored, c } = setup();
    stored.result = read(250);
    await tabGetQuery.invalidate('t1');
    await settle();
    const { grid } = api;
    grid.setSearch('r25');
    grid.selectRow(3);
    grid.setPage(3, { searchNav: true });
    expect(grid.search.peek()).toBe('r25');
    expect(grid.selectionCount.peek()).toBe(0);
    grid.selectRow(205);
    grid.setPage(2);
    expect(grid.search.peek()).toBe('');
    expect(grid.selectionCount.peek()).toBe(0);
    // A sort clears the search too: other rows are now at the marked places.
    grid.setSearch('r25');
    grid.toggleSort('c0');
    expect(grid.search.peek()).toBe('');
    grid.toggleSort('c0');
    grid.toggleSort('c0');
    // A key waits 250 ms before it searches (MongoDB's debounce); an empty input does not.
    grid.setSearchInput('r2');
    expect(grid.search.peek()).toBe('');
    grid.commitSearch('r2');
    expect(grid.search.peek()).toBe('r2');
    // A page size clears the search too.
    grid.setSearch('r2');
    grid.setPageSize(50);
    expect(grid.search.peek()).toBe('');
    grid.setPageSize(100);
    // The marks go by the shown column order: a pinned `c1` is the first column.
    grid.togglePin('c1');
    grid.setSearch('r25');
    expect([...grid.pageMatches.peek().entries()]).toEqual([[24, new Set([0])]]);
    grid.togglePin('c1');
    // r24 (page 1) and r240-r249 (page 3): from page 2, next is 3 and previous is 1.
    grid.setSearch('r24');
    expect(grid.findPageWithMatch(2, 'next')).toBe(3);
    expect(grid.findPageWithMatch(2, 'prev')).toBe(1);
    // The find bar: an empty input clears at once; a close clears it.
    grid.toggleSearch();
    expect(grid.showSearch.peek()).toBe(true);
    grid.setSearch('r1');
    grid.setSearchInput('');
    expect(grid.search.peek()).toBe('');
    grid.setSearch('r1');
    grid.toggleSearch();
    expect(grid.showSearch.peek()).toBe(false);
    expect(grid.search.peek()).toBe('');
    c.dispose();
  });

  it('a header drag saves the column order of this signature; Fit Column Width measures in the view', async () => {
    const { api, stored, views, c } = setup();
    stored.result = read(3);
    await tabGetQuery.invalidate('t1');
    await settle();
    const { grid } = api;
    grid.setColumnOrder(['c1', 'c0']);
    expect(grid.displayColumns.peek().map((column) => column.id)).toEqual(['c1', 'c0']);
    await settle();
    expect((views.at(-1)!['table'] as { columnOrder: string[] }).columnOrder).toEqual(['c1', 'c0']);
    // An order of other columns is not applied.
    grid.setColumnOrder(['c1', 'c9']);
    expect(grid.displayColumns.peek().map((column) => column.id)).toEqual(['c1', 'c0']);
    // The view measures the drawn text; without a measure the text estimate fits.
    const fitted: string[] = [];
    grid.setViewFit((id) => {
      fitted.push(id);
      return true;
    });
    grid.fitColumn('c0');
    expect(fitted).toEqual(['c0']);
    expect(grid.widths.peek()['c0']).toBeUndefined();
    grid.setViewFit(() => false);
    grid.fitColumn('c0');
    expect(grid.widths.peek()['c0']).toBe(60);
    c.dispose();
  });

  it('the inspector names the row by the number the grid shows; the current tab takes the commands', async () => {
    const { api, stored, opened, c } = setup();
    stored.result = read(3);
    await tabGetQuery.invalidate('t1');
    await settle();
    const { grid } = api;
    grid.toggleSort('c0');
    grid.toggleSort('c0');
    // Descending: the third loaded row is the first shown.
    grid.inspect(2, 'c1');
    expect(opened.at(-1)?.props).toMatchObject({ cell: 'r3', rowNumber: 1 });
    expect(api.isCurrentTab.peek()).toBe(true);
    c.dispose();
    const other = setup({ currentTab: 't2' });
    await settle();
    expect(other.api.isCurrentTab.peek()).toBe(false);
    other.c.dispose();
    // A detached window's tab is its current tab, whatever the main window shows.
    const detached = setup({ currentTab: 't2', detachedTabId: 't1' });
    await settle();
    expect(detached.api.isCurrentTab.peek()).toBe(true);
    detached.c.dispose();
  });

  it('widths save with the column signature; widths of another signature are not applied', async () => {
    const { api, stored, views, c } = setup({
      recordPatch: {
        table: {
          columnOrder: [],
          columnWidths: { c0: 300 },
          pinnedColumns: [],
          pageSize: 100,
          columnSignature: '0000000000000000'
        }
      }
    });
    stored.result = read(3);
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.grid.widths.peek()).toEqual({});
    api.grid.resizeColumn('c1', 222.4);
    expect(api.grid.widths.peek()).toEqual({ c1: 222 });
    expect(views).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 520));
    expect(views).toEqual([
      {
        table: {
          columnOrder: [],
          columnWidths: { c1: 222 },
          pinnedColumns: [],
          pageSize: 100,
          columnSignature: columnSignatureKey(COLUMNS)
        }
      }
    ]);
    c.dispose();
  });

  it('a view the settings hide gives way to the first one left, for the toast and the chart', async () => {
    const chartHidden = setup({
      hiddenFeatures: ['result.view.chart'],
      recordPatch: { view: 'chart' }
    });
    chartHidden.stored.result = read(3);
    await tabGetQuery.invalidate('t1');
    await settle();
    // The result shows the grid: the chart's controller is not built, and an apply's outcome
    // line is in sight.
    expect(chartHidden.api.view.peek()).toBe('chart');
    expect(chartHidden.api.shownView.peek()).toBe('table');
    expect(chartHidden.api.chart.view.items.peek()).toHaveLength(0);
    chartHidden.c.dispose();
    // With Table hidden the result shows the JSON view, so the outcome needs its toast.
    const tableHidden = setup({ hiddenFeatures: ['result.view.table'] });
    tableHidden.stored.result = read(3);
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(tableHidden.api.shownView.peek()).toBe('raw');
    tableHidden.c.dispose();
  });

  it('the page size and the view save at once', async () => {
    const { api, stored, views, c } = setup();
    stored.result = read(3);
    await tabGetQuery.invalidate('t1');
    await settle();
    api.grid.setPageSize(500);
    api.grid.setView('raw');
    api.grid.setView('table');
    await settle();
    expect(views).toEqual([
      {
        table: {
          columnOrder: [],
          columnWidths: {},
          pinnedColumns: [],
          pageSize: 500,
          columnSignature: columnSignatureKey(COLUMNS)
        }
      },
      { view: 'raw' }
    ]);
    c.dispose();
  });

  it('Rows per fetch keeps the cap and reads the window again; Next rows reads the next window', async () => {
    let n = 0;
    vi.spyOn(crypto, 'randomUUID').mockImplementation(
      () => `00000000-0000-4000-8000-00000000000${++n}` as never
    );
    const { api, stored, executed, views, c } = setup();
    stored.request = request('SELECT 1; SELECT 2');
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.grid.pager.peek()).toBeNull();
    api.run();
    await settle();
    stored.result = read(1000, true, { operationId: '00000000-0000-4000-8000-000000000001' });
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.grid.pager.peek()).toMatchObject({
      rowOffset: 0,
      rows: 1000,
      hasPrevious: false,
      hasNext: true,
      nextOffset: 1000
    });
    // A size that is not offered runs nothing, and the first window has no Previous rows.
    api.grid.setRowsPerFetch(2000);
    api.grid.previousRows();
    await settle();
    expect(executed).toHaveLength(1);
    api.grid.setRowsPerFetch(5000);
    await settle();
    expect(views).toContainEqual({ resultLimit: 5000 });
    // The answer placed the statement at 10..17 (the fake route's answer); the window's start.
    expect(executed[1]).toMatchObject({
      selectionStart: 10,
      selectionEnd: 17,
      cursorOffset: 10,
      resultLimit: 5000
    });
    expect(executed[1]).not.toHaveProperty('rowOffset');
    // The bar shows the choice before the save comes back.
    expect(api.grid.rowsPerFetch.peek()).toBe(5000);
    // That run's result shows; Next rows reads the window after it, with the choice.
    stored.result = read(1000, true, { operationId: '00000000-0000-4000-8000-000000000002' });
    await tabGetQuery.invalidate('t1');
    await settle();
    api.grid.nextRows();
    await settle();
    expect(executed[2]).toMatchObject({ resultLimit: 5000, rowOffset: 1000 });
    // An edited draft offers no window of its old result.
    api.onTextChange('SELECT 3');
    expect(api.grid.pager.peek()).toBeNull();
    vi.restoreAllMocks();
    c.dispose();
  });

  it('Previous rows reads only the rows before the window; the choice stays 10,000', async () => {
    const { api, stored, executed, views, c } = setup({ recordPatch: { resultLimit: 10_000 } });
    stored.request = request('SELECT 1; SELECT 2');
    const place = {
      requestRevision: stored.revision,
      statement: { sourceStartUtf16: 10, sourceEndUtf16: 18 }
    };
    // Rows 3,001 on, after a Rows per fetch of 10,000.
    stored.result = read(1000, true, {
      operationId: 'op-w2',
      rowOffset: 3000,
      resultLimit: 10_000,
      ...place
    });
    await tabGetQuery.invalidate('t1');
    await settle();
    api.grid.previousRows();
    await settle();
    // Rows 1 to 3,000: the first window has no offset, and the tab's choice is not saved again.
    expect(executed[0]).toMatchObject({ resultLimit: 3000 });
    expect(executed[0]).not.toHaveProperty('rowOffset');
    expect(views).toEqual([]);
    // That short window shows: the bar keeps 10,000, and Next rows reads 10,000 again.
    stored.result = read(3000, true, { operationId: 'op-w1', resultLimit: 3000, ...place });
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.grid.rowsPerFetch.peek()).toBe(10_000);
    expect(api.grid.pager.peek()).toMatchObject({ rowOffset: 0, rows: 3000, hasNext: true });
    api.grid.nextRows();
    await settle();
    expect(executed[1]).toMatchObject({ resultLimit: 10_000, rowOffset: 3000 });
    c.dispose();
  });

  describe('the focus after a window read (keyboard)', () => {
    /** A middle window, so Previous rows and Next rows are both on; the read waits on a gate. */
    async function middleWindow(options: { currentTab?: string } = {}) {
      let open: () => void = () => {};
      const gate = new Promise<void>((resolve) => (open = resolve));
      const made = setup({ executeGate: gate, ...options });
      made.stored.request = request('SELECT 1; SELECT 2');
      made.stored.result = read(1000, true, {
        operationId: 'op-mid',
        rowOffset: 3000,
        requestRevision: made.stored.revision,
        statement: { sourceStartUtf16: 10, sourceEndUtf16: 18 }
      });
      await tabGetQuery.invalidate('t1');
      await settle();
      return { ...made, open };
    }

    it.each([
      ['next', (api: ProviderQueryApi) => api.grid.nextRows()],
      ['previous', (api: ProviderQueryApi) => api.grid.previousRows()],
      ['rowsPerFetch', (api: ProviderQueryApi) => api.grid.setRowsPerFetch(5000)]
    ] as const)('hands the %s control back once, after its read has ended', async (target, act) => {
      const { api, open, c } = await middleWindow();
      expect(api.grid.windowFocus.take()).toBeNull();
      act(api);
      await settle();
      // The read is on: the bar is gone, so nothing may take the focus yet.
      expect(api.phase.peek()).toBe('running');
      expect(api.grid.windowFocus.take()).toBeNull();
      open();
      await settle();
      expect(api.phase.peek()).toBe('idle');
      expect(api.grid.windowFocus.take()).toBe(target);
      // Used: a second mount of the bar has nothing to restore.
      expect(api.grid.windowFocus.take()).toBeNull();
      c.dispose();
    });

    it('keeps no intent when the read ends on a tab that is not the current one', async () => {
      const { api, open, c } = await middleWindow({ currentTab: 'other' });
      api.grid.nextRows();
      await settle();
      open();
      await settle();
      expect(api.phase.peek()).toBe('idle');
      expect(api.grid.windowFocus.take()).toBeNull();
      c.dispose();
    });

    it('drops the intent when a run of another kind starts before the bar used it', async () => {
      const { api, open, c } = await middleWindow();
      api.grid.nextRows();
      await settle();
      open();
      await settle();
      // The view was away (another tab): the intent still waits. Run starts a different read.
      api.run();
      await settle();
      expect(api.grid.windowFocus.take()).toBeNull();
      c.dispose();
    });

    it('keeps nothing when the read never ran', async () => {
      const { api, c } = setup();
      await settle();
      api.grid.nextRows();
      await settle();
      expect(api.grid.windowFocus.take()).toBeNull();
      c.dispose();
    });
  });

  it('a window whose first row is over the size limit reads on from the next row', async () => {
    const { api, stored, executed, c } = setup();
    stored.request = request('SELECT 1; SELECT 2');
    const oversized = read(0, false, {
      operationId: 'op-big',
      rowOffset: 3000,
      requestRevision: stored.revision,
      statement: { sourceStartUtf16: 10, sourceEndUtf16: 18 }
    });
    const payload = oversized.payload as { completeness: Record<string, unknown> };
    payload.completeness = { ...payload.completeness, rowsComplete: false, reason: 'byte-limit' };
    stored.result = oversized;
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.grid.pager.peek()).toMatchObject({ rows: 0, hasPrevious: true, hasNext: true });
    api.grid.nextRows();
    await settle();
    expect(executed[0]).toMatchObject({ rowOffset: 3001, resultLimit: 1000 });
    c.dispose();
  });

  it('a restored capped read keeps its window at the place its result names', async () => {
    const { api, stored, executed, c } = setup();
    stored.request = request('SELECT 1; SELECT 2');
    // Another window's run, or this window before a reload: no placement here.
    stored.result = read(1000, true, {
      operationId: 'op-restored',
      requestRevision: stored.revision,
      statement: { sourceStartUtf16: 10, sourceEndUtf16: 18 }
    });
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.grid.pager.peek()).toMatchObject({ hasNext: true });
    expect(api.grid.rerunAvailable.peek()).toBe(true);
    expect(api.grid.place.peek()).toMatchObject({ executedText: 'SELECT 2', prefixUtf16: 0 });
    api.grid.nextRows();
    await settle();
    expect(executed[0]).toMatchObject({
      selectionStart: 10,
      selectionEnd: 18,
      resultLimit: 1000,
      rowOffset: 1000
    });
    expect(executed[0]).not.toHaveProperty('explain');
    // A result with no place (an Explain, an older result) offers none.
    stored.result = read(1000, true, { operationId: 'op-plan', requestRevision: stored.revision });
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.grid.pager.peek()).toBeNull();
    c.dispose();
  });

  it('a later window that fails keeps the pager, and Next rows reads on', async () => {
    let n = 0;
    vi.spyOn(crypto, 'randomUUID').mockImplementation(
      () => `00000000-0000-4000-8000-00000000000${++n}` as never
    );
    const { api, stored, executed, c } = setup();
    stored.request = request('SELECT 1; SELECT 2');
    const place = {
      requestRevision: stored.revision,
      statement: { sourceStartUtf16: 10, sourceEndUtf16: 17 }
    };
    stored.result = read(1000, true, { operationId: 'op-w2', rowOffset: 1000, ...place });
    await tabGetQuery.invalidate('t1');
    await settle();
    api.grid.nextRows();
    await settle();
    expect(executed[0]).toMatchObject({ rowOffset: 2000, resultLimit: 1000 });
    // That window timed out: the tab stores the failure, and this window keeps rows 1,001 on.
    stored.result = result({
      operationId: '00000000-0000-4000-8000-000000000001',
      status: 'error',
      rowOffset: 2000,
      error: {
        code: 'QUERY_TIMEOUT',
        message: 'The query passed its time limit.',
        retryable: true
      },
      ...place
    });
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.outcome.peek()).toMatchObject({
      kind: 'success',
      result: { operationId: 'op-w2' },
      failedWindow: { rowOffset: 2000, resultLimit: 1000 }
    });
    expect(api.grid.pager.peek()).toMatchObject({ rowOffset: 1000, hasNext: true });
    expect(api.grid.rerunAvailable.peek()).toBe(true);
    api.grid.nextRows();
    await settle();
    expect(executed[1]).toMatchObject({ selectionStart: 10, selectionEnd: 17, rowOffset: 2000 });
    // Refresh Results reads the kept window again.
    api.grid.refresh();
    await settle();
    expect(executed[2]).toMatchObject({ rowOffset: 1000 });
    vi.restoreAllMocks();
    c.dispose();
  });

  it('two quick clicks on Refresh Results or Next rows send one run', async () => {
    const { api, stored, executed, c } = setup();
    stored.request = request('SELECT 1; SELECT 2');
    stored.result = read(1000, true, {
      operationId: 'op-restored',
      requestRevision: stored.revision,
      statement: { sourceStartUtf16: 10, sourceEndUtf16: 18 }
    });
    await tabGetQuery.invalidate('t1');
    await settle();
    // The second click comes before the first run's flush and profile read end.
    api.grid.refresh();
    api.grid.refresh();
    api.grid.nextRows();
    await settle();
    expect(executed).toHaveLength(1);
    // Once that run ends, the grid can run again.
    api.grid.refresh();
    await settle();
    expect(executed).toHaveLength(2);
    c.dispose();
  });

  it("a script's kept grid has no place, so Refresh Results never runs one step alone", async () => {
    const { api, stored, executed, c } = setup();
    const text = 'SET search_path = other; SELECT * FROM t';
    stored.request = request(text);
    const kept = read(1000, true, {
      operationId: 'op-step',
      requestRevision: stored.revision,
      statement: { sourceStartUtf16: 25, sourceEndUtf16: text.length }
    });
    stored.result = read(2, false, {
      operationId: 'op-script',
      requestRevision: stored.revision,
      statement: { sourceStartUtf16: 0, sourceEndUtf16: text.length },
      script: {
        steps: [
          {
            index: 0,
            sourceStartUtf16: 0,
            sourceEndUtf16: 24,
            command: 'SET',
            status: 'success',
            executionTimeMs: 1
          },
          {
            index: 1,
            sourceStartUtf16: 25,
            sourceEndUtf16: text.length,
            command: 'SELECT',
            status: 'success',
            executionTimeMs: 1,
            rowCount: 1000,
            result: 0
          }
        ],
        results: [kept]
      }
    } as never);
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.script.shown.peek()?.operationId).toBe('op-step');
    expect(api.grid.rerunAvailable.peek()).toBe(false);
    api.grid.refresh();
    await settle();
    expect(executed).toEqual([]);
    c.dispose();
  });

  it('a write offers no Load more and no Refresh Results: a rerun is another write', async () => {
    let n = 0;
    vi.spyOn(crypto, 'randomUUID').mockImplementation(
      () => `00000000-0000-4000-8000-00000000000${++n}` as never
    );
    const { api, stored, c } = setup();
    stored.request = request('UPDATE t SET v = 1 WHERE id = 1 RETURNING id');
    await tabGetQuery.invalidate('t1');
    await settle();
    api.run();
    await settle();
    const rows = read(1000, true, { operationId: '00000000-0000-4000-8000-000000000001' });
    stored.result = {
      ...rows,
      statementClass: 'dml',
      command: 'UPDATE',
      affectedRows: '5000',
      writeOutcome: 'committed'
    };
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.grid.pager.peek()).toBeNull();
    expect(api.grid.rerunAvailable.peek()).toBe(false);
    vi.restoreAllMocks();
    c.dispose();
  });

  it("inspect opens the value inspector with the column, the cell, the row number and the header's #n", async () => {
    const { api, stored, opened, c } = setup();
    stored.result = read(3);
    await tabGetQuery.invalidate('t1');
    await settle();
    api.grid.inspect(1, 'c1');
    expect(opened).toEqual([
      {
        id: 'postgresql-value-inspector',
        // The result has two columns named `id`: this is the header's `id #2`.
        props: { column: COLUMNS[1], cell: 'r2', rowNumber: 2, ordinal: 2 }
      }
    ]);
    api.grid.inspect(9, 'c1');
    api.grid.inspect(1, 'c9');
    expect(opened).toHaveLength(1);
    c.dispose();
  });
});

describe('the controller: shown result, Retry, completion source and dispose', () => {
  it('while a run of another operation is on, the shown result is the previous one', async () => {
    const { api, stored, c } = setup({
      recordPatch: { execution: { operationId: 'op-next', startedAt: '2026-10-21T20:00:00.000Z' } }
    });
    stored.result = result({ operationId: 'op-1', requestRevision: 1 });
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.previous.peek()).toBe(true);
    c.dispose();
  });

  it('Retry runs the failed statement again, as Explain when it was one', async () => {
    let n = 0;
    vi.spyOn(crypto, 'randomUUID').mockImplementation(
      () => `00000000-0000-4000-8000-00000000000${++n}` as never
    );
    const { api, stored, executed, c } = setup();
    stored.request = request('SELECT 1; SELEC 2');
    await tabGetQuery.invalidate('t1');
    await settle();
    api.explain();
    await settle();
    stored.result = result({
      operationId: '00000000-0000-4000-8000-000000000001',
      status: 'error',
      error: { code: 'QUERY_SYNTAX', message: 'syntax error', retryable: false }
    });
    await tabGetQuery.invalidate('t1');
    await settle();
    api.retry();
    await settle();
    expect(executed[1]).toMatchObject({ selectionStart: 10, selectionEnd: 17, explain: true });
    // The error of another run (another window's): Retry is a plain Run.
    stored.result = result({
      operationId: 'op-from-another-window',
      status: 'error',
      error: { code: 'QUERY_SYNTAX', message: 'syntax error', retryable: false }
    });
    await tabGetQuery.invalidate('t1');
    await settle();
    api.retry();
    await settle();
    expect(executed.at(-1)).not.toHaveProperty('explain');
    expect(executed.at(-1)).toMatchObject({ selectionStart: 0, selectionEnd: 0 });
    // An edited draft: Retry is a plain Run of the statement at the caret.
    api.onTextChange('SELECT 3');
    api.retry();
    await settle();
    expect(executed.at(-1)).not.toHaveProperty('explain');
    vi.restoreAllMocks();
    c.dispose();
  });

  it('typing changes no completion source; a schema change does', async () => {
    const { api, completions, c } = setup({
      recordPatch: { request: request('SELECT 1', { schema: 'sales' }) }
    });
    await tabGetQuery.invalidate('t1');
    await settle();
    const before = completions.length;
    api.onTextChange('SELECT 12');
    api.onTextChange('SELECT 123');
    await settle();
    expect(completions.length).toBe(before);
    api.setSchema('public');
    await settle();
    expect(completions.length).toBeGreaterThan(before);
    c.dispose();
  });

  it('a dispose clears the analysis timer and the selection listener', async () => {
    const { api, analyzed, editor, c } = setup();
    await tabGetQuery.invalidate('t1');
    await settle();
    await new Promise((resolve) => setTimeout(resolve, ANALYSIS_DEBOUNCE_MS + 20));
    const before = analyzed.length;
    api.onTextChange('SELECT 9');
    c.dispose();
    await new Promise((resolve) => setTimeout(resolve, ANALYSIS_DEBOUNCE_MS + 20));
    expect(analyzed.length).toBe(before);
    editor.move({ selectionStart: 1, selectionEnd: 4, cursorOffset: 4 });
    expect(api.hasSelection.peek()).toBe(false);
  });
});

describe('the completion source marks more schemas', () => {
  it('a schema listing with more rows marks the list', async () => {
    const { completions, c } = setup({
      moreSchemas: true,
      recordPatch: { request: request('SELECT 1', { database: 'archive', schema: 'old_sales' }) }
    });
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(completions.at(-1)?.incomplete).toBe(true);
    c.dispose();
  });
});

describe('the grid state: sort, widths and rerun', () => {
  it('a result of other columns ends the sort; the same columns keep it', async () => {
    const { api, stored, c } = setup();
    stored.result = read(3);
    await tabGetQuery.invalidate('t1');
    await settle();
    api.grid.toggleSort('c0');
    stored.result = read(4, false, { operationId: 'op-2' });
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.grid.sort.peek()).toEqual({ columnId: 'c0', direction: 'asc' });
    stored.result = read(4, false, {
      operationId: 'op-3',
      payload: { ...tabularOf(read(1))!, columns: [COLUMNS[0]!] }
    });
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.grid.sort.peek()).toBeNull();
    c.dispose();
  });

  it('a save of other columns drops their widths; two drags save once', async () => {
    const { api, stored, views, c } = setup({
      recordPatch: {
        table: {
          columnOrder: ['c1'],
          columnWidths: { c0: 300 },
          pinnedColumns: ['c0'],
          pageSize: 100,
          columnSignature: '0000000000000000'
        }
      }
    });
    stored.result = read(3);
    await tabGetQuery.invalidate('t1');
    await settle();
    api.grid.resizeColumn('c1', 200);
    api.grid.resizeColumn('c1', 210);
    await new Promise((resolve) => setTimeout(resolve, 520));
    expect(views).toEqual([
      {
        table: {
          columnOrder: [],
          columnWidths: { c1: 210 },
          pinnedColumns: [],
          pageSize: 100,
          columnSignature: columnSignatureKey(COLUMNS)
        }
      }
    ]);
    c.dispose();
  });

  it('no rerun of an edited draft; the rerun of an Explain is an Explain', async () => {
    let n = 0;
    vi.spyOn(crypto, 'randomUUID').mockImplementation(
      () => `00000000-0000-4000-8000-00000000000${++n}` as never
    );
    const { api, stored, executed, c } = setup();
    stored.request = request('SELECT 1; SELECT 2');
    await tabGetQuery.invalidate('t1');
    await settle();
    api.explain();
    await settle();
    stored.result = read(1000, true, { operationId: '00000000-0000-4000-8000-000000000001' });
    await tabGetQuery.invalidate('t1');
    await settle();
    // An Explain's plan does not page; its Refresh Results is an Explain again.
    expect(api.grid.pager.peek()).toBeNull();
    api.grid.refresh();
    await settle();
    expect(executed[1]).toMatchObject({ explain: true, resultLimit: 1000 });
    expect(executed[1]).not.toHaveProperty('rowOffset');
    api.onTextChange('SELECT 3');
    expect(api.grid.pager.peek()).toBeNull();
    api.grid.refresh();
    await settle();
    expect(executed).toHaveLength(2);
    vi.restoreAllMocks();
    c.dispose();
  });
});

describe('the page-size save and the rerun of an edited draft', () => {
  it('a page-size save over state of other columns drops their order, widths and pins', async () => {
    const { api, stored, views, c } = setup({
      recordPatch: {
        table: {
          columnOrder: ['c1'],
          columnWidths: { c0: 300 },
          pinnedColumns: ['c0'],
          pageSize: 100,
          columnSignature: '0000000000000000'
        }
      }
    });
    stored.result = read(3);
    await tabGetQuery.invalidate('t1');
    await settle();
    api.grid.setPageSize(200);
    await settle();
    expect(views).toEqual([
      {
        table: {
          columnOrder: [],
          columnWidths: {},
          pinnedColumns: [],
          pageSize: 200,
          columnSignature: columnSignatureKey(COLUMNS)
        }
      }
    ]);
    c.dispose();
  });

  it('an edit of the draft takes the rerun away', async () => {
    let n = 0;
    vi.spyOn(crypto, 'randomUUID').mockImplementation(
      () => `00000000-0000-4000-8000-00000000000${++n}` as never
    );
    const { api, stored, c } = setup();
    stored.request = request('SELECT 1; SELECT 2');
    await tabGetQuery.invalidate('t1');
    await settle();
    api.run();
    await settle();
    stored.result = read(1000, true, { operationId: '00000000-0000-4000-8000-000000000001' });
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.grid.pager.peek()).toMatchObject({ hasNext: true });
    api.onTextChange('SELECT 3');
    expect(api.grid.pager.peek()).toBeNull();
    vi.restoreAllMocks();
    c.dispose();
  });
});

describe('fullscreen of a draft', () => {
  it('a choice shows at once and saves; Escape leaves window fullscreen unless a field takes it', async () => {
    await tabGetQuery.invalidate('t1');
    const { api, views, tabGet, c } = setup();
    await settle();
    expect(api.grid.fullscreen.peek()).toBeNull();
    api.grid.setFullscreen('window');
    expect(api.grid.fullscreen.peek()).toBe('window');
    await settle();
    expect(views).toContainEqual({ resultFullscreen: 'window' });
    // The same choice again saves nothing.
    api.grid.setFullscreen('window');
    await settle();
    expect(views.filter((view) => 'resultFullscreen' in view)).toHaveLength(1);
    api.grid.exitWindowFullscreen(true);
    expect(api.grid.fullscreen.peek()).toBe('window');
    api.grid.exitWindowFullscreen(false);
    expect(api.grid.fullscreen.peek()).toBeNull();
    await settle();
    expect(views.at(-1)).toEqual({ resultFullscreen: null });
    // Another window's choice reaches this one with the record; Escape leaves only window mode.
    tabGet.mockResolvedValue(record({ resultFullscreen: 'tab' }));
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.grid.fullscreen.peek()).toBe('tab');
    api.grid.exitWindowFullscreen(false);
    expect(api.grid.fullscreen.peek()).toBe('tab');
    c.dispose();
  });
});

describe('the controller: moves and the kept database', () => {
  it('a move the record never shows ends once the record is past the saved revision', async () => {
    await tabGetQuery.invalidate('t1');
    const { api, stored, c } = setup({ profiles: MOVE_PROFILES });
    await settle();
    api.setConnection('pg2');
    await settle();
    expect(stored).toMatchObject({ connectionId: 'pg2', revision: 2 });
    // Another window moved it back before this window read a record that names pg2.
    stored.connectionId = 'pg1';
    stored.revision = 3;
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.connectionId.peek()).toBe('pg1');
    c.dispose();
  });

  it('a move keeps the database only where the new connection has it', async () => {
    await tabGetQuery.invalidate('t1');
    const { api, stored, c } = setup({
      profiles: MOVE_PROFILES,
      databasesOf: (id) => (id === 'pg2' ? ['reporting', 'staging'] : ['shop', 'archive'])
    });
    await settle();
    api.setSchema('sales');
    api.setConnection('pg2');
    await settle();
    await new Promise((resolve) => setTimeout(resolve, REQUEST_SAVE_DEBOUNCE_MS + 20));
    await settle();
    expect(api.request.peek()).toMatchObject({ database: 'reporting', schema: null });
    expect(stored.request).toMatchObject({ database: 'reporting', schema: null });
    expect(stored.connectionId).toBe('pg2');
    c.dispose();
  });

  it('a listing that is not complete keeps the database', async () => {
    await tabGetQuery.invalidate('t1');
    // The new connection's cache lists `reporting`, but has not listed every database yet.
    const { api, stored, c } = setup({
      profiles: MOVE_PROFILES,
      listing: (input) => ({
        providerId: 'postgresql',
        items: input.parent === null ? [{ name: 'reporting', parentKey: 'root' }] : [],
        nextToken: null,
        observedAt: 1,
        complete: false,
        coverage: 'partial',
        listedAt: 1
      })
    });
    await settle();
    api.setConnection('pg2');
    await settle();
    await new Promise((resolve) => setTimeout(resolve, REQUEST_SAVE_DEBOUNCE_MS + 20));
    await settle();
    expect(api.request.peek()).toMatchObject({ database: 'shop' });
    expect(stored.connectionId).toBe('pg2');
    c.dispose();
  });
});

describe('several ranges with text', () => {
  it('turns Run off and its title says why; one range runs again', async () => {
    await tabGetQuery.invalidate('t1');
    const { api, editor, c } = setup();
    await settle();
    editor.move({ selectionStart: 0, selectionEnd: 2, cursorOffset: 2, several: true });
    expect(api.toolbar.isExecuteDisabled.peek()).toBe(true);
    expect(api.toolbar.runTitle.peek()).toBe(SEVERAL_SELECTIONS_TEXT);
    editor.move({ selectionStart: 0, selectionEnd: 2, cursorOffset: 2 });
    expect(api.toolbar.isExecuteDisabled.peek()).toBe(false);
    expect(api.toolbar.runTitle.peek()).toBe('Run the selection');
    c.dispose();
  });
});

describe('a draft whose connection is gone', () => {
  it('does not run until a move to a connection that is there; then it does', async () => {
    await tabGetQuery.invalidate('t1');
    const { api, c } = setup({ profiles: MOVE_PROFILES, recordPatch: { connectionId: 'gone' } });
    await settle();
    expect(api.connectionGone.peek()).toBe(true);
    expect(api.toolbar.isExecuteDisabled.peek()).toBe(true);
    api.setConnection('pg1');
    expect(api.toolbar.isExecuteDisabled.peek()).toBe(false);
    c.dispose();
  });
});

describe('fullscreen and an unrelated record change', () => {
  it("a record change that keeps the stored fullscreen keeps this window's choice", async () => {
    await tabGetQuery.invalidate('t1');
    const { api, stored, c } = setup();
    await settle();
    api.grid.setFullscreen('window');
    // A text save from another window changes the record but not its fullscreen.
    stored.request = request('SELECT 2');
    stored.revision = 2;
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.grid.fullscreen.peek()).toBe('window');
    c.dispose();
  });
});

describe('a write in the draft', () => {
  afterEach(() => resetOperationsFeed());

  /** The sidecar's operation of the tab's run, as its push gives it. */
  const operation = (cancellable: boolean) =>
    ({
      id: 'op-w',
      kind: 'query',
      status: 'running',
      progress: null,
      title: 'Query on shop',
      progressDescription: 'Executing query…',
      createdAt: new Date().toISOString(),
      cancellable
    }) as never;

  it("the phase is committing once the sidecar turns the run's Cancel off", async () => {
    const { api, c } = setup({
      recordPatch: { execution: { operationId: 'op-w', startedAt: new Date().toISOString() } }
    });
    await settle();
    expect(api.phase.peek()).toBe('running');
    applyOperationEvent({ type: 'operation:started', payload: { operation: operation(true) } }, 0);
    expect(api.phase.peek()).toBe('running');
    applyOperationEvent({ type: 'operation:updated', payload: { operation: operation(false) } }, 1);
    expect(api.phase.peek()).toBe('committing');
    expect(api.toolbar.isStopPending.peek()).toBe(true);
    expect(api.toolbar.stopLabel.peek()).toBe('Committing');
    c.dispose();
  });

  it('the phase is waiting while the sidecar marks the run as waiting for a slot', async () => {
    const { api, c } = setup({
      recordPatch: { execution: { operationId: 'op-w', startedAt: new Date().toISOString() } }
    });
    await settle();
    const waiting = {
      ...(operation(true) as object),
      waitingForSlot: true,
      progressDescription: 'Waiting for a slot'
    } as never;
    applyOperationEvent({ type: 'operation:started', payload: { operation: waiting } }, 0);
    expect(api.phase.peek()).toBe('waiting');
    // A run that waits can still be stopped.
    expect(api.toolbar.isExecuting.peek()).toBe(true);
    expect(api.toolbar.isStopPending.peek()).toBe(false);
    expect(api.toolbar.stopLabel.peek()).toBe('Stop');
    applyOperationEvent({ type: 'operation:updated', payload: { operation: operation(true) } }, 1);
    expect(api.phase.peek()).toBe('running');
    c.dispose();
  });

  it('Copy SQL copies the saved text; Inspect database opens a read draft that runs nothing', async () => {
    const { api, copied, created, c } = setup();
    await settle();
    api.copySql();
    await settle();
    expect(copied).toEqual(['SELECT 1']);
    await api.inspectDatabase();
    expect(created).toEqual([
      {
        connectionId: 'pg1',
        title: 'Inspect database',
        request: {
          ...request('SELECT 1'),
          // This window did not run it: the draft's text, said as such.
          text: "-- The commit was not confirmed, so the write may be saved. Check the database before you run it again.\n-- The draft's text (it holds the write that ran):\n-- SELECT 1\n",
          parameters: []
        }
      }
    ]);
    c.dispose();
  });

  it('Inspect database makes a comment of every line, a lone CR too', async () => {
    const { api, stored, created, c } = setup();
    stored.request = request('UPDATE t SET v = 1\rWHERE id = 1');
    await tabGetQuery.invalidate('t1');
    await settle();
    await api.inspectDatabase();
    expect(created).toHaveLength(1);
    const text = (created[0]?.['request'] as { text: string } | undefined)?.text ?? '';
    expect(text).toContain('-- UPDATE t SET v = 1\n-- WHERE id = 1\n');
    expect(text.split('\n').every((line) => line === '' || line.startsWith('--'))).toBe(true);
    expect(text.includes('\r')).toBe(false);
    c.dispose();
  });

  it("a restored write's Inspect database says its rows are gone, not that its commit is unknown", async () => {
    const { api, stored, created, c } = setup();
    stored.request = request('UPDATE t SET v = 1 RETURNING id');
    stored.result = result({
      statementClass: 'dml',
      command: 'UPDATE',
      affectedRows: '2',
      writeOutcome: 'committed',
      payload: {
        kind: 'tabular',
        columns: [],
        rows: [],
        completeness: { reason: 'complete', valuesComplete: true }
      } as never,
      rowsWithheld: true
    });
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.outcome.peek().kind).toBe('notSaved');
    await api.inspectDatabase();
    const text = (created[0]?.['request'] as { text: string } | undefined)?.text ?? '';
    expect(text.split('\n')[0]).toBe(
      '-- Returned data is unavailable. Running again performs another write.'
    );
    c.dispose();
  });
});

describe('a retarget with pending grid edits', () => {
  const pending = (count: number) => ({ count: () => count, busy: () => false, discard: vi.fn() });

  it('asks before the database changes; Cancel keeps the target and the edits', async () => {
    const { api, deps, confirmAsk, c } = setup({ confirm: false });
    await settle();
    const port = pending(1);
    deps.commands.pendingEdits().register('t1', port);
    api.setDatabase('archive');
    await settle();
    expect(confirmAsk).toHaveBeenCalledTimes(1);
    expect(confirmAsk.mock.calls[0]?.[0]).toMatchObject({
      message: 'This tab has 1 grid change that is not applied. Changing the target discards it.'
    });
    expect(api.request.peek()).toMatchObject({ database: 'shop' });
    expect(port.discard).not.toHaveBeenCalled();
    c.dispose();
  });

  it('Discard Changes drops the edits and changes the schema; with no edits nothing asks', async () => {
    const { api, deps, confirmAsk, c } = setup({ confirm: true });
    await settle();
    api.setSchema('public');
    expect(api.request.peek()).toMatchObject({ schema: 'public' });
    expect(confirmAsk).not.toHaveBeenCalled();
    const port = pending(2);
    deps.commands.pendingEdits().register('t1', port);
    api.setSchema('sales');
    await settle();
    expect(port.discard).toHaveBeenCalledTimes(1);
    expect(api.request.peek()).toMatchObject({ schema: 'sales' });
    c.dispose();
  });
});

describe('pending grid edits: a move and the Run action ask first', () => {
  it('a move to another connection asks with pending grid edits; Cancel stays', async () => {
    await tabGetQuery.invalidate('t1');
    const { api, deps, confirmAsk, c } = setup({ profiles: MOVE_PROFILES, confirm: false });
    await settle();
    deps.commands
      .pendingEdits()
      .register('t1', { count: () => 1, busy: () => false, discard: vi.fn() });
    api.setConnection('pg2');
    await settle();
    expect(confirmAsk).toHaveBeenCalledTimes(1);
    expect(api.connectionId.peek()).toBe('pg1');
    c.dispose();
  });

  it("the window's Run action asks with pending grid edits; Cancel runs nothing", async () => {
    const { deps, confirmAsk, executed, c } = setup({ confirm: false });
    await settle();
    deps.commands
      .pendingEdits()
      .register('t1', { count: () => 2, busy: () => false, discard: vi.fn() });
    expect(await deps.commands.runs().execute('t1')).toBe('notRun');
    expect(confirmAsk).toHaveBeenCalled();
    expect(executed).toEqual([]);
    c.dispose();
  });
});

describe('a draft of an engine with no catalog in the adapter table', () => {
  const TEST_REQUEST = request('SELECT 1', { providerId: 'test-sql', schema: 'sales' });
  const TEST_PROFILES = [
    ['ts1', 'test-sql', 'Test one', 'available'],
    ['ts2', 'test-sql', 'Test two', 'credentials-required'],
    ['pg1', 'postgresql', 'Analytics', 'available'],
    ['m1', 'mongodb', 'Mongo', 'available']
  ].map(([id, providerId, name, availability], index) => ({
    id,
    providerId,
    name,
    color: null,
    sortOrder: index,
    configRevision: 3,
    availability
  }));
  const testTab = {
    providerId: 'test-sql',
    connectionId: 'ts1',
    request: TEST_REQUEST,
    originResource: { ...BROWSED, providerId: 'test-sql' } as never
  } as Partial<ProviderQueryTab>;

  it("the analysis names the draft's engine, PostgreSQL's or a test engine's", async () => {
    for (const recordPatch of [undefined, testTab]) {
      const { api, analyzedEngines, c } = setup({
        profiles: TEST_PROFILES,
        ...(recordPatch ? { recordPatch } : {})
      });
      await tabGetQuery.invalidate('t1');
      await settle();
      api.onTextChange('SELECT 3');
      await afterAnalysis();
      expect(analyzedEngines.length).toBeGreaterThan(0);
      expect(new Set(analyzedEngines)).toEqual(new Set([recordPatch ? 'test-sql' : 'postgresql']));
      c.dispose();
    }
  });

  it('a test-sql draft reads no catalog and lists no targets', async () => {
    const { api, catalogReads, listed, c } = setup({
      profiles: TEST_PROFILES,
      recordPatch: testTab
    });
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.connectionId.peek()).toBe('ts1');
    expect(catalogReads).toEqual([]);
    expect(listed).toEqual([]);
    // Only the draft's own target shows: no listing adds a database or a schema.
    expect(api.databases.peek()).toEqual(['shop']);
    expect(api.schemas.peek()).toEqual(['sales']);
    c.dispose();
  });

  it('a test-sql draft completes keywords and its own schema, with no relation or column', async () => {
    const { completions, catalogReads, c } = setup({
      profiles: TEST_PROFILES,
      recordPatch: testTab
    });
    await tabGetQuery.invalidate('t1');
    await settle();
    const entries = completions.at(-1)?.entries ?? [];
    expect(entries.length).toBeGreaterThan(0);
    const kinds = new Set(entries.map((entry) => entry.kind));
    expect(kinds.has('keyword')).toBe(true);
    expect(kinds.has('relation')).toBe(false);
    expect(kinds.has('column')).toBe(false);
    // The draft's own schema is the only schema entry; the catalog lists no other.
    expect(entries.filter((e) => e.kind === 'schema').map((e) => e.insertText)).toEqual(['sales']);
    expect(catalogReads).toEqual([]);
    c.dispose();
  });

  it('the move targets list only profiles of the tab engine, so no PostgreSQL or MongoDB profile', async () => {
    const { api, c } = setup({ profiles: TEST_PROFILES, recordPatch: testTab });
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.connections.peek()).toEqual([
      { value: 'ts1', label: 'Test one', color: undefined },
      { value: 'ts2', label: 'Test two', color: undefined }
    ]);
    c.dispose();
  });
});

describe('a ClickHouse draft', () => {
  const labels = (source: SqlCompletionSource | undefined, kind: string) =>
    (source?.entries ?? []).filter((entry) => entry.kind === kind).map((entry) => entry.insertText);
  const page = (items: unknown[]) => ({
    providerId: 'clickhouse',
    items,
    nextToken: null,
    observedAt: 1,
    complete: true,
    coverage: 'complete',
    listedAt: 1
  });
  const clickhouse = () => {
    const engines: Array<string | undefined> = [];
    const harness = setup({
      profiles: [
        {
          id: 'pg1',
          providerId: 'clickhouse',
          name: 'Events',
          color: null,
          sortOrder: 0,
          configRevision: 3,
          availability: 'available'
        }
      ],
      recordPatch: {
        providerId: 'clickhouse',
        request: request('SELECT 1', { providerId: 'clickhouse', database: 'events' }),
        originResource: {
          version: 1,
          providerId: 'clickhouse',
          kind: 'table',
          database: 'events',
          name: 'hits'
        }
      },
      listing: (input) => {
        engines.push(input.providerId);
        if (input.parent === null) {
          return page([
            { name: 'events', kind: 'database', parentKey: 'root' },
            { name: 'Logs 2026', kind: 'database', parentKey: 'root' }
          ]);
        }
        const parentKey = clickhouseLocatorKey(clickhouseDatabaseLocator(input.parent.database));
        return page([
          { name: 'hits', kind: 'table', parentKey },
          { name: 'daily', kind: 'materialized-view', parentKey }
        ]);
      }
    });
    // ClickHouse's description: its columns have no privileges.
    (harness.deps.trpc.providerCatalog.describe as { query: unknown }).query = async () => ({
      kind: 'table',
      columns: [
        { name: 'id', type: 'UInt64' },
        { name: 'Event Time', type: "DateTime64(3, 'UTC')" }
      ]
    });
    return { ...harness, engines };
  };

  it("lists the databases from ClickHouse's catalog and shows no schema picker", async () => {
    const { api, c, engines } = clickhouse();
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.toolbar.databaseOptions.peek().map((option) => option.label)).toEqual([
      'events',
      'Logs 2026'
    ]);
    expect(api.toolbar.hasSchemas.peek()).toBe(false);
    expect(engines.length).toBeGreaterThan(0);
    expect(new Set(engines)).toEqual(new Set(['clickhouse']));
    c.dispose();
  });

  it("completes the database's tables, the database names and the Browse table's columns", async () => {
    const { completions, c } = clickhouse();
    await tabGetQuery.invalidate('t1');
    await settle();
    const source = completions.at(-1);
    expect(labels(source, 'relation')).toEqual(['hits', 'daily']);
    // ClickHouse quotes with backticks, as Browse writes a name.
    expect(labels(source, 'schema')).toEqual(['events', '`Logs 2026`']);
    expect(labels(source, 'column')).toEqual(['id', '`Event Time`']);
    expect(source?.entries.find((entry) => entry.label === 'events')?.detail).toBe('database');
    expect(source?.incomplete).toBe(false);
    // ClickHouse's own words, and none the app refuses; a typed backtick opens a quoted name.
    const words = labels(source, 'keyword');
    expect(words).toEqual(expect.arrayContaining(['PREWHERE', 'FINAL', 'SAMPLE', 'ARRAY JOIN']));
    expect(words).not.toContain('SETTINGS');
    expect(words).not.toContain('FORMAT');
    expect(source?.quote).toBe('`');
    c.dispose();
  });

  it('a PostgreSQL draft keeps its schema picker', async () => {
    const { api, c } = setup();
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.toolbar.hasSchemas.peek()).toBe(true);
    c.dispose();
  });
});

describe('a SQLite draft', () => {
  const labels = (source: SqlCompletionSource | undefined, kind: string) =>
    (source?.entries ?? []).filter((entry) => entry.kind === kind).map((entry) => entry.insertText);
  const sqlite = () => {
    const harness = setup({
      profiles: [
        {
          id: 'pg1',
          providerId: 'sqlite',
          name: 'Inventory',
          color: null,
          sortOrder: 0,
          configRevision: 3,
          availability: 'available'
        }
      ],
      recordPatch: {
        providerId: 'sqlite',
        request: request('SELECT 1', { providerId: 'sqlite', database: 'main', schema: null }),
        originResource: { version: 1, providerId: 'sqlite', kind: 'table', name: 'orders' }
      }
    });
    const catalog = harness.deps.trpc.providerCatalog as Record<string, { query: unknown }>;
    // The file's one listing: tables, a view, an index and a trigger.
    catalog['sqliteListChildren'] = {
      query: async () => ({
        providerId: 'sqlite',
        items: [
          { name: 'orders', kind: 'table', parentKey: 'root' },
          { name: 'Order Lines', kind: 'table', parentKey: 'root' },
          { name: 'recent', kind: 'view', parentKey: 'root' },
          { name: 'orders_by_day', kind: 'index', parentKey: 'root' },
          { name: 'orders_audit', kind: 'trigger', parentKey: 'root' }
        ],
        observedAt: 1,
        complete: true,
        coverage: 'complete',
        listedAt: 1
      })
    };
    catalog['sqliteDescribe'] = {
      query: async () => ({
        providerId: 'sqlite',
        kind: 'table',
        columns: [
          { name: 'id', type: 'INTEGER', storage: 'normal' },
          { name: 'placed at', type: 'TEXT', storage: 'normal' },
          { name: 'rank', type: '', storage: 'hidden' }
        ]
      })
    };
    return harness;
  };

  it("completes the file's tables and views, and the Browse table's columns, in double quotes", async () => {
    const { completions, api, c } = sqlite();
    await tabGetQuery.invalidate('t1');
    await settle();
    const source = completions.at(-1);
    // An index and a trigger are no source of rows.
    expect(labels(source, 'relation')).toEqual(['orders', '"Order Lines"', 'recent']);
    // A hidden column of a virtual table is not offered.
    expect(labels(source, 'column')).toEqual(['id', '"placed at"']);
    expect(labels(source, 'schema')).toEqual([]);
    expect(source?.quote).toBeUndefined();
    expect(api.toolbar.hasSchemas.peek()).toBe(false);
    c.dispose();
  });
});

describe('the parameter describe reads the target the window shows', () => {
  it('saves a waiting schema first, and takes the answer only for that schema', async () => {
    const h = setup();
    await settle();
    const seen: Array<string | null> = [];
    (h.deps.trpc.providerTabs as Record<string, unknown>)['describeParameters'] = {
      mutate: async () => {
        // The route reads the saved draft, as the sidecar does.
        const schema = h.stored.request.schema;
        seen.push(schema);
        const type = schema === 'sales' ? 'date' : 'boolean';
        return {
          state: 'described',
          types: { '1': { type, base: type, category: type === 'date' ? 'D' : 'B' } },
          unknown: {},
          target: { connectionId: 'pg1', revision: 3, database: h.stored.request.database, schema }
        };
      }
    };
    h.api.onTextChange('SELECT * FROM events WHERE at = $1');
    await new Promise((resolve) => setTimeout(resolve, REQUEST_SAVE_DEBOUNCE_MS + 25));
    h.api.setSchema('sales');
    expect(h.api.request.peek()?.schema).toBe('sales');
    await h.api.parameters.describe();
    expect(seen).toEqual(['sales']);
    await new Promise((resolve) => setTimeout(resolve, PARAMETER_SCAN_DEBOUNCE_MS + 25));
    expect(h.api.parameters.fields.value[0]?.described?.base).toBe('date');
    h.c.dispose();
  });
});

/**
 * An assistant's draft that waits for the user's review: Run, its key, a margin button and Run all
 * send nothing and show the hint; the target does not move.
 */
describe('a draft under review', () => {
  afterEach(() => publishReviewedTabs(new Set()));

  it('runs nothing and shows the hint, by any Run', async () => {
    await tabGetQuery.invalidate('t1');
    const { api, deps, executed, toast, c } = setup();
    await settle();
    publishReviewedTabs(new Set(['t1']));
    expect(api.underReview.peek()).toBe(true);
    api.run();
    await settle();
    expect(await deps.commands.runs().execute('t1', { script: true })).toBe('notRun');
    expect(await deps.commands.runs().execute('t1', { explain: true })).toBe('notRun');
    expect(executed).toHaveLength(0);
    expect(toast.info).toHaveBeenCalledWith(UNDER_REVIEW_RUN_HINT);
    // The review ends: Run runs again.
    publishReviewedTabs(new Set());
    api.run();
    await settle();
    expect(executed).toHaveLength(1);
    c.dispose();
  });

  it('moves no connection, database or schema while the review waits', async () => {
    await tabGetQuery.invalidate('t1');
    const { api, moves, sent, c } = setup({ profiles: MOVE_PROFILES });
    await settle();
    publishReviewedTabs(new Set(['t1']));
    api.setConnection('pg2');
    api.setDatabase('archive');
    api.setSchema('public');
    await settle();
    expect(moves).toEqual([]);
    expect(sent).toEqual([]);
    c.dispose();
  });
});

/**
 * The editor's mount sends the model's text when Monaco made a saved draft's line ends one
 * (`reportNormalizedLineEnds`). Each CRLF that becomes LF moves the offsets after it, so a stored
 * result's place must not reach the new text.
 */
describe('a stored result after the mount made the line ends one', () => {
  it('offers no Load more and no Refresh Results, and a rerun runs nothing', async () => {
    const { api, stored, executed, c } = setup();
    const crlf = 'SELECT 1;\r\nSELECT 2';
    stored.request = request(crlf);
    stored.result = read(1000, true, {
      operationId: 'op-restored',
      requestRevision: stored.revision,
      statement: { sourceStartUtf16: 11, sourceEndUtf16: crlf.length }
    });
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.grid.place.peek()).toMatchObject({ executedText: 'SELECT 2' });

    // What the mount sends: the same text with LF only. The place now points one past its start.
    api.onTextChange('SELECT 1;\nSELECT 2');
    expect(api.grid.rerunAvailable.peek()).toBe(false);
    expect(api.grid.pager.peek()).toBeNull();
    api.grid.nextRows();
    api.grid.refresh();
    await settle();
    expect(executed).toEqual([]);

    // The save gives the text a new revision. Until the record comes back, the place still names
    // the old revision, and the run refuses a place of an older revision.
    await new Promise((resolve) => setTimeout(resolve, REQUEST_SAVE_DEBOUNCE_MS + 20));
    await settle();
    expect(stored.request.text).toBe('SELECT 1;\nSELECT 2');
    expect(api.grid.place.peek()).toMatchObject({ executedText: 'SELECT 2', requestRevision: 1 });
    api.grid.refresh();
    await settle();
    api.grid.nextRows();
    await settle();
    expect(executed).toEqual([]);

    // With the new record, the result is a Previous result: no rerun at all.
    await tabGetQuery.invalidate('t1');
    await settle();
    expect(api.grid.rerunAvailable.peek()).toBe(false);
    expect(api.grid.pager.peek()).toBeNull();
    c.dispose();
  });
});
