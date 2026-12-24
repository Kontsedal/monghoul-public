/**
 * The staged edits of a MongoDB result (`resultViewer.staging.ts`), driven through the result
 * viewer controller: an inline edit and a delete stage, write nothing and patch no cache; the
 * views read the result with the draft over it and every Copy reads it as read; a second edit;
 * an edit back to the value as read; the draft's refusals; Run asks first; a new result makes the
 * draft stale; the count reaches the sidecar.
 *
 * With the setting off, the default, MongoDB writes each edit as before: the last cases, and the
 * whole of `resultViewer.controller.client.test.ts`, which runs unchanged.
 */
import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import { tabGetQuery } from '@renderer/data/queries/tab';
import { createAppEvents } from '@renderer/platform/events';
import { createPendingWrites } from '@renderer/platform/services/pendingWrites';
import { resultViewerController } from '@renderer/results/resultViewer.controller';
import {
  idKeyOf,
  type WriteAuthority,
  type WriteTarget
} from '@renderer/results/resultViewer.source';
import {
  BUSY_MONGO_DRAFT_TEXT,
  createResultViewerStaging,
  DOCUMENT_GONE_TEXT,
  overlayDraft,
  type ResultViewerStaging,
  STAGED_DOCUMENT_TEXT,
  STALE_MONGO_DRAFT_TEXT,
  UNKNOWN_MONGO_DRAFT_TEXT
} from '@renderer/results/resultViewer.staging';
import {
  changeLimitText,
  DELETED_DOCUMENT_TEXT,
  orderedChanges
} from '@renderer/results/values/mongoEditDraft';
import type { QueryTab } from '@shared/types';
import { fakeCommands } from '@tests/helpers/client/fakeCommands';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/editor/formatCode', () => ({ formatCode: async (code: string) => code }));

const DOC_A = { _id: { $oid: 'aaa' }, name: 'Alice', meta: { tier: 'gold' } };
const DOC_B = { _id: { $oid: 'bbb' }, name: 'Bob', meta: { tier: 'silver' } };

const SOURCE = {
  connectionId: 'conn1',
  database: 'testdb',
  operationId: 'op-1',
  configRevision: 1,
  documents: true
};

const makeTab = (operationId = 'op-1', value: unknown = [DOC_A, DOC_B]): QueryTab =>
  ({
    id: 'tab1',
    type: 'query',
    title: 'Test',
    connectionId: 'conn1',
    dbName: 'testdb',
    order: 0,
    active: true,
    code: 'db.collection("users").find()',
    result: {
      value,
      collectionName: 'users',
      source: { ...SOURCE, operationId },
      executionTimeMs: 12
    }
  }) as QueryTab;

const BASE_TAB = makeTab();

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

function setup(options: { stageEdits?: boolean; tab?: QueryTab } = {}) {
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const clipboard = { writeText: vi.fn(async (_text: string) => {}) };
  const confirm = { ask: vi.fn(async (_options: { title: string }) => true) };
  const mk = () => ({ mutate: vi.fn(async (_vars?: unknown) => ({})) });
  const trpc = {
    tab: {
      setViewType: mk(),
      setPinnedColumns: mk(),
      setTableConfig: mk(),
      setTreeConfig: mk(),
      setPreviewDrawer: mk(),
      setPageSize: mk(),
      saveChartConfig: mk(),
      execute: mk(),
      get: { query: vi.fn(async () => options.tab ?? BASE_TAB) },
      addQuery: { mutate: vi.fn(async (_vars: unknown) => ({ id: 'generated-tab' })) },
      executeGenerated: { mutate: vi.fn(async (_vars: unknown) => ({ success: true })) }
    },
    providerMutations: { setPending: mk() },
    uiState: {
      getDefaultResultView: { query: vi.fn(async () => null) },
      setDefaultResultView: { mutate: vi.fn(async () => {}) }
    },
    providerProfiles: {
      list: { query: () => new Promise<never>(() => {}) },
      get: { query: () => new Promise<never>(() => {}) }
    },
    connectionTree: { getDbSchemas: { query: vi.fn(() => new Promise<never>(() => {})) } },
    databaseMap: { getHints: { query: vi.fn(() => new Promise<never>(() => {})) } }
  };
  const deps: Record<string, unknown> = {
    trpc,
    queryClient: {} as never,
    events: createAppEvents(),
    toast,
    clipboard,
    tips: { show: vi.fn() },
    confirm,
    features: { isVisible: () => true },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => Date.now(),
    kv: { get: () => null, set: () => {} },
    searchWorker: { build: () => () => {} },
    pendingWrites: createPendingWrites(),
    modals: { openRegistry: vi.fn(), close: vi.fn(), closeAll: vi.fn() },
    editorBuffer: { getCode: () => undefined, querySelection: () => undefined }
  };
  deps['commands'] = fakeCommands(() => deps);

  const tabSignal = signal<QueryTab>(options.tab ?? BASE_TAB);
  const recordSignal = signal<QueryTab | null>(options.tab ?? BASE_TAB);
  const c = createTestController(resultViewerController, {
    deps: deps as never,
    props: {
      tab: tabSignal,
      record: recordSignal,
      resultFullscreen: signal(null),
      onResultFullscreenChange: vi.fn()
    } as never
  });
  const patches = vi.fn();
  vi.spyOn(tabGetQuery, 'write').mockImplementation((() => patches()) as never);
  const confirmDelete = vi.fn(async () => true);
  c.api.setConfirmDelete(confirmDelete);
  profilesQuery.setData(
    () =>
      [
        {
          id: 'conn1',
          name: 'Local',
          configRevision: 1,
          ...((options.stageEdits ?? true) ? { stageEdits: true } : {})
        }
      ] as never
  );

  const setTab = (tab: QueryTab) => {
    tabSignal.set(tab);
    recordSignal.set(tab);
  };
  /** One inline edit as a view starts it: the cell's path and the value it shows. */
  const edit = async (path: string, shown: unknown, next: unknown) => {
    c.api.onValueEdit(path, shown);
    c.api.onEditValueChange(next);
    await c.api.onSaveAndClose();
  };
  const shown = () => c.api.shownValue.peek() as Record<string, unknown>[];
  const openRegistry = (deps['modals'] as { openRegistry: ReturnType<typeof vi.fn> }).openRegistry;
  return {
    c,
    trpc,
    toast,
    clipboard,
    confirm,
    confirmDelete,
    patches,
    setTab,
    edit,
    shown,
    openRegistry
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('staged MongoDB edits (Stage edits on)', () => {
  it('a table, a tree and a nested viewer edit stages: no write, no cache patch', async () => {
    const t = setup();
    expect(t.c.api.staging.commit.peek()).toBe('Stage');
    // The table's and the tree's cell path, and the nested viewer's path inside a value: all
    // three views call `handleValueEdit`.
    await t.edit('doc[0].name', 'Alice', 'Ann');
    await t.edit('doc[1].meta.tier', 'silver', 'bronze');
    expect(t.trpc.tab.executeGenerated.mutate).not.toHaveBeenCalled();
    expect(t.patches).not.toHaveBeenCalled();
    expect(t.c.api.editingState.peek()).toBeNull();
    expect(t.c.api.staging.count.peek()).toBe(2);
    expect(t.shown()[0]).toMatchObject({ name: 'Ann' });
    expect(t.shown()[1]).toMatchObject({ meta: { tier: 'bronze' } });
    // The result as read is not changed.
    expect(DOC_A.name).toBe('Alice');
    expect((t.c.api.tab.peek().result?.value as unknown[] | undefined)?.[0]).toBe(DOC_A);
    t.c.dispose();
  });

  it('Copy reads the document as read, and Copy draft copies the apply script', async () => {
    const t = setup();
    await t.edit('doc[0].name', 'Alice', 'Ann');
    const target = t.c.api.resultActions.target('cell', {
      row: { index: 0, document: t.shown()[0]! },
      field: { path: 'name', editPath: 'doc[0].name', key: 'name', value: 'Ann', complex: false }
    });
    expect(t.c.api.resultActions.menu.dispatch('mongodb.document.copy', target)).toBe(true);
    expect(t.c.api.resultActions.menu.dispatch('result.copyValue', target)).toBe(true);
    await flush();
    const copies = t.clipboard.writeText.mock.calls.map(([text]) => text);
    expect(copies[0]).toContain('"Alice"');
    expect(copies[0]).not.toContain('Ann');
    expect(copies[1]).toBe('Alice');
    await t.c.api.staging.copyDraft();
    const script = t.clipboard.writeText.mock.calls.at(-1)?.[0] ?? '';
    expect(script).toContain('updateOne');
    expect(script).toContain('"Ann"');
    t.c.dispose();
  });

  it('Clone, Insert, Show Diff, Filter by This Value and the preview drawer read the document as read', async () => {
    const t = setup();
    await t.edit('doc[0].name', 'Alice', 'Ann');
    const shownA = t.shown()[0]!;
    const target = t.c.api.resultActions.target('cell', {
      row: { index: 0, document: shownA },
      field: { path: 'name', editPath: 'doc[0].name', key: 'name', value: 'Ann', complex: false }
    });
    const { menu } = t.c.api.resultActions;
    const row = t.c.api.resultActions.target('row', { row: { index: 0, document: shownA } });
    expect(menu.dispatch('mongodb.document.clone', row)).toBe(true);
    expect(menu.dispatch('mongodb.document.insert', row)).toBe(true);
    expect(menu.dispatch('mongodb.document.filterByValue', target)).toBe(true);
    await flush();
    const codes = t.trpc.tab.addQuery.mutate.mock.calls.map(
      ([input]) => (input as { code: string }).code
    );
    expect(codes).toHaveLength(3);
    for (const code of codes) {
      expect(code).toContain('Alice');
      expect(code).not.toContain('Ann');
    }
    t.c.api.resultActions.showDiff([shownA, DOC_B]);
    const diff = vi.mocked(t.openRegistry).mock.calls.find(([id]) => id === 'document-diff');
    expect((diff?.[1] as { documents: unknown[] } | undefined)?.documents[0]).toBe(DOC_A);
    t.c.api.onFocusedDocChange(shownA, 0);
    expect(t.c.api.previewDoc.peek()).toBe(DOC_A);
    t.c.dispose();
  });

  it('marks a staged field and a staged delete for the views, by `_id` key', async () => {
    const t = setup();
    expect(t.c.api.staging.marks.peek().size).toBe(0);
    await t.edit('doc[0].meta.tier', 'gold', 'bronze');
    await t.c.api.onDeleteDocument(1, DOC_B);
    const marks = t.c.api.staging.marks.peek();
    expect([...(marks.get('{"$oid":"aaa"}')?.paths ?? [])]).toEqual(['meta.tier']);
    expect([...(marks.get('{"$oid":"aaa"}')?.columns ?? [])]).toEqual(['meta']);
    expect(marks.get('{"$oid":"bbb"}')?.deleted).toBe(true);
    // A new result shows as read: the stale draft marks nothing on it.
    t.setTab(makeTab('op-2'));
    expect(t.c.api.staging.marks.peek().size).toBe(0);
    t.c.dispose();
  });

  it('a second edit opens with the staged value; an edit back to the value as read empties the draft', async () => {
    const t = setup();
    await t.edit('doc[0].name', 'Alice', 'Ann');
    t.c.api.onValueEdit('doc[0].name', t.shown()[0]!['name']);
    expect(t.c.api.editingState.peek()?.value).toBe('Ann');
    t.c.api.onEditValueChange('Alice');
    await t.c.api.onSaveAndClose();
    expect(t.c.api.staging.count.peek()).toBe(0);
    expect(t.shown()[0]).toBe(DOC_A);
    t.c.dispose();
  });

  it('a delete stages with no confirm; an edit of a deleted document is refused with words', async () => {
    const t = setup();
    const outcome = await t.c.api.onDeleteDocument(0, DOC_A);
    expect(outcome).toEqual({ deleted: true });
    expect(t.confirmDelete).not.toHaveBeenCalled();
    expect(t.trpc.tab.executeGenerated.mutate).not.toHaveBeenCalled();
    expect(t.patches).not.toHaveBeenCalled();
    expect(t.c.api.staging.count.peek()).toBe(1);
    // The deleted document stays in the shown result (the views mark it later).
    expect(t.shown()).toHaveLength(2);
    expect(t.c.api.editRefusal('doc[0].name')).toBe(DELETED_DOCUMENT_TEXT);
    t.c.api.onValueEdit('doc[0].name', 'Alice');
    expect(t.c.api.editingState.peek()).toBeNull();
    expect(t.toast.info).toHaveBeenCalledWith('Editing unavailable', {
      detail: DELETED_DOCUMENT_TEXT
    });
    t.c.dispose();
  });

  it("the draft's limit reaches the user: a delete over 100 changes stages nothing", async () => {
    const docs = Array.from({ length: 101 }, (_, i) => ({ _id: `id${i}`, n: i }));
    const t = setup({ tab: makeTab('op-1', docs) });
    const outcome = await t.c.api.onDeleteDocuments(docs);
    expect(outcome).toEqual({ deleted: false });
    expect(t.toast.warning).toHaveBeenCalledWith('Cannot delete', {
      detail: changeLimitText(100)
    });
    expect(t.c.api.staging.count.peek()).toBe(0);
    t.c.dispose();
  });

  it('Edit Document, Edit Field and Unset Field of a staged document say why they cannot run', async () => {
    const t = setup();
    await t.edit('doc[0].name', 'Alice', 'Ann');
    const target = t.c.api.resultActions.target('cell', {
      row: { index: 0, document: t.shown()[0]! },
      field: { path: 'name', editPath: 'doc[0].name', key: 'name', value: 'Ann', complex: false }
    });
    for (const id of [
      'mongodb.document.edit',
      'mongodb.document.editFieldInTab',
      'mongodb.document.unsetField'
    ]) {
      expect(t.c.api.resultActions.menu.availability(id, target)).toEqual({
        ok: false,
        reason: STAGED_DOCUMENT_TEXT
      });
    }
    // Mod+E reaches the handler with no menu: it says the same.
    t.c.api.onEditDocument(0, t.shown()[0]!);
    expect(t.toast.warning).toHaveBeenCalledWith('Cannot edit', { detail: STAGED_DOCUMENT_TEXT });
    expect(t.trpc.tab.addQuery.mutate).not.toHaveBeenCalled();
    // Another document still opens its tab.
    const other = t.c.api.resultActions.target('row', { row: { index: 1, document: DOC_B } });
    expect(t.c.api.resultActions.menu.availability('mongodb.document.edit', other)).toEqual({
      ok: true
    });
    t.c.dispose();
  });

  it('Run asks before it drops the draft', async () => {
    const t = setup();
    await t.edit('doc[0].name', 'Alice', 'Ann');
    t.confirm.ask.mockImplementation(async () => false);
    t.c.api.onRunQuery();
    await flush();
    await flush();
    expect(t.confirm.ask).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Pending Grid Changes' })
    );
    expect(t.trpc.tab.execute.mutate).not.toHaveBeenCalled();
    expect(t.c.api.staging.count.peek()).toBe(1);
    t.c.dispose();
  });

  it('a new result from elsewhere makes the draft stale: it keeps its changes and takes no new one', async () => {
    const t = setup();
    await t.edit('doc[0].name', 'Alice', 'Ann');
    t.setTab(makeTab('op-2'));
    expect(t.c.api.staging.stale.peek()).toBe(true);
    expect(t.c.api.staging.count.peek()).toBe(1);
    // The new result shows as read: the draft was staged on another one.
    expect(t.shown()[0]).toBe(DOC_A);
    expect(t.c.api.editRefusal('doc[1].name')).toBe(STALE_MONGO_DRAFT_TEXT);
    t.c.api.staging.discard();
    expect([t.c.api.staging.count.peek(), t.c.api.staging.stale.peek()]).toEqual([0, false]);
    t.c.dispose();
  });

  it('reports the count to the sidecar, so a tab close by an assistant refuses', async () => {
    const t = setup();
    await t.edit('doc[0].name', 'Alice', 'Ann');
    await flush();
    expect(t.trpc.providerMutations.setPending.mutate).toHaveBeenLastCalledWith({
      tabId: 'tab1',
      count: 1
    });
    t.c.api.staging.discard();
    await flush();
    expect(t.trpc.providerMutations.setPending.mutate).toHaveBeenLastCalledWith({
      tabId: 'tab1',
      count: 0
    });
    t.c.dispose();
  });
});

describe('Stage edits off, the default', () => {
  it('a connection with the setting off writes the edit as today', async () => {
    const t = setup({ stageEdits: false });
    expect(t.c.api.staging.commit.peek()).toBe('Save');
    await t.edit('doc[0].name', 'Alice', 'Ann');
    expect(t.trpc.tab.executeGenerated.mutate).toHaveBeenCalledTimes(1);
    expect(t.c.api.staging.count.peek()).toBe(0);
    t.c.dispose();
  });

  it('a delete asks its confirm and writes; the draft stays empty, and its first report says 0', async () => {
    const t = setup({ stageEdits: false });
    await t.c.api.onDeleteDocument(1, DOC_B);
    expect(t.confirmDelete).toHaveBeenCalledTimes(1);
    expect(t.trpc.tab.executeGenerated.mutate).toHaveBeenCalledTimes(1);
    expect(t.c.api.staging.count.peek()).toBe(0);
    await flush();
    // A count a reloaded window left behind ends.
    expect(t.trpc.providerMutations.setPending.mutate).toHaveBeenCalledWith({
      tabId: 'tab1',
      count: 0
    });
    t.c.dispose();
  });
});

describe('overlayDraft', () => {
  it('clones only the documents the draft changes, with each new value as Extended JSON', () => {
    const draft = {
      source: {
        generation: 'op-1',
        connectionId: 'c',
        dbName: 'd',
        collection: 'users',
        configRevision: 1
      },
      updates: new Map([
        [
          JSON.stringify(DOC_B._id),
          {
            documentId: DOC_B._id,
            fields: new Map([
              [
                'meta.tier',
                {
                  path: 'meta.tier',
                  editPath: 'meta.tier',
                  before: { kind: 'value' as const, value: 'silver' },
                  after: { value: '5', type: 'int32' as const }
                }
              ]
            ])
          }
        ]
      ]),
      deletes: new Map()
    };
    const shown = overlayDraft([DOC_A, DOC_B], draft) as Record<string, unknown>[];
    expect(shown[0]).toBe(DOC_A);
    expect(shown[1]).toEqual({ ...DOC_B, meta: { tier: { $numberInt: '5' } } });
    expect(DOC_B.meta.tier).toBe('silver');
    // A result of one document is the document.
    expect(overlayDraft(DOC_B, draft)).toEqual(shown[1]);
  });
});

describe('the draft on its own: busy, stale and a target that cannot write', () => {
  const TARGET = {
    connectionId: 'conn1',
    dbName: 'testdb',
    configRevision: 1,
    collectionName: 'users',
    connectionName: 'Local',
    writeProtection: undefined,
    stageEdits: true
  } as WriteTarget;
  const KEY_A = idKeyOf(DOC_A) as string;
  const KEY_B = idKeyOf(DOC_B) as string;

  function mount(options: { copyFails?: boolean; setPendingFails?: number } = {}) {
    const resultValue = signal<unknown>([DOC_A, DOC_B]);
    const generation = signal('op-1');
    const writeAuthority = signal<WriteAuthority>({ ok: true, target: TARGET });
    let failures = options.setPendingFails ?? 0;
    const setPending = vi.fn(async (_input: { tabId: string; count: number }) => {
      if (failures > 0) {
        failures -= 1;
        throw new Error('sidecar busy');
      }
    });
    const toast = { success: vi.fn(), error: vi.fn() };
    const clipboard = {
      writeText: vi.fn(async (_text: string) => {
        if (options.copyFails) throw new Error('denied');
      })
    };
    const c = createTestController(
      defineController((ctx) =>
        createResultViewerStaging(ctx, {
          tabId: () => 'tab1',
          resultValue,
          generation,
          writeAuthority
        })
      ),
      {
        deps: {
          trpc: { providerMutations: { setPending: { mutate: setPending } } },
          toast,
          clipboard
        } as never,
        props: undefined as never
      }
    );
    return { s: c.api, resultValue, generation, writeAuthority, setPending, toast, clipboard, c };
  }

  const editName = (s: ResultViewerStaging, value = 'Ann', idKey = KEY_A) =>
    s.stageEdit({
      documentId: DOC_A._id,
      idKey,
      fieldPath: 'name',
      after: { value, type: 'string' }
    });

  it('while a review or an apply holds the draft, every change refuses and Discard keeps it', () => {
    const m = mount();
    expect(editName(m.s)).toBeNull();
    m.s.setBusy(true);
    expect(m.s.busy.peek()).toBe(true);
    expect(editName(m.s, 'Other')).toBe(BUSY_MONGO_DRAFT_TEXT);
    expect(m.s.stageDeletes([DOC_B])).toBe(BUSY_MONGO_DRAFT_TEXT);
    expect(m.s.editRefusal(0)).toBe(BUSY_MONGO_DRAFT_TEXT);
    expect(m.s.revertField(KEY_A, 'name')).toBe(BUSY_MONGO_DRAFT_TEXT);
    expect(m.s.undoDeletion(KEY_A)).toBe(BUSY_MONGO_DRAFT_TEXT);
    m.s.discard();
    expect(m.s.count.peek()).toBe(1);
    m.s.setBusy(false);
    m.s.discard();
    expect(m.s.count.peek()).toBe(0);
    m.c.dispose();
  });

  it('a new result makes a held draft stale, and its words say so; Discard ends it', () => {
    const m = mount();
    expect(editName(m.s)).toBeNull();
    m.generation.set('op-2');
    expect(m.s.stale.peek()).toBe(true);
    expect(m.s.staleText.peek()).toBe(STALE_MONGO_DRAFT_TEXT);
    expect(editName(m.s, 'Other')).toBe(STALE_MONGO_DRAFT_TEXT);
    expect(m.s.editRefusal(0)).toBe(STALE_MONGO_DRAFT_TEXT);
    // The draft is not the shown result's: the view shows the result as read.
    expect(m.s.shownValue.peek()).toEqual([DOC_A, DOC_B]);
    m.s.discard();
    expect(m.s.stale.peek()).toBe(false);
    expect(m.s.staleText.peek()).toBeUndefined();
    m.c.dispose();
  });

  it('an unknown outcome says the draft may be written in part', () => {
    const m = mount();
    // With no change, an unknown outcome leaves nothing stale.
    m.s.markStale();
    expect(m.s.stale.peek()).toBe(false);
    expect(editName(m.s)).toBeNull();
    m.s.markStale();
    expect(m.s.staleText.peek()).toBe(UNKNOWN_MONGO_DRAFT_TEXT);
    expect(editName(m.s, 'Other')).toBe(UNKNOWN_MONGO_DRAFT_TEXT);
    m.c.dispose();
  });

  it('a target that turns unable to write makes the draft stale; with no draft its reason refuses', () => {
    const m = mount();
    m.writeAuthority.set({ ok: false, reason: 'The connection changed. Run the query again.' });
    expect(editName(m.s)).toBe('The connection changed. Run the query again.');
    expect(m.s.staging.peek()).toBe(false);
    m.writeAuthority.set({ ok: true, target: TARGET });
    expect(editName(m.s)).toBeNull();
    m.writeAuthority.set({ ok: false, reason: 'The connection changed. Run the query again.' });
    expect(m.s.stale.peek()).toBe(true);
    expect(m.s.count.peek()).toBe(1);
    m.c.dispose();
  });

  it('an empty draft of an older result goes; a document no longer in the result refuses', () => {
    const m = mount();
    expect(editName(m.s)).toBeNull();
    expect(editName(m.s, 'Alice')).toBeNull();
    expect(m.s.count.peek()).toBe(0);
    expect(m.s.draft.peek()).not.toBeNull();
    m.generation.set('op-2');
    expect(m.s.draft.peek()).toBeNull();
    expect(m.s.stale.peek()).toBe(false);
    m.resultValue.set([DOC_B]);
    expect(editName(m.s)).toBe(DOCUMENT_GONE_TEXT);
    m.c.dispose();
  });

  it('Revert of a parent field takes back the staged fields under it, and only those', () => {
    const m = mount();
    const at = (fieldPath: string, value: string) =>
      m.s.stageEdit({
        documentId: DOC_A._id,
        idKey: KEY_A,
        fieldPath,
        after: { value, type: 'string' }
      });
    expect(at('meta.tier', 'bronze')).toBeNull();
    expect(at('name', 'Ann')).toBeNull();
    expect(m.s.stagedAt(0, 'meta.tier')).toBe(true);
    expect(m.s.stagedAt(1, 'name')).toBe(false);
    expect(m.s.revertField(KEY_A, 'meta')).toBeNull();
    expect(m.s.stagedAt(0, 'meta.tier')).toBe(false);
    expect(m.s.stagedAt(0, 'name')).toBe(true);
    // A path that only starts with the same letters is another field.
    expect(m.s.revertField(KEY_A, 'nam')).toBeNull();
    expect(m.s.stagedAt(0, 'name')).toBe(true);
    m.c.dispose();
  });

  it("the review's Discard of a change takes back a delete or a document's fields", () => {
    const m = mount();
    expect(editName(m.s)).toBeNull();
    expect(m.s.stageDeletes([DOC_B])).toBeNull();
    const held = m.s.draft.peek();
    if (!held) throw new Error('no draft');
    const [deletion, update] = orderedChanges(held);
    expect(deletion?.kind).toBe('delete');
    expect(m.s.dropChange(deletion!)).toBeNull();
    expect(m.s.draft.peek()?.deletes.size).toBe(0);
    expect(m.s.dropChange(update!)).toBeNull();
    expect(m.s.count.peek()).toBe(0);
    m.c.dispose();
  });

  it('a delete of the shown documents marks the documents as read, not with their staged values', () => {
    const m = mount();
    expect(editName(m.s)).toBeNull();
    const shown = (m.s.shownValue.peek() as Record<string, unknown>[])[0]!;
    expect(shown['name']).toBe('Ann');
    expect(m.s.stageDeletes([shown])).toBeNull();
    expect(m.s.draft.peek()?.deletes.get(KEY_A)?.document).toEqual(DOC_A);
    expect(m.s.editRefusal(0)).toBe(DELETED_DOCUMENT_TEXT);
    expect(m.s.documentRefusal(DOC_A)).toBe(STAGED_DOCUMENT_TEXT);
    expect(m.s.documentRefusal({ name: 'no id' })).toBeUndefined();
    m.c.dispose();
  });

  it('the applied changes leave the draft; the rest stay', () => {
    const m = mount();
    expect(editName(m.s)).toBeNull();
    expect(m.s.stageDeletes([DOC_B])).toBeNull();
    m.s.removeApplied([]);
    expect(m.s.count.peek()).toBe(2);
    m.s.removeApplied([KEY_B]);
    expect(m.s.count.peek()).toBe(1);
    expect(m.s.draft.peek()?.updates.has(KEY_A)).toBe(true);
    m.c.dispose();
  });

  it('a change that leaves the draft takes its not-applied mark with it', () => {
    const m = mount();
    expect(editName(m.s)).toBeNull();
    expect(
      m.s.stageEdit({
        documentId: DOC_B._id,
        idKey: KEY_B,
        fieldPath: 'name',
        after: { value: 'Rob', type: 'string' }
      })
    ).toBeNull();
    const conflict = { reason: 'Another client changed it.', conflict: true };
    m.s.setNotApplied(
      new Map([
        [KEY_A, conflict],
        [KEY_B, conflict]
      ])
    );
    expect(m.s.marks.peek().get(KEY_A)?.conflict).toBe(true);
    expect(m.s.revertField(KEY_A, 'name')).toBeNull();
    expect(m.s.marks.peek().get(KEY_A)).toBeUndefined();
    expect(m.s.marks.peek().get(KEY_B)?.conflict).toBe(true);
    // Staged again, the document is a new change, with no mark of the old apply.
    expect(editName(m.s)).toBeNull();
    expect(m.s.marks.peek().get(KEY_A)?.conflict).toBe(false);
    m.c.dispose();
  });

  it('Copy draft with nothing staged copies nothing; a refused copy says so', async () => {
    const m = mount({ copyFails: true });
    await m.s.copyDraft();
    expect(m.clipboard.writeText).not.toHaveBeenCalled();
    expect(editName(m.s)).toBeNull();
    await m.s.copyDraft();
    expect(m.clipboard.writeText).toHaveBeenCalledWith(expect.stringContaining('users'));
    expect(m.toast.error).toHaveBeenCalledWith('Failed to copy to clipboard');
    expect(m.toast.success).not.toHaveBeenCalled();
    m.c.dispose();
  });

  it('a pending count the sidecar did not take is sent again after a pause', async () => {
    vi.useFakeTimers();
    try {
      const m = mount({ setPendingFails: 1 });
      await vi.advanceTimersByTimeAsync(0);
      expect(m.setPending).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(2000);
      expect(m.setPending).toHaveBeenCalledTimes(2);
      expect(m.setPending).toHaveBeenLastCalledWith({ tabId: 'tab1', count: 0 });
      // A count that changed while it waited is not sent twice.
      m.setPending.mockRejectedValueOnce(new Error('sidecar busy'));
      expect(editName(m.s)).toBeNull();
      await vi.advanceTimersByTimeAsync(0);
      expect(editName(m.s, 'Alice')).toBeNull();
      await vi.advanceTimersByTimeAsync(2000);
      expect(m.setPending.mock.calls.map(([input]) => input.count)).toEqual([0, 0, 1, 0]);
      m.c.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
