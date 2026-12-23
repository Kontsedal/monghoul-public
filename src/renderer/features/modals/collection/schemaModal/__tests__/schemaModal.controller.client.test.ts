/**
 * The Schema modal's controller.
 *
 * `connectionName` comes from `profilesQuery`, seeded through the shared cache
 * (`profilesQuery.setData`, the Sidebar-test pattern). The stored schema comes from `getDbSchemas`
 * when the collection's description says one is stored, and the freshness counts from the
 * description's stats; both fakes answer from the same seeded tree. The curation, the indexes and
 * the Settings sample size are the controller's own subscriptions, answered by the fake procedures
 * below. The poll itself is covered by `longTask.client.test.ts`; what is asserted here is that this
 * controller drives it, and what it sends.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { catalogDescriptionsQuery } from '@renderer/data/queries/catalog/providerCatalog';
import {
  dbSchemasQuery,
  schemaCurationQuery
} from '@renderer/data/queries/connections/connectionTree';
import {
  profilesQuery,
  providerProfilesListQuery
} from '@renderer/data/queries/connections/providerProfiles';
import { sqlSchemaMemory } from '@renderer/data/queries/sqlSchemaMemory';
import type { SchemaModalControllerProps } from '@renderer/features/modals/collection/schemaModal/schemaModal.controller';
import { schemaModalController } from '@renderer/features/modals/collection/schemaModal/schemaModal.controller';
import { defaultCuration } from '@shared/schemaCuration';
import type { CollectionSchema, SchemaCuration } from '@shared/types';
import { fakeCatalogRoutes } from '@tests/helpers/client/fakeCatalog';
import { fakeProfileRoutes } from '@tests/helpers/client/fakeProfiles';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

const STORED: CollectionSchema = {
  fields: [{ name: 'name', types: ['string'], count: 10 }],
  sampleSize: 10,
  analyzedAt: '2026-09-30T00:00:00.000Z'
};

/** A v2 schema, so the rules preview has counts to work with. */
const ANALYZED: CollectionSchema = {
  version: 2,
  sampleSize: 10,
  analyzedAt: '2026-09-30T01:00:00.000Z',
  fields: [
    { name: 'name', types: ['string'], count: 10, present: 10, eligible: 10 },
    {
      name: 'status',
      types: ['string'],
      count: 10,
      present: 10,
      eligible: 10,
      enumValues: ['open', 'closed'],
      values: [
        { value: 'open', type: 'string', count: 6 },
        { value: 'closed', type: 'string', count: 4 }
      ]
    }
  ]
};

/** A SQL table's answer: flat columns with their NULLs, distinct values and range. */
const SQL_ANALYZED: CollectionSchema = {
  version: 2,
  sampleSize: 20,
  documentCount: 40_000,
  analyzedAt: '2026-09-30T01:00:00.000Z',
  sampling: { method: 'first-rows' },
  fields: [
    {
      name: 'kind',
      types: ['text'],
      count: 20,
      present: 20,
      eligible: 20,
      nulls: 0,
      distinct: 2,
      values: [
        { value: 'a', type: 'text', count: 15 },
        { value: 'b', type: 'text', count: 5 }
      ]
    }
  ]
};

type Call = { procedure: string; input: unknown };

function makeDeps(opts?: {
  failAnalyze?: string;
  /** Runs while the SQL analysis runs: an edit of the profile, say. */
  duringSqlAnalyze?: () => void;
  failEdit?: boolean;
  setting?: number;
  canInsert?: boolean;
  inserted?: boolean;
}) {
  const calls: Call[] = [];
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const clipboard = { writeText: vi.fn(async (_text: string) => {}) };
  const modals = { close: vi.fn(), closeAll: vi.fn() };
  const editorBuffer = {
    hasInsertTarget: vi.fn(() => opts?.canInsert ?? false),
    insertAtCursor: vi.fn((_text: string) => opts?.inserted ?? false)
  };

  const deps = {
    trpc: {
      providerProfiles: fakeProfileRoutes(() => treeHolder),
      connectionTree: {
        getSchemaCuration: { query: async () => defaultCuration() },
        // As the real route answers: an empty schema for a collection with none stored.
        getDbSchemas: {
          query: async () => {
            await Promise.resolve();
            return [
              {
                collectionName: 'orders',
                schema: storedHolder ?? { fields: [], sampleSize: 0, analyzedAt: '0' },
                indexes: [{ name: 'status_1', keys: { status: 1 } }]
              }
            ];
          }
        },
        analyzeSchema: {
          mutate: async (input: unknown) => {
            calls.push({ procedure: 'analyzeSchema', input });
            if (opts?.failAnalyze !== undefined) throw new Error(opts.failAnalyze);
            return ANALYZED;
          }
        },
        editSchemaCuration: {
          mutate: async (input: unknown) => {
            calls.push({ procedure: 'editSchemaCuration', input });
            if (opts?.failEdit) throw new Error('disk full');
            const curation: SchemaCuration = {
              ...defaultCuration(),
              fields: [
                {
                  path: ['status'],
                  edits: [{ value: 'on-hold', kind: 'add', at: '2026-09-30T02:00:00.000Z' }]
                }
              ]
            };
            const schema: CollectionSchema = {
              ...ANALYZED,
              fields: [
                ANALYZED.fields[0]!,
                { ...ANALYZED.fields[1]!, enumValues: ['open', 'closed', 'on-hold'] }
              ]
            };
            return { curation, schema };
          }
        }
      },
      uiState: {
        getSchemaSampleSize: { query: async () => opts?.setting ?? 50 }
      },
      providerCatalog: fakeCatalogRoutes(() => treeHolder),
      sqlSchema: {
        analyze: {
          mutate: async (input: unknown) => {
            calls.push({ procedure: 'sqlSchema.analyze', input });
            if (opts?.failAnalyze !== undefined) throw new Error(opts.failAnalyze);
            opts?.duringSqlAnalyze?.();
            return SQL_ANALYZED;
          }
        }
      },
      operations: {
        listOperations: { query: async () => [] },
        cancelTask: {
          mutate: async (input: unknown) => {
            calls.push({ procedure: 'cancelTask', input });
            return { success: true };
          }
        }
      }
    },
    queryClient: {} as never,
    events: {} as never,
    toast,
    modals,
    confirm: { ask: vi.fn(async () => true) },
    diagnostics: {} as never,
    clipboard,
    dialog: {} as never,
    formatter: {} as never,
    editorBuffer,
    log,
    now: () => Date.parse('2026-09-30T03:00:00.000Z')
  } as unknown as Record<string, unknown>;
  return { deps, calls, toast, log, clipboard, modals, editorBuffer };
}

let treeHolder: unknown[] = [];
let storedHolder: CollectionSchema | null = null;
function seedTree(
  stored: CollectionSchema | null,
  sizeStats?: { documentCount: number; calculatedAt: string }
) {
  storedHolder = stored;
  treeHolder = [
    {
      id: 'conn-1',
      name: 'Local',
      databases: [
        {
          name: 'shop',
          collections: [
            {
              name: 'orders',
              ...(stored ? { schema: stored } : {}),
              ...(sizeStats ? { sizeStats } : {})
            }
          ]
        }
      ]
    }
  ];
  profilesQuery.setData(() => treeHolder as never);
}

const baseProps: SchemaModalControllerProps = {
  connectionId: 'conn-1',
  dbName: 'shop',
  collectionName: 'orders',
  modalId: 'modal-1'
};

function make(
  deps: Record<string, unknown>,
  stored: CollectionSchema | null = STORED,
  sizeStats?: { documentCount: number; calculatedAt: string }
) {
  seedTree(stored, sizeStats);
  const c = createTestController(schemaModalController, {
    deps: deps as never,
    props: baseProps
  });
  seedTree(stored, sizeStats);
  return c;
}

/** The stored schema lands after the description and `getDbSchemas` reads. */
async function makeLoaded(...args: Parameters<typeof make>) {
  const c = make(...args);
  await vi.waitFor(() => expect(c.api.schema.value).not.toBe(null));
  return c;
}

let invalidateSchemas: MockInstance;
let invalidateTree: MockInstance;
let invalidateCuration: MockInstance;
beforeEach(() => {
  invalidateSchemas = vi.spyOn(dbSchemasQuery, 'invalidate').mockResolvedValue(undefined);
  // The database's descriptions: the sidebar's schema row.
  invalidateTree = vi.spyOn(catalogDescriptionsQuery, 'invalidate').mockResolvedValue(undefined);
  invalidateCuration = vi.spyOn(schemaCurationQuery, 'invalidate').mockResolvedValue(undefined);
});
afterEach(() => {
  invalidateSchemas.mockRestore();
  invalidateTree.mockRestore();
  invalidateCuration.mockRestore();
});

describe('schemaModalController — what it shows before an analysis', () => {
  it('starts at the Settings sample size, at least 100, and on the Fields tab', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    // Settings says 50 until its read lands; a run the user asks for samples at least 100.
    expect(c.api.sampleSize.value).toBe(100);
    expect(c.api.tab.value).toBe('fields');
    expect(c.api.filter.value).toBe('all');
    expect(c.api.isAnalyzing.value).toBe(false);
    c.dispose();
  });

  it('follows a larger Settings value, and a pick over it', async () => {
    const { deps } = makeDeps({ setting: 500 });
    const c = make(deps);
    await vi.waitFor(() => expect(c.api.sampleSize.value).toBe(500));
    c.api.setSampleSize(10_000);
    expect(c.api.sampleSize.value).toBe(10_000);
    c.dispose();
  });

  it('shows whatever schema the collection already has, and nothing when it has none', async () => {
    const { deps } = makeDeps();
    const c = make(deps);
    await vi.waitFor(() => expect(c.api.schema.value).toEqual(STORED));
    c.dispose();
    const empty = make(makeDeps().deps, null);
    await new Promise((r) => setTimeout(r, 0));
    expect(empty.api.schema.value).toBe(null);
    expect(empty.api.summary.value).toBe(null);
    empty.dispose();
  });

  it("reads the stored schema from getDbSchemas only when the collection's description says one is stored", async () => {
    // getDbSchemas answers a schema for every collection; with none stored the description has
    // no schema, so the modal shows none.
    const { deps } = makeDeps();
    const c = make(deps, null);
    storedHolder = STORED;
    await new Promise((r) => setTimeout(r, 0));
    expect(c.api.schema.value).toBe(null);
    c.dispose();
  });

  it("counts the documents since the analysis from the description's stats", async () => {
    const counted = { documentCount: 500, calculatedAt: '2026-09-30T02:00:00.000Z' };
    const { deps } = makeDeps();
    const c = await makeLoaded(deps, { ...STORED, documentCount: 10 }, counted);
    await vi.waitFor(() => expect(c.api.freshness.value.reason).toBe('grown'));
    c.dispose();
    const uncounted = await makeLoaded(makeDeps().deps, { ...STORED, documentCount: 10 });
    expect(uncounted.api.freshness.value.reason).not.toBe('grown');
    uncounted.dispose();
  });

  it('reads the indexes for the index badges', async () => {
    const { deps } = makeDeps();
    const c = make(deps);
    await vi.waitFor(() => expect(c.api.indexesByPath.value.get('status')).toEqual(['status_1']));
    c.dispose();
  });
});

describe('schemaModalController — analysing', () => {
  it('sends the sample size and the origin with a generated operation id, and no rules', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);
    c.api.setSampleSize(5000);

    await c.api.handleAnalyze();

    const input = calls[0]?.input as Record<string, unknown>;
    expect(calls[0]?.procedure).toBe('analyzeSchema');
    expect(input).toMatchObject({
      connectionId: 'conn-1',
      dbName: 'shop',
      collectionName: 'orders',
      sampleSize: 5000,
      origin: 'modal'
    });
    // The rules are saved with the collection, so the store applies them.
    expect(input['enumConfig']).toBeUndefined();
    expect(typeof input['operationId']).toBe('string');
    c.dispose();
  });

  it('shows the result and refreshes both cached copies', async () => {
    const { deps } = makeDeps();
    const c = make(deps);

    await c.api.handleAnalyze();

    expect(c.api.schema.value).toBe(ANALYZED);
    expect(invalidateTree).toHaveBeenCalledWith('conn-1', 'shop');
    expect(invalidateSchemas).toHaveBeenCalledWith('conn-1', 'shop');
    c.dispose();
  });

  it('keeps the previous schema on screen while it runs', async () => {
    const { deps } = makeDeps();
    const c = await makeLoaded(deps);

    const pending = c.api.handleAnalyze();
    expect(c.api.isAnalyzing.value).toBe(true);
    expect(c.api.schema.value).toBe(STORED);
    expect(c.api.analysisProgress.value).toEqual({
      progress: 0,
      description: 'Starting analysis...'
    });

    await pending;

    expect(c.api.isAnalyzing.value).toBe(false);
    expect(c.api.analysisProgress.value).toBe(null);
    c.dispose();
  });

  it('reports a failure and keeps the previous schema on screen', async () => {
    const { deps, toast, log } = makeDeps({ failAnalyze: 'sample too large' });
    const c = make(deps);

    await c.api.handleAnalyze();

    expect(toast.error).toHaveBeenCalledWith('Analysis failed', { detail: 'sample too large' });
    expect(log.error).toHaveBeenCalled();
    expect(c.api.schema.value).toBe(STORED);
    c.dispose();
  });

  it('says nothing when the analysis was cancelled', async () => {
    const { deps, toast, log } = makeDeps({ failAnalyze: 'Operation was cancelled' });
    const c = make(deps);

    await c.api.handleAnalyze();

    expect(toast.error).not.toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();
    c.dispose();
  });
});

describe('schemaModalController — cancelling', () => {
  it('asks the server to stop the run it started', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);

    const pending = c.api.handleAnalyze();
    await c.api.handleCancel();
    await pending;

    const cancel = calls.find((call) => call.procedure === 'cancelTask');
    const analyze = calls.find((call) => call.procedure === 'analyzeSchema');
    expect((cancel!.input as { operationId: string }).operationId).toBe(
      (analyze!.input as { operationId: string }).operationId
    );
    c.dispose();
  });

  it('does nothing when no analysis is running', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);
    await c.api.handleCancel();
    expect(calls).toEqual([]);
    c.dispose();
  });
});

describe('schemaModalController — curation', () => {
  it('sends one edit, then shows the schema and curation the store answered with', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);

    await c.api.editCuration({ kind: 'addValue', path: ['status'], value: 'on-hold' });

    expect(calls[0]).toEqual({
      procedure: 'editSchemaCuration',
      input: {
        connectionId: 'conn-1',
        dbName: 'shop',
        collectionName: 'orders',
        edit: { kind: 'addValue', path: ['status'], value: 'on-hold' }
      }
    });
    expect(c.api.schema.value?.fields[1]?.enumValues).toEqual(['open', 'closed', 'on-hold']);
    expect(c.api.curation.value.fields[0]?.edits?.[0]?.value).toBe('on-hold');
    expect(invalidateCuration).toHaveBeenCalledWith('conn-1', 'shop', 'orders');
    expect(invalidateSchemas).toHaveBeenCalledWith('conn-1', 'shop');
    c.dispose();
  });

  it('says so once when an edit cannot be saved', async () => {
    const { deps, toast, log } = makeDeps({ failEdit: true });
    const c = make(deps);

    await c.api.editCuration({ kind: 'removeValue', path: ['status'], value: 'open' });

    expect(toast.error).toHaveBeenCalledWith('Could not save the change', { detail: 'disk full' });
    expect(log.error).toHaveBeenCalled();
    c.dispose();
  });

  it('previews draft rules on the stored counts, and saves them only when they changed', async () => {
    const { deps, calls } = makeDeps();
    const c = await makeLoaded(deps, ANALYZED);
    expect(c.api.rulesPreview.value).toMatchObject({ count: 1, current: 1 });

    c.api.setRulesDraft((rules) => ({ ...rules, enabled: false }));
    expect(c.api.rulesPreview.value).toMatchObject({ count: 0, current: 1, removed: ['status'] });

    c.api.commitRules();
    await vi.waitFor(() => expect(calls[0]?.procedure).toBe('editSchemaCuration'));
    expect((calls[0]!.input as { edit: { kind: string } }).edit.kind).toBe('setRules');
    c.dispose();

    const unchanged = makeDeps();
    const d = make(unchanged.deps, ANALYZED);
    d.api.setRulesDraft((rules) => ({ ...rules }));
    d.api.commitRules();
    expect(unchanged.calls).toEqual([]);
    d.dispose();
  });

  it('has no preview for a schema older than the value counts', () => {
    const { deps } = makeDeps();
    const c = make(deps, STORED);
    expect(c.api.rulesPreview.value).toBe(null);
    c.dispose();
  });
});

describe('schemaModalController — copying and inserting', () => {
  it('copies the schema as pretty JSON', async () => {
    const { deps, clipboard, toast } = makeDeps();
    const c = await makeLoaded(deps);

    await c.api.handleCopySchema();

    expect(clipboard.writeText).toHaveBeenCalledWith(JSON.stringify(STORED, null, 2));
    expect(toast.success).toHaveBeenCalledWith('Schema copied to clipboard');
    c.dispose();
  });

  it('reports a rejected clipboard write instead of claiming the copy', async () => {
    const { deps, clipboard, toast } = makeDeps();
    clipboard.writeText.mockRejectedValueOnce(new Error('denied'));
    const c = await makeLoaded(deps);

    await c.api.handleCopySchema();

    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('Failed to copy to clipboard');
    c.dispose();
  });

  it('copies a field as its dot path', async () => {
    const { deps, clipboard } = makeDeps();
    const c = make(deps);
    await c.api.copyPath(['shipping', 'city']);
    expect(clipboard.writeText).toHaveBeenCalledWith('shipping.city');
    c.dispose();
  });

  it('inserts a path into the last query editor and closes, or says where to go', () => {
    const inserting = makeDeps({ canInsert: true, inserted: true });
    const c = make(inserting.deps);
    expect(c.api.canInsert).toBe(true);
    c.api.insertPath(['items', 'sku']);
    expect(inserting.editorBuffer.insertAtCursor).toHaveBeenCalledWith('items.sku');
    expect(inserting.modals.close).toHaveBeenCalledWith('modal-1');
    c.dispose();

    const none = makeDeps();
    const d = make(none.deps);
    d.api.insertPath(['items', 'sku']);
    expect(none.modals.close).not.toHaveBeenCalled();
    expect(none.toast.info).toHaveBeenCalled();
    d.dispose();
  });
});

describe('schemaModalController: a SQL table', () => {
  const locator = {
    version: 1,
    providerId: 'postgresql',
    kind: 'table',
    database: 'shop',
    schema: 'sales',
    name: 'orders'
  } as const;
  afterEach(() => sqlSchemaMemory.clear());

  it('analyzes through the SQL route, keeps the answer for the session, and offers no insert', async () => {
    const { deps, calls } = makeDeps({ canInsert: true });
    seedTree(null);
    const c = createTestController(schemaModalController, {
      deps: deps as never,
      props: { ...baseProps, collectionName: 'sales.orders', sql: { locator } }
    });
    expect(c.api.sqlEngine).toBe('postgresql');
    expect(c.api.canInsert).toBe(false);
    expect(c.api.schema.value).toBeNull();
    // The answer is kept for the profile's revision: the summaries load first.
    await vi.waitFor(() => expect(c.api.connectionName.value).toBe('Local'));
    await c.api.handleAnalyze();
    expect(calls.find((call) => call.procedure === 'sqlSchema.analyze')?.input).toMatchObject({
      connectionId: 'conn-1',
      locator,
      sampleSize: 100
    });
    expect(calls.some((call) => call.procedure === 'analyzeSchema')).toBe(false);
    // MongoDB's default rules give the categorical column its values.
    expect(c.api.schema.value?.fields[0]?.enumValues).toEqual(['a', 'b']);
    c.dispose();

    const again = createTestController(schemaModalController, {
      deps: deps as never,
      props: { ...baseProps, collectionName: 'sales.orders', sql: { locator } }
    });
    await vi.waitFor(() => expect(again.api.schema.value?.sampleSize).toBe(20));
    // A curation edit does nothing: a SQL analysis has none.
    await again.api.editCuration({ kind: 'removeValue', path: ['kind'], value: 'a' });
    expect(calls.some((call) => call.procedure === 'editSchemaCuration')).toBe(false);
    again.dispose();
  });

  it('an answer made before a profile edit is not shown after it', async () => {
    const { deps } = makeDeps();
    seedTree(null);
    const props = { ...baseProps, sql: { locator } };
    const c = createTestController(schemaModalController, { deps: deps as never, props });
    await vi.waitFor(() => expect(c.api.connectionName.value).toBe('Local'));
    await c.api.handleAnalyze();
    c.dispose();
    // The profile's revision moves on: an edit can point it at another server.
    treeHolder = [{ ...(treeHolder[0] as object), configRevision: 2 }];
    profilesQuery.setData(() => treeHolder as never);
    const after = createTestController(schemaModalController, { deps: deps as never, props });
    await vi.waitFor(() => expect(after.api.connectionName.value).toBe('Local'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(after.api.schema.value).toBeNull();
    after.dispose();
  });

  it('an answer whose analysis ran across a profile edit is not shown at the new revision', async () => {
    const { deps } = makeDeps({
      duringSqlAnalyze: () => {
        treeHolder = [{ ...(treeHolder[0] as object), configRevision: 2 }];
        profilesQuery.setData(() => treeHolder as never);
        // The app's profile list reloads after an edit; the open modal reads it.
        void providerProfilesListQuery.invalidate();
      }
    });
    seedTree(null);
    const props = { ...baseProps, sql: { locator } };
    const c = createTestController(schemaModalController, { deps: deps as never, props });
    await vi.waitFor(() => expect(c.api.connectionName.value).toBe('Local'));
    await c.api.handleAnalyze();
    // The modal that stayed open shows nothing of the old revision either.
    await vi.waitFor(() => expect(c.api.schema.value).toBeNull());
    c.dispose();
    const after = createTestController(schemaModalController, { deps: deps as never, props });
    await vi.waitFor(() => expect(after.api.connectionName.value).toBe('Local'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(after.api.schema.value).toBeNull();
    after.dispose();
  });

  it("a failed SQL analysis says the server's text", async () => {
    const { deps, toast } = makeDeps({ failAnalyze: 'permission denied for table orders' });
    seedTree(null);
    const c = createTestController(schemaModalController, {
      deps: deps as never,
      props: { ...baseProps, sql: { locator } }
    });
    await c.api.handleAnalyze();
    expect(toast.error).toHaveBeenCalledWith('Analysis failed', {
      detail: 'permission denied for table orders'
    });
    c.dispose();
  });
});
