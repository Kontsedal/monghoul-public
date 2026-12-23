/**
 * Controller tests for the generate-data modal, over one plain deps object. The pure tree
 * functions are tested in `generateDataModal.helpers.client.test.ts`, `connectionName` derives from a
 * read that stays in the bridge, and polling and close-on-completion live in
 * `longTask.client.test.ts`.
 *
 * Preview timing: the request fires `PREVIEW_DEBOUNCE_MS` after the field tree settles, so a
 * preview assertion needs `advanceTimersByTimeAsync(900)`: one tick past the debounce, which
 * also flushes the fetch.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import { resetOperationsFeed } from '@renderer/data/operationsFeed';
import { dbSchemasQuery } from '@renderer/data/queries/connections/connectionTree';
import {
  type GenerateDataControllerProps,
  generateDataController
} from '@renderer/features/modals/dataTransfer/generateDataModal/generateDataModal.controller';
import { publishTopModal } from '@renderer/workspace/modals/modalStack';
import type { SchemaField } from '@shared/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Drive the olas `getDbSchemas` for the `users` collection. `setData` reaches the controller's
 * `createQuery` subscription (keyed to the props' connection/db, no `enabled` gate, so it is
 * subscribed at construction).
 */
const setSchema = (fields: SchemaField[]) =>
  dbSchemasQuery.setData(
    'conn-1',
    'testdb',
    () => [{ collectionName: 'users', schema: { fields } }] as never
  );

/** What `connectionTree.getDbSchemas` reports for `users`. */
const SCHEMA: SchemaField[] = [
  { name: '_id', types: ['ObjectId'], count: 100 },
  { name: 'username', types: ['string'], count: 100 },
  { name: 'age', types: ['number'], count: 95 }
];

const PREVIEW_DOCS = [{ username: 'john', age: 42 }];

function makeDeps(opts?: {
  previewFails?: string;
  generateFails?: unknown;
  operations?: () => unknown[];
}) {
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
        listOperations: { query: async () => opts?.operations?.() ?? [] },
        cancelTask: record('cancelTask')
      },
      // `getDbSchemas` is olas-owned. Never-resolving fetcher; tests drive the
      // schema synchronously via `setSchema` (`dbSchemasQuery.setData`).
      connectionTree: { getDbSchemas: { query: () => new Promise<never>(() => {}) } }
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

function make(deps: Record<string, unknown>, schema: SchemaField[] = SCHEMA) {
  const c = createTestController(generateDataController, {
    deps: deps as never,
    props: baseProps
  });
  // What the olas `getDbSchemas` reports for `users` once it resolves.
  setSchema(schema);
  return c;
}

describe('generateDataController — initial state', () => {
  it('defaults to 100 documents, nothing running', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect(c.api.documentCount.value).toBe('100');
    expect(c.api.isGenerating.value).toBe(false);
    expect(c.api.generateProgress.value).toBe(null);
    expect(c.api.modalId).toBe('modal-1');
    c.dispose();
  });

  it('derives the field tree from the schema, with _id off', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    expect(c.api.fields.value.map((f) => [f.name, f.enabled])).toEqual([
      ['_id', false],
      ['username', true],
      ['age', true]
    ]);
    // Counted at every depth; these three have no children.
    expect(c.api.enabledCount.value).toBe(2);
    c.dispose();
  });

  it('opens every top-level node', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    for (const field of c.api.fields.value) {
      expect(c.api.expandedNodes.value.has(field.id)).toBe(true);
    }
    c.dispose();
  });

  /**
   * Opening everything is a help at three fields and a wall at fifty.
   *
   * Each expanded field contributes a name, a type, a value config and a null rate, plus a nested
   * list of its own if it is an object, so a wide collection opens as roughly 150 controls with
   * the field names buried among them. Past the threshold the names ARE the useful view and the
   * settings are one click away.
   */
  it('opens the tree collapsed when the collection has more fields than fit', () => {
    const wide: SchemaField[] = Array.from({ length: 9 }, (_, i) => ({
      name: `field${i}`,
      types: ['string'],
      count: 100
    }));
    const { deps } = makeDeps();
    const c = make(deps, wide);

    expect(c.api.fields.value).toHaveLength(9);
    expect(c.api.expandedNodes.value.size).toBe(0);
    c.dispose();
  });

  it('still opens everything at the threshold itself', () => {
    const eight: SchemaField[] = Array.from({ length: 8 }, (_, i) => ({
      name: `field${i}`,
      types: ['string'],
      count: 100
    }));
    const { deps } = makeDeps();
    const c = make(deps, eight);

    expect(c.api.expandedNodes.value.size).toBe(8);
    c.dispose();
  });

  it('lets the user expand a collapsed wide tree, and remembers it', () => {
    const wide: SchemaField[] = Array.from({ length: 12 }, (_, i) => ({
      name: `field${i}`,
      types: ['string'],
      count: 100
    }));
    const { deps } = makeDeps();
    const c = make(deps, wide);
    const first = c.api.fields.value[0]!;

    c.api.toggleExpanded(first.id);

    expect(c.api.expandedNodes.value.has(first.id)).toBe(true);
    expect(c.api.expandedNodes.value.size).toBe(1);
    c.dispose();
  });

  it('has no fields at all when the collection has no sampled schema', () => {
    const { deps } = makeDeps();
    const c = make(deps, []);
    expect(c.api.fields.value).toEqual([]);
    expect(c.api.enabledCount.value).toBe(0);
    c.dispose();
  });
});

describe('generateDataController — editing the field tree', () => {
  it('adds a field at the top level and opens it', () => {
    const { deps } = makeDeps();
    const c = make(deps);

    c.api.addField();

    const added = c.api.fields.value.at(-1)!;
    expect(c.api.fields.value).toHaveLength(4);
    expect([added.name, added.type]).toEqual(['newField', 'string']);
    expect(c.api.expandedNodes.value.has(added.id)).toBe(true);
    c.dispose();
  });

  it('adds a field inside an object', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.addField();
    const parent = c.api.fields.value.at(-1)!;
    c.api.updateField(parent.id, { type: 'object', children: [] });

    c.api.addField(parent.id);

    const updated = c.api.fields.value.find((f) => f.id === parent.id)!;
    expect(updated.children?.map((child) => child.name)).toEqual(['newField']);
    c.dispose();
  });

  it('adds a field inside an array element', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    c.api.addField();
    const parent = c.api.fields.value.at(-1)!;
    c.api.updateField(parent.id, {
      type: 'array',
      arrayConfig: { minLength: 1, maxLength: 5, elementType: 'object', elementChildren: [] }
    });

    c.api.addField(parent.id, true);

    const updated = c.api.fields.value.find((f) => f.id === parent.id)!;
    expect(updated.arrayConfig?.elementChildren).toHaveLength(1);
    c.dispose();
  });

  it('updates a field without touching the rest of it', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    const field = c.api.fields.value[1]!;

    c.api.updateField(field.id, { name: 'email' });

    const updated = c.api.fields.value.find((f) => f.id === field.id)!;
    expect(updated.name).toBe('email');
    expect(updated.type).toBe(field.type);
    expect(updated.valueConfig).toEqual(field.valueConfig);
    c.dispose();
  });

  it('deletes a field and forgets its expanded state', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    const field = c.api.fields.value[1]!;
    expect(c.api.expandedNodes.value.has(field.id)).toBe(true);

    c.api.deleteField(field.id);

    expect(c.api.fields.value.map((f) => f.name)).toEqual(['_id', 'age']);
    expect(c.api.expandedNodes.value.has(field.id)).toBe(false);
    c.dispose();
  });

  it('deleting every field leaves the tree empty', () => {
    // Emptying the tree must not re-seed it: the whole schema would come back and undo the
    // deletion.
    const { deps } = makeDeps();
    const c = make(deps);

    for (const field of [...c.api.fields.value]) c.api.deleteField(field.id);

    expect(c.api.fields.value).toEqual([]);
    expect(c.api.enabledCount.value).toBe(0);
    c.dispose();
  });

  it('a schema arriving after the first edit does not clobber it', () => {
    const { deps } = makeDeps();
    const c = make(deps, []);
    c.api.addField();
    expect(c.api.fields.value).toHaveLength(1);

    setSchema(SCHEMA);

    expect(c.api.fields.value.map((f) => f.name)).toEqual(['newField']);
    c.dispose();
  });

  it('toggleExpanded collapses then re-expands', () => {
    const { deps } = makeDeps();
    const c = make(deps);
    const field = c.api.fields.value[0]!;

    c.api.toggleExpanded(field.id);
    expect(c.api.expandedNodes.value.has(field.id)).toBe(false);

    c.api.toggleExpanded(field.id);
    expect(c.api.expandedNodes.value.has(field.id)).toBe(true);
    c.dispose();
  });
});

describe('generateDataController — preview', () => {
  it('requests two documents for the enabled fields once the tree settles', async () => {
    vi.useFakeTimers();
    const { deps, generatePreviewV2 } = makeDeps();
    const c = make(deps);

    // Nothing yet: the request waits for the debounce.
    expect(generatePreviewV2).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(900);

    expect(generatePreviewV2).toHaveBeenCalledTimes(1);
    const input = generatePreviewV2.mock.calls[0]?.[0] as {
      count: number;
      documentConfig: { fields: { name: string }[] };
    };
    expect(input.count).toBe(2);
    // Only enabled, and only top level — children ride inside their parent.
    expect(input.documentConfig.fields.map((f) => f.name)).toEqual(['username', 'age']);
    expect(c.api.previewDocs.value).toEqual(PREVIEW_DOCS);
    expect(c.api.previewLoading.value).toBe(false);
    expect(c.api.previewError.value).toBe(null);

    c.dispose();
    vi.useRealTimers();
  });

  it('coalesces a burst of edits into one request', async () => {
    vi.useFakeTimers();
    const { deps, generatePreviewV2 } = makeDeps();
    const c = make(deps);
    await vi.advanceTimersByTimeAsync(900);

    const field = c.api.fields.value[1]!;
    c.api.updateField(field.id, { name: 'e' });
    await vi.advanceTimersByTimeAsync(300);
    c.api.updateField(field.id, { name: 'em' });
    await vi.advanceTimersByTimeAsync(300);
    c.api.updateField(field.id, { name: 'email' });
    await vi.advanceTimersByTimeAsync(900);

    expect(generatePreviewV2).toHaveBeenCalledTimes(2);
    c.dispose();
    vi.useRealTimers();
  });

  it('asks for nothing, and shows nothing, when no field is enabled', async () => {
    vi.useFakeTimers();
    const { deps, generatePreviewV2 } = makeDeps();
    const c = make(deps);

    for (const field of c.api.fields.value) c.api.updateField(field.id, { enabled: false });
    await vi.advanceTimersByTimeAsync(900);

    expect(generatePreviewV2).not.toHaveBeenCalled();
    expect(c.api.previewDocs.value).toEqual([]);
    expect(c.api.previewError.value).toBe(null);
    c.dispose();
    vi.useRealTimers();
  });

  it('re-requests when a field comes back, rather than replaying cached documents', async () => {
    // Faker output is the point of a preview, so the cache is never served stale
    // — returning to a field set it has already seen still asks again.
    vi.useFakeTimers();
    const { deps, generatePreviewV2 } = makeDeps();
    const c = make(deps);
    await vi.advanceTimersByTimeAsync(900);
    const field = c.api.fields.value[1]!;

    c.api.updateField(field.id, { enabled: false });
    await vi.advanceTimersByTimeAsync(900);
    c.api.updateField(field.id, { enabled: true });
    await vi.advanceTimersByTimeAsync(900);

    // Three: the initial pair, then `age` alone, then the same pair again.
    expect(generatePreviewV2).toHaveBeenCalledTimes(3);
    expect(c.api.previewDocs.value).toEqual(PREVIEW_DOCS);
    c.dispose();
    vi.useRealTimers();
  });

  it('surfaces a failure and clears the documents with it', async () => {
    vi.useFakeTimers();
    const { deps } = makeDeps({ previewFails: 'Failed to generate preview: bad method' });
    const c = make(deps);

    await vi.advanceTimersByTimeAsync(900);

    expect(c.api.previewError.value).toBe('Failed to generate preview: bad method');
    expect(c.api.previewDocs.value).toEqual([]);
    expect(c.api.previewLoading.value).toBe(false);
    c.dispose();
    vi.useRealTimers();
  });

  it('copies whatever the preview is showing', async () => {
    vi.useFakeTimers();
    const { deps, clipboard, toast } = makeDeps();
    const c = make(deps);
    await vi.advanceTimersByTimeAsync(900);

    await c.api.handleCopyPreview();

    expect(clipboard.writeText).toHaveBeenCalledWith(JSON.stringify(PREVIEW_DOCS, null, 2));
    expect(toast.success).toHaveBeenCalledWith('Copied to clipboard');

    // A rejected write is reported, not papered over with a success toast.
    clipboard.writeText.mockRejectedValueOnce(new Error('denied'));
    await c.api.handleCopyPreview();
    expect(toast.error).toHaveBeenCalledWith('Failed to copy to clipboard');

    c.dispose();
    vi.useRealTimers();
  });
});

describe('generateDataController — generating', () => {
  it('sends the count and the enabled top-level fields', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);
    c.api.documentCount.set('50');

    await c.api.handleGenerate();

    const call = calls.find((entry) => entry.procedure === 'generateDataV2');
    expect(call?.input).toMatchObject({
      connectionId: 'conn-1',
      dbName: 'testdb',
      collectionName: 'users',
      count: 50
    });
    expect(typeof call?.input['operationId']).toBe('string');
    const config = call?.input['documentConfig'] as { fields: { name: string }[] };
    expect(config.fields.map((f) => f.name)).toEqual(['username', 'age']);
    expect(c.api.isGenerating.value).toBe(true);
    c.dispose();
  });

  it.each([
    ['not a number', 'abc'],
    ['zero', '0'],
    ['over the hard cap', '200000'],
    ['empty', '']
  ])('refuses a document count that is %s', async (_label, value) => {
    const { deps, calls, toast } = makeDeps();
    const c = make(deps);
    c.api.documentCount.set(value);

    await c.api.handleGenerate();

    expect(calls.some((entry) => entry.procedure === 'generateDataV2')).toBe(false);
    expect(toast.error).toHaveBeenCalledWith('Please enter a valid document count (1-100,000)');
    expect(c.api.isGenerating.value).toBe(false);
    c.dispose();
  });

  it('refuses when every field is disabled', async () => {
    const { deps, calls, toast } = makeDeps();
    const c = make(deps);
    for (const field of c.api.fields.value) c.api.updateField(field.id, { enabled: false });

    await c.api.handleGenerate();

    expect(calls.some((entry) => entry.procedure === 'generateDataV2')).toBe(false);
    expect(toast.error).toHaveBeenCalledWith('Please enable at least one field');
    c.dispose();
  });

  it('logs, toasts, abandons tracking and keeps the modal open on failure', async () => {
    const { deps, toast, modals, log } = makeDeps({ generateFails: new Error('Network error') });
    const c = make(deps);

    await c.api.handleGenerate();

    expect(toast.error).toHaveBeenCalledWith('Generation failed', { detail: 'Network error' });
    expect(log.error).toHaveBeenCalled();
    expect(c.api.isGenerating.value).toBe(false);
    expect(c.api.generateProgress.value).toBe(null);
    expect(modals.close).not.toHaveBeenCalled();
    c.dispose();
  });

  it('falls back to a generic message when the rejection is not an Error', async () => {
    const { deps, toast } = makeDeps({ generateFails: 'string error' });
    const c = make(deps);

    await c.api.handleGenerate();

    expect(toast.error).toHaveBeenCalledWith('Generation failed', { detail: 'Unknown error' });
    c.dispose();
  });

  it('cancel asks the server to stop the running operation', async () => {
    const { deps, calls } = makeDeps();
    const c = make(deps);
    await c.api.handleGenerate();

    c.api.cancel();
    await Promise.resolve();

    expect(calls.map((entry) => entry.procedure)).toEqual(['generateDataV2', 'cancelTask']);
    c.dispose();
  });

  it('closeModal closes whatever id the view passes', () => {
    const { deps, modals } = makeDeps();
    const c = make(deps);
    c.api.closeModal('modal-1');
    expect(modals.close).toHaveBeenCalledWith('modal-1');
    c.dispose();
  });
});

/** The sidecar's row of a running run. */
const runningRow = (id: string, kind: string) => ({
  id,
  kind,
  title: kind,
  progress: 40,
  progressDescription: 'Working',
  status: 'running',
  createdAt: new Date(0).toISOString(),
  cancellable: true
});

/** A cover and an uncover of the generate window on a MongoDB collection. */
describe('generateDataController — a cover and an uncover', () => {
  afterEach(() => {
    publishTopModal(null);
    resetOperationsFeed();
  });

  it('keeps the count and the fields, follows the run, and starts no second one', async () => {
    let running: string | null = null;
    const { deps, calls } = makeDeps({
      operations: () => (running === null ? [] : [runningRow(running, 'generate')])
    });
    const entry = { id: 'modal-1', props: { connectionId: 'conn-1' } };
    publishTopModal(entry);
    const first = make(deps);
    first.api.documentCount.set('250');
    const age = first.api.fields.value.find((field) => field.name === 'age');
    first.api.updateField(age!.id, { enabled: false });
    await first.api.handleGenerate();
    running = String(
      calls.find((call) => call.procedure === 'generateDataV2')?.input['operationId']
    );
    expect(first.api.isGenerating.value).toBe(true);

    publishTopModal({ id: 'logs', props: {} });
    first.dispose();
    publishTopModal(entry);
    const second = make(deps);
    await Promise.resolve();
    expect(second.api.documentCount.value).toBe('250');
    expect(second.api.fields.value.find((field) => field.name === 'age')?.enabled).toBe(false);
    expect(second.api.isGenerating.value).toBe(true);
    await second.api.handleGenerate();
    expect(calls.filter((call) => call.procedure === 'generateDataV2')).toHaveLength(1);
    second.dispose();
  });
});
