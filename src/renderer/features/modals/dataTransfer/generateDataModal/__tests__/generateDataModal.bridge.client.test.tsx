/**
 * A bridge test for `generateDataModal`: the layer between the controller's signals and the
 * plain-value controller the view renders.
 *
 * The field tree is the interesting group: `fields`, `expandedNodes` and `enabledCount` are three
 * separate computeds that the view renders as one control. The count is taken at every depth
 * while only top-level enabled fields are sent, so a bridge that crossed `fields` with
 * `enabledCount` would show a believable tree and generate the wrong documents.
 *
 * The preview is a debounced cache read (`previewDocs` / `previewLoading` / `previewError`), so
 * the preview tests drive it with fake timers rather than awaiting it.
 *
 * `enabledCount` is computed over the same `fields` the memo already depends on, so the
 * dependency list is over-determined and the tests hold the property wiring, not that list.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { dbSchemasQuery } from '@renderer/data/queries/connections/connectionTree';
import { useGenerateDataBridge } from '@renderer/features/modals/dataTransfer/generateDataModal/generateDataModal.bridge';
import {
  type GenerateDataControllerProps,
  generateDataController
} from '@renderer/features/modals/dataTransfer/generateDataModal/generateDataModal.controller';
import type { SchemaField } from '@shared/types';
import { act, renderHook, waitFor } from '@testing-library/react';
import { fakeProfileRoutes } from '@tests/helpers/client/fakeProfiles';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Reaches the controller's `createQuery` subscription, which is keyed to the props. */
const setSchema = (fields: SchemaField[]) =>
  dbSchemasQuery.setData(
    'conn-1',
    'testdb',
    () => [{ collectionName: 'users', schema: { fields } }] as never
  );

const SCHEMA: SchemaField[] = [
  { name: '_id', types: ['ObjectId'], count: 100 },
  { name: 'username', types: ['string'], count: 100 },
  { name: 'age', types: ['number'], count: 95 }
];

const PREVIEW_DOCS = [{ username: 'john', age: 42 }];

function makeDeps(opts?: { previewFails?: string; generateFails?: unknown }) {
  const calls: { procedure: string; input: Record<string, unknown> }[] = [];
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const modals = { close: vi.fn(), closeAll: vi.fn() };
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const clipboard = { writeText: vi.fn(async (_text: string) => {}) };

  const record = (procedure: string, fail?: unknown) => ({
    mutate: async (input: unknown) => {
      calls.push({ procedure, input: input as Record<string, unknown> });
      if (fail !== undefined) throw fail;
      return { ok: true };
    }
  });

  const generatePreviewV2 = vi.fn(async (input: unknown) => {
    calls.push({ procedure: 'generatePreviewV2', input: input as Record<string, unknown> });
    if (opts?.previewFails !== undefined) throw new Error(opts.previewFails);
    return { success: true, documents: PREVIEW_DOCS, count: PREVIEW_DOCS.length };
  });

  const deps = {
    trpc: {
      generate: {
        generateDataV2: record('generateDataV2', opts?.generateFails),
        generatePreviewV2: { mutate: generatePreviewV2 }
      },
      operations: {
        listOperations: { query: async () => [] },
        cancelTask: record('cancelTask')
      },
      // Never-resolving; the schema is driven synchronously through `setSchema`.
      connectionTree: {
        getDbSchemas: { query: () => new Promise<never>(() => {}) }
      },
      providerProfiles: fakeProfileRoutes(() => [{ id: 'conn-1', name: 'Local' }])
    },
    queryClient: {} as never,
    events: {} as never,
    toast,
    modals,
    diagnostics: {} as never,
    clipboard,
    dialog: {} as never,
    log,
    now: () => 0
  } as unknown as Record<string, unknown>;

  return { deps, calls, toast, modals, log, clipboard, generatePreviewV2 };
}

const baseProps: GenerateDataControllerProps = {
  connectionId: 'conn-1',
  dbName: 'testdb',
  collectionName: 'users',
  modalId: 'modal-1'
};

/**
 * A macrotask flush, not `waitForIdle()` like the sibling bridge tests. The schema procedure is
 * deliberately never-resolving (see `makeDeps`), so a drain would wait on it until the case timed
 * out. The profile reads next to it do resolve, and on a case that never awaits them they land
 * after the test body returns. One macrotask inside `act` covers that.
 *
 * The preview cases install fake timers in their own `beforeEach`, where a real `setTimeout`
 * would never fire, hence the branch. Pumping by 0 ms releases the pending work without moving
 * the clock into the 300 ms preview debounce those cases step through themselves.
 */
const mountBridge = async (
  opts?: Parameters<typeof makeDeps>[0],
  schema: SchemaField[] = SCHEMA
) => {
  const harness = makeDeps(opts);
  const ctrl = createTestController(generateDataController, {
    deps: harness.deps as never,
    props: baseProps
  });
  built.push(ctrl as unknown as { dispose: () => void });
  const view = renderHook(() => useGenerateDataBridge(ctrl.api));
  await act(async () => {
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
    else await new Promise((resolve) => setTimeout(resolve, 0));
  });
  // `setData` is synchronous and fans straight out to the mounted hook, so seeding the schema is a
  // React update and has to be wrapped in `act`.
  act(() => {
    setSchema(schema);
  });
  return { ...view, ...harness, ctrl };
};

/** Past the preview debounce, and let the mutation it fires resolve. */
const settlePreview = () => act(async () => void (await vi.advanceTimersByTimeAsync(1000)));

/**
 * Every controller this file builds, disposed after each case. `createTestController` starts the
 * controller's reads at construction, so an undisposed one keeps its subscriptions and refetches
 * on any invalidate a later case triggers, which leaks its fixture into that case's failures.
 */
const built: Array<{ dispose: () => void }> = [];

afterEach(() => {
  // Inside `act`: this runs while the hook is still mounted (a file-local `afterEach` runs before
  // the global RTL cleanup), and disposing tears down subscriptions, which re-renders it.
  act(() => {
    for (const controller of built.splice(0)) controller.dispose();
  });
});

describe('useGenerateDataBridge', () => {
  it('passes the target identity through untouched', async () => {
    const { result } = await mountBridge();

    expect(result.current.dbName).toBe('testdb');
    expect(result.current.collectionName).toBe('users');
    expect(result.current.modalId).toBe('modal-1');
  });

  it('defaults to 100 documents with nothing running', async () => {
    const { result } = await mountBridge();

    expect(result.current.documentCount).toBe('100');
    expect(result.current.isGenerating).toBe(false);
    expect(result.current.generateProgress).toBeNull();
  });

  it('round-trips the document count', async () => {
    const { result } = await mountBridge();

    await act(async () => result.current.setDocumentCount('5000'));

    expect(result.current.documentCount).toBe('5000');
  });

  describe('the field tree', () => {
    it('derives from the sampled schema, with _id off', async () => {
      const { result } = await mountBridge();

      await waitFor(() => expect(result.current.fields).toHaveLength(3));
      expect(result.current.fields.map((f) => [f.name, f.enabled])).toEqual([
        ['_id', false],
        ['username', true],
        ['age', true]
      ]);
      expect(result.current.enabledCount).toBe(2);
    });

    it('opens every top-level node', async () => {
      const { result } = await mountBridge();
      await waitFor(() => expect(result.current.fields).toHaveLength(3));

      for (const field of result.current.fields) {
        expect(result.current.expandedNodes.has(field.id)).toBe(true);
      }
    });

    it('is empty when the collection has no sampled schema', async () => {
      const { result } = await mountBridge(undefined, []);

      await waitFor(() => expect(result.current.fields).toEqual([]));
      expect(result.current.enabledCount).toBe(0);
    });

    it('recounts as fields are toggled', async () => {
      const { result } = await mountBridge();
      await waitFor(() => expect(result.current.enabledCount).toBe(2));
      const age = result.current.fields.find((f) => f.name === 'age');

      await act(async () => result.current.updateField(age!.id, { enabled: false }));

      expect(result.current.enabledCount).toBe(1);
    });

    it('adds a top-level field and deletes it again', async () => {
      const { result } = await mountBridge();
      await waitFor(() => expect(result.current.fields).toHaveLength(3));

      // No parent id means top level; the view's "Add field" button calls it bare.
      await act(async () => result.current.addField());
      expect(result.current.fields).toHaveLength(4);

      const added = result.current.fields[3];
      await act(async () => result.current.deleteField(added!.id));
      expect(result.current.fields).toHaveLength(3);
    });

    it('collapses and re-expands a node', async () => {
      const { result } = await mountBridge();
      await waitFor(() => expect(result.current.fields).toHaveLength(3));
      const id = result.current.fields[0]!.id;

      await act(async () => result.current.toggleExpanded(id));
      expect(result.current.expandedNodes.has(id)).toBe(false);

      await act(async () => result.current.toggleExpanded(id));
      expect(result.current.expandedNodes.has(id)).toBe(true);
    });
  });

  describe('the preview', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('shows the documents the server sampled', async () => {
      const { result } = await mountBridge();

      await settlePreview();

      expect(result.current.previewDocs).toEqual(PREVIEW_DOCS);
      expect(result.current.previewLoading).toBe(false);
      expect(result.current.previewError).toBeNull();
    });

    it('surfaces a preview failure without blocking the modal', async () => {
      const { result } = await mountBridge({ previewFails: 'bad generator spec' });

      await settlePreview();

      expect(result.current.previewError).toContain('bad generator spec');
      expect(result.current.previewDocs).toEqual([]);
    });

    it('copies the preview to the clipboard', async () => {
      const { result, clipboard } = await mountBridge();
      await settlePreview();
      expect(result.current.previewDocs).toEqual(PREVIEW_DOCS);

      await act(async () => {
        await result.current.handleCopyPreview();
      });

      expect(clipboard.writeText).toHaveBeenCalled();
    });
  });

  describe('generating', () => {
    it('sends the count and the enabled top-level fields', async () => {
      const { result, calls } = await mountBridge();
      await waitFor(() => expect(result.current.fields).toHaveLength(3));
      await act(async () => result.current.setDocumentCount('250'));

      await act(async () => {
        await result.current.handleGenerate();
      });

      const input = calls.find((c) => c.procedure === 'generateDataV2')?.input;
      expect(input).toMatchObject({ dbName: 'testdb', collectionName: 'users', count: 250 });
      // `_id` is off, so only the two enabled top-level fields go out — nested children
      // ride along inside their parent rather than being listed here.
      const config = input?.['documentConfig'] as { fields: unknown[] };
      expect(config.fields).toHaveLength(2);
    });

    it('shows the run as started', async () => {
      const { result } = await mountBridge();
      await waitFor(() => expect(result.current.fields).toHaveLength(3));

      await act(async () => {
        await result.current.handleGenerate();
      });

      expect(result.current.generateProgress).not.toBeNull();
    });
  });

  it('hands the view a new object whenever a value moves', async () => {
    const { result } = await mountBridge();
    const first = result.current;

    await act(async () => result.current.setDocumentCount('250'));

    expect(result.current).not.toBe(first);
  });

  it('keeps the same object across a render that changed nothing', async () => {
    const { result, rerender } = await mountBridge();
    await waitFor(() => expect(result.current.fields).toHaveLength(3));
    const first = result.current;

    rerender();
    expect(result.current).toBe(first);
  });
});
