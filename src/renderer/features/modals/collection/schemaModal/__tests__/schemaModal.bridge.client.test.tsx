/**
 * A **bridge** test for `schemaModal`: the unwrap layer between the controller's signals and the
 * plain-value controller the view renders.
 *
 * Two shapes are worth pinning beyond the plain unwrap:
 *
 * - **`schema ?? null`.** The controller's value is `undefined` before anything is analysed or
 *   stored, and the view contract is `null`. The bridge normalises it, so a view that branches on
 *   `=== null` cannot see `undefined`.
 * - **`setRulesDraft` takes an updater function**, not a value, and is forwarded to the
 *   controller's own `setRulesDraft` rather than to a signal `.set`.
 *
 * What the cases guard:
 *
 * 1. `use(api.schema)`. Reading `api.schema.value` once instead lets the analysis complete while
 *    the tree never paints ("shows the analysed schema once it lands").
 * 2. `searchTerm.value` in the dependency list. Without it the field updates in the controller and
 *    the memo hands back the previous object, so the input never shows what was typed ("wraps the
 *    sample-size and search setters").
 * 3. `schema` is normalised, not passed through ("normalises an absent schema to null").
 *
 * The tree seed goes in AFTER construction, the way the controller's own test does it: a
 * module-scope `setData` fans out to bound clients only, and this controller's client exists only
 * once it is built.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import { useSchemaModalBridge } from '@renderer/features/modals/collection/schemaModal/schemaModal.bridge';
import { schemaModalController } from '@renderer/features/modals/collection/schemaModal/schemaModal.controller';
import type { CollectionSchema } from '@shared/types';
import { act, renderHook, waitFor } from '@testing-library/react';
import { fakeCatalogRoutes } from '@tests/helpers/client/fakeCatalog';
import { fakeProfileRoutes } from '@tests/helpers/client/fakeProfiles';
import { afterEach, describe, expect, it, vi } from 'vitest';

const ANALYZED = {
  fields: [
    { name: 'name', types: ['string'], count: 10 },
    { name: 'age', types: ['int32'], count: 9 }
  ]
} as unknown as CollectionSchema;

const STORED = {
  fields: [{ name: 'status', types: ['string'], count: 4 }]
} as unknown as CollectionSchema;

const baseProps = {
  connectionId: 'conn-1',
  dbName: 'shop',
  collectionName: 'orders',
  modalId: 'modal-1'
};

let treeHolder: unknown[] = [];

function makeDeps() {
  const calls: Array<{ procedure: string; input: unknown }> = [];
  const deps = {
    trpc: {
      providerProfiles: fakeProfileRoutes(() => treeHolder),
      connectionTree: {
        analyzeSchema: {
          mutate: async (input: unknown) => {
            calls.push({ procedure: 'analyzeSchema', input });
            return ANALYZED;
          }
        },
        getSchemaCuration: {
          query: async () => ({
            rules: {
              enabled: true,
              maxValues: 20,
              maxRatio: 0.2,
              includeNumbers: true,
              includeArrayItems: true
            },
            fields: []
          })
        },
        // The stored schema comes from `getDbSchemas`, off the same tree.
        getDbSchemas: {
          query: async () => {
            await Promise.resolve();
            const coll = (treeHolder as any[])[0]?.databases[0]?.collections[0];
            return coll
              ? [
                  {
                    collectionName: coll.name,
                    schema: coll.schema ?? { fields: [], sampleSize: 0, analyzedAt: '0' },
                    indexes: []
                  }
                ]
              : [];
          }
        },
        editSchemaCuration: {
          mutate: async (input: unknown) => {
            calls.push({ procedure: 'editSchemaCuration', input });
            return { curation: { rules: undefined, fields: [] }, schema: null };
          }
        }
      },
      uiState: { getSchemaSampleSize: { query: async () => 50 } },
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
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
    modals: { close: vi.fn(), closeAll: vi.fn() },
    confirm: { ask: vi.fn(async () => true) },
    diagnostics: {} as never,
    clipboard: { writeText: vi.fn(async () => {}) },
    dialog: {} as never,
    formatter: {} as never,
    editorBuffer: { hasInsertTarget: () => false, insertAtCursor: () => false },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 0
  } as unknown as Record<string, unknown>;
  // The collection's description says whether a schema is stored.
  (deps['trpc'] as Record<string, unknown>)['providerCatalog'] = fakeCatalogRoutes(
    () => treeHolder
  );
  return { deps, calls };
}

const seedTree = (stored: CollectionSchema | null) => {
  treeHolder = [
    {
      id: 'conn-1',
      name: 'Local',
      databases: [
        { name: 'shop', collections: [{ name: 'orders', ...(stored ? { schema: stored } : {}) }] }
      ]
    }
  ];
  profilesQuery.setData(() => treeHolder as never);
};

/**
 * Mounts the bridge and DRAINS the controller's in-flight queries inside `act`:
 * `createTestController` starts the controller's reads at construction, and `renderHook` returns
 * the moment React commits, so on a case that does not itself await, those promises resolve after
 * the test body has returned and re-render the mounted hook outside `act`. `createTestController`
 * returns a `Root<Api>`, so `waitForIdle()` is the same drain the app root offers.
 */
const mountBridge = async (stored: CollectionSchema | null = STORED) => {
  const { deps, calls } = makeDeps();
  // Seeded first: the construction fetch reads the profile rows at once (a list, then a view).
  seedTree(stored);
  const ctrl = createTestController(schemaModalController, {
    deps: deps as never,
    props: baseProps as never
  });
  built.push(ctrl as unknown as { dispose: () => void });
  const view = renderHook(() => useSchemaModalBridge(ctrl.api));
  await act(async () => {
    await ctrl.waitForIdle();
  });
  return { ...view, ctrl, calls };
};

afterEach(() => {
  treeHolder = [];
});

/**
 * Every controller this file builds, disposed after each case. An undisposed controller from case
 * N keeps its subscriptions and REFETCHES on any invalidate case N+1 triggers, which prints a
 * cache dump or an assertion carrying the previous case's fixture under the name of the current
 * one.
 */
const built: Array<{ dispose: () => void }> = [];

afterEach(() => {
  // Inside `act` because this runs while the hook is still mounted — a file-local
  // `afterEach` runs BEFORE the global RTL cleanup that unmounts it — and disposing
  // tears down subscriptions, which re-renders the mounted hook.
  act(() => {
    for (const controller of built.splice(0)) controller.dispose();
  });
});

describe('useSchemaModalBridge', () => {
  it('passes the target through as plain props', async () => {
    const { result } = await mountBridge();

    expect(result.current.dbName).toBe('shop');
    expect(result.current.collectionName).toBe('orders');
    expect(result.current.modalId).toBe('modal-1');
  });

  it('labels the breadcrumb from the connection tree', async () => {
    const { result } = await mountBridge();
    await waitFor(() => expect(result.current.connectionName).toBe('Local'));
  });

  it('shows the schema already stored on the collection', async () => {
    const { result } = await mountBridge(STORED);
    await waitFor(() => expect(result.current.schema).toMatchObject(STORED));
  });

  it('normalises an absent schema to null, never undefined', async () => {
    const { result } = await mountBridge(null);

    // The view contract is `null`; the controller's signal is `undefined` until something
    // is analysed or stored.
    await waitFor(() => expect(result.current.schema).toBeNull());
  });

  it('shows the analysed schema once it lands', async () => {
    const { result, calls } = await mountBridge(null);
    expect(result.current.isAnalyzing).toBe(false);

    await act(async () => result.current.handleAnalyze());

    await waitFor(() => expect(result.current.schema).toMatchObject(ANALYZED));
    expect(calls.some((c) => c.procedure === 'analyzeSchema')).toBe(true);
    await waitFor(() => expect(result.current.isAnalyzing).toBe(false));
  });

  it('wraps the sample-size and search setters', async () => {
    const { result } = await mountBridge();
    // Pulled off the object, as a destructuring view would.
    const { setSampleSize, setSearchTerm } = result.current;

    await act(async () => setSampleSize(500));
    await waitFor(() => expect(result.current.sampleSize).toBe(500));

    await act(async () => setSearchTerm('status'));
    await waitFor(() => expect(result.current.searchTerm).toBe('status'));
  });

  it('forwards a rules update as the updater function the controller expects', async () => {
    const { result } = await mountBridge();

    await act(async () => {
      result.current.setRulesDraft((previous) => ({ ...previous, maxValues: 30 }));
    });

    await waitFor(() => expect(result.current.rulesDraft.maxValues).toBe(30));
  });

  it('switches tabs and filters through the wrapped setters', async () => {
    const { result } = await mountBridge();
    expect(result.current.tab).toBe('fields');

    const { setTab, setFilter } = result.current;
    await act(async () => setTab('rules'));
    await waitFor(() => expect(result.current.tab).toBe('rules'));
    await act(async () => setFilter('sparse'));
    await waitFor(() => expect(result.current.filter).toBe('sparse'));
  });

  it('saves a curation edit through the controller', async () => {
    const { result, calls } = await mountBridge(STORED);
    await waitFor(() => expect(result.current.schema).toBeTruthy());

    await act(async () => {
      result.current.editCuration({ kind: 'setMode', path: ['status'], mode: 'always' });
    });

    await waitFor(() => expect(calls.some((c) => c.procedure === 'editSchemaCuration')).toBe(true));
  });

  it('returns void from the handlers the view wires to onClick', async () => {
    const { result, ctrl } = await mountBridge();

    // `act` around the CALLS, not the assertions: each one starts a mutation synchronously and
    // that write fans straight out to the mounted hook. The return values are still what is
    // asserted, unchanged, and the trailing drain lets the work land inside the case rather
    // than under whatever runs next.
    const returned: unknown[] = [];
    act(() => {
      returned.push(result.current.handleAnalyze(), result.current.handleCancel());
    });
    expect(returned).toEqual([undefined, undefined]);

    await act(async () => {
      await ctrl.waitForIdle();
    });
  });

  it('hands the view a new object whenever a value moves', async () => {
    const { result } = await mountBridge();
    const first = result.current;

    await act(async () => result.current.setSearchTerm('age'));
    await waitFor(() => expect(result.current).not.toBe(first));
  });

  it('keeps the same object across a render that changed nothing', async () => {
    const { result, rerender } = await mountBridge();
    await waitFor(() => expect(result.current.connectionName).toBe('Local'));
    const first = result.current;

    rerender();
    expect(result.current).toBe(first);
  });
});
