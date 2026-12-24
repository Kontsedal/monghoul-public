import { createTestController } from '@kontsedal/olas-core/testing';
import { tabGetQuery } from '@renderer/data/queries/tab';
import { providerQueryController } from '@renderer/features/sqlQuery/providerQuery.controller';
import { createAppEvents } from '@renderer/platform/events';
import type {
  SqlCompletionSource,
  SqlMarker,
  SqlOffsets,
  SqlStatementMark
} from '@renderer/platform/services/platform';
import { postgresqlLocatorKey } from '@shared/providers/postgresql/postgresqlNavigation';
import type { ProviderQueryTab, ProviderRequestSave } from '@shared/providers/providerTab';
import type { SqlAnalysis } from '@shared/providers/sql/sqlAnalysis';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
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
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn() };
  // The SQL editor seam and the run route.
  const offsetListeners = new Set<(offsets: SqlOffsets) => void>();
  // The statements of each analysis, as the editor store keeps them.
  const statementLists: (readonly SqlStatementMark[] | null)[] = [];
  const statementListeners = new Set<(list: readonly SqlStatementMark[] | null) => void>();
  const markers: SqlMarker[][] = [];
  const completions: SqlCompletionSource[] = [];
  const reveals: Array<[number, number]> = [];
  const analyzed: string[] = [];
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
    features: { isVisible: () => true },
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
      workspace: {
        getShell: {
          query: async () => ({
            activePanelId: 'p1',
            panels: { p1: { activeTabId: options.currentTab ?? 't1' } }
          })
        }
      },
      providerProfiles: {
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
            return listing(input);
          }
        },
        describe: {
          query: async () => {
            catalogReads.push('describe');
            return {
              kind: 'table',
              columns: [
                { name: 'id', type: 'bigint', privileges: { select: true } },
                { name: 'secret', type: 'text', privileges: { select: false } },
                { name: 'Total Due', type: 'numeric', privileges: { select: true } }
              ]
            };
          }
        }
      },
      providerMutations: {
        editState: {
          query: async ({ operationId }: { operationId: string }) => editFacts(operationId)
        },
        setPending: { mutate: async () => {} },
        discard: { mutate: async () => {} }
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
          mutate: async (vars: { text: string }) => {
            analyzed.push(vars.text);
            return options.analyze ? options.analyze(vars.text) : emptyAnalysis();
          }
        },
        execute: {
          mutate: async (vars: Record<string, unknown>) => {
            executed.push(vars);
            if (options.executeGate) await options.executeGate;
            if (answerHook) return answerHook(vars);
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
    reveals,
    analyzed,
    executed,
    stopped,
    completions,
    catalogReads,
    listed,
    views,
    opened,
    created
  };
}

const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

let answerHook: ((vars: Record<string, unknown>) => unknown) | null = null;
const readOf = (operationId: string, requestRevision: number): SqlResult =>
  ({
    ...result({ operationId, requestRevision }),
    payload: {
      kind: 'tabular',
      columns: [
        {
          id: 'c0',
          ordinal: 0,
          name: 'id',
          typeOid: 23,
          typeName: 'integer',
          format: 'postgres-text',
          category: 'integer'
        },
        {
          id: 'c1',
          ordinal: 1,
          name: 'note',
          typeOid: 25,
          typeName: 'text',
          format: 'postgres-text',
          category: 'text'
        }
      ],
      rows: [['1', 'a']],
      completeness: {
        rowsComplete: true,
        valuesComplete: true,
        reason: 'complete',
        continuation: null,
        rerunRequired: false
      }
    }
  }) as SqlResult;
function editFacts(operationId: string) {
  return {
    editable: true,
    snapshotId: `s-${operationId}`,
    relation: { schema: 'sales', name: 'orders' },
    columns: [
      { columnId: 'c0', name: 'id', attnum: 1, type: 'integer', refusal: 'key' },
      { columnId: 'c1', name: 'note', attnum: 2, type: 'text', refusal: null }
    ],
    rowTokens: [`s-${operationId}-r0`],
    insert: { fields: [], refusal: 'no-insert-privilege' },
    canDelete: true
  };
}

const SQL = 'SELECT id, note FROM sales.orders;\nDELETE FROM sales.orders WHERE id = 1';
const DELETE_AT = SQL.indexOf('DELETE');

async function stagedDraft(rowOffset = 0) {
  const s = setup();
  s.stored.request = request(SQL);
  await tabGetQuery.invalidate('t1');
  await settle();
  answerHook = (vars) => ({
    operationId: vars['operationId'],
    status: 'success',
    result: readOf(vars['operationId'] as string, s.stored.revision),
    statement: { sourceStartUtf16: 0, sourceEndUtf16: 33, prefixUtf16: 0 }
  });
  s.editor.move({ selectionStart: 0, selectionEnd: 0, cursorOffset: 3 });
  s.api.run();
  await settle();
  const op = s.executed[0]!['operationId'] as string;
  s.stored.result = { ...readOf(op, s.stored.revision), ...(rowOffset ? { rowOffset } : {}) };
  await tabGetQuery.invalidate('t1');
  await settle();
  expect(s.api.outcome.peek().kind).toBe('success');
  expect(s.api.mutation.setCell(`s-${op}-r0`, 'c1', { kind: 'value', text: 'b' })).toBeNull();
  expect(s.api.mutation.count.peek()).toBe(1);
  return { ...s, op };
}

describe('Reload rows runs only the draft own read', () => {
  afterEach(() => {
    answerHook = null;
  });
  it('an unchanged draft reloads its own statement', async () => {
    const s = await stagedDraft();
    s.editor.move({ selectionStart: DELETE_AT, selectionEnd: DELETE_AT, cursorOffset: DELETE_AT });
    await s.api.reloadRows();
    await settle();
    expect(s.executed.at(-1)).toMatchObject({ selectionStart: 0, selectionEnd: 33 });
    s.c.dispose();
  });
  it('Reload rows on a later window reads that window again', async () => {
    const s = await stagedDraft(2000);
    await s.api.reloadRows();
    await settle();
    expect(s.executed.at(-1)).toMatchObject({
      selectionStart: 0,
      selectionEnd: 33,
      rowOffset: 2000
    });
    s.c.dispose();
  });
  it('after an edit of the SQL, Reload rows must not run the statement at the caret (a DELETE)', async () => {
    const s = await stagedDraft();
    s.api.onTextChange(`${SQL} `);
    s.editor.move({ selectionStart: DELETE_AT, selectionEnd: DELETE_AT, cursorOffset: DELETE_AT });
    expect(s.api.previous.peek()).toBe(true);
    const before = s.executed.length;
    await s.api.reloadRows();
    await settle();
    // What ran: the statement at the caret, with no discard question.
    expect(s.executed.slice(before)).toEqual([]);
    s.c.dispose();
  });
});
