/**
 * Review and Apply of a MongoDB result's staged edits (`resultViewer.stagedApply.ts`), driven
 * through the result viewer controller: the review's rows; a discard in the review; an apply
 * that wrote each change patches the cache and empties the draft; a conflict keeps its change
 * with its mark and reason; a throw in the middle; an unknown outcome makes the draft stale; a
 * delete makes Apply open the review; Write Protection asks once and a refusal keeps the draft;
 * the write goes to the draft's source; Stop; the review key.
 */
import { signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import { tabGetQuery } from '@renderer/data/queries/tab';
import { createAppEvents } from '@renderer/platform/events';
import type {
  MutationReviewChoice,
  MutationReviewView
} from '@renderer/platform/services/mutationReview';
import { createPendingWrites } from '@renderer/platform/services/pendingWrites';
import { resultViewerController } from '@renderer/results/resultViewer.controller';
import { UNKNOWN_MONGO_DRAFT_TEXT } from '@renderer/results/resultViewer.staging';
import { CONFLICT_TEXT, NOT_SENT_TEXT } from '@renderer/results/values/stagedApplyCodegen';
import type { QueryTab } from '@shared/types';
import { fakeCommands } from '@tests/helpers/client/fakeCommands';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/editor/formatCode', () => ({ formatCode: async (code: string) => code }));

const DOC_A = { _id: { $oid: 'aaa' }, name: 'Alice', meta: { tier: 'gold' } };
const DOC_B = { _id: { $oid: 'bbb' }, name: 'Bob', meta: { tier: 'silver' } };
const DOC_C = { _id: 'c', name: 'Cid' };

/** The rows came from `conn1`/`testdb`; the tab may point elsewhere now. */
const makeTab = (over: Partial<QueryTab> = {}): QueryTab =>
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
      value: [DOC_A, DOC_B, DOC_C],
      collectionName: 'users',
      source: {
        connectionId: 'conn1',
        database: 'testdb',
        operationId: 'op-1',
        configRevision: 3,
        documents: true
      },
      executionTimeMs: 12
    },
    ...over
  }) as QueryTab;

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

type Answer = { success: boolean; error?: string; result?: unknown };

function setup(options: { tab?: QueryTab; writeProtection?: unknown } = {}) {
  const tab = options.tab ?? makeTab();
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const clipboard = { writeText: vi.fn(async (_text: string) => {}) };
  const confirm = { ask: vi.fn(async (_options: { title: string }) => true) };
  const shows: MutationReviewView[] = [];
  const choices: MutationReviewChoice[] = [];
  const mutationReview = {
    show: vi.fn(async (view: MutationReviewView) => {
      shows.push(view);
      return choices.shift() ?? 'back';
    }),
    close: vi.fn()
  };
  const mk = () => ({ mutate: vi.fn(async (_vars?: unknown) => ({})) });
  let answer: (vars: Record<string, unknown>) => Promise<Answer> = async () => ({
    success: true,
    result: { done: [] }
  });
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
      get: { query: vi.fn(async () => tab) },
      addQuery: { mutate: vi.fn(async (_vars: unknown) => ({ id: 'generated-tab' })) },
      executeGenerated: {
        mutate: vi.fn((vars: Record<string, unknown>) => answer(vars))
      }
    },
    operations: { cancelTask: mk() },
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
  const events = createAppEvents();
  const deps: Record<string, unknown> = {
    trpc,
    queryClient: {} as never,
    events,
    toast,
    clipboard,
    tips: { show: vi.fn() },
    confirm,
    mutationReview,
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

  const c = createTestController(resultViewerController, {
    deps: deps as never,
    props: {
      tab: signal<QueryTab>(tab),
      record: signal<QueryTab | null>(tab),
      resultFullscreen: signal(null),
      onResultFullscreenChange: vi.fn()
    } as never
  });
  // The cache: each patch applies to the tab it holds, so a test reads what the apply wrote.
  let cached: QueryTab = tab;
  const patches = vi.fn();
  vi.spyOn(tabGetQuery, 'write').mockImplementation(((
    _key: unknown,
    updater: (old: QueryTab) => QueryTab
  ) => {
    cached = updater(cached);
    patches();
  }) as never);
  c.api.setConfirmDelete(vi.fn(async () => true));
  profilesQuery.setData(
    () =>
      [
        {
          id: 'conn1',
          name: 'Local',
          configRevision: 3,
          stageEdits: true,
          ...(options.writeProtection ? { writeProtection: options.writeProtection } : {})
        },
        { id: 'conn2', name: 'Other', configRevision: 1 }
      ] as never
  );

  const edit = async (path: string, shown: unknown, next: unknown) => {
    c.api.onValueEdit(path, shown);
    c.api.onEditValueChange(next);
    await c.api.onSaveAndClose();
  };
  return {
    c,
    trpc,
    toast,
    confirm,
    events,
    mutationReview,
    shows,
    choices,
    patches,
    edit,
    cached: () => cached,
    answerWith: (next: (vars: Record<string, unknown>) => Promise<Answer>) => {
      answer = next;
    },
    sent: () => trpc.tab.executeGenerated.mutate.mock.calls.map(([vars]) => vars)
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

const docs = (tab: QueryTab) => tab.result?.value as Record<string, unknown>[];

describe('the review', () => {
  it('names the collection and lists each change: deletes first, then updates, each one statement', async () => {
    const t = setup();
    await t.edit('doc[0].name', 'Alice', 'Ann');
    await t.c.api.onDeleteDocument(2, DOC_C);
    await t.c.api.stagedApply.review();
    expect(t.shows).toHaveLength(1);
    const view = t.shows[0]!;
    expect(view).toMatchObject({
      relation: 'users',
      database: 'testdb',
      connectionName: 'Local',
      counts: { updates: 1, deletes: 1, inserts: 0 },
      providerId: 'mongodb',
      transaction: false
    });
    expect(view.expiresAt).toBeUndefined();
    const [deleted, updated] = view.changes;
    expect(deleted).toMatchObject({ changeIndex: 0, kind: 'delete', target: '"c"' });
    expect(deleted?.values).toEqual([
      { column: 'name', type: '', value: { kind: 'value', text: '"Cid"' } }
    ]);
    expect(updated).toMatchObject({
      changeIndex: 1,
      kind: 'update',
      target: 'ObjectId("aaa")',
      cells: [
        {
          column: 'name',
          type: 'String',
          before: { kind: 'value', text: '"Alice"' },
          after: { kind: 'value', text: '"Ann"' }
        }
      ]
    });
    expect(view.statements.map((s) => s.sql)).toEqual([
      expect.stringContaining('.deleteOne({ _id: "c" })'),
      expect.stringContaining('.updateOne({ _id: ObjectId("aaa"), "name": ')
    ]);
    // Back keeps the draft and writes nothing.
    expect(t.trpc.tab.executeGenerated.mutate).not.toHaveBeenCalled();
    expect(t.c.api.staging.count.peek()).toBe(2);
    expect(t.c.api.staging.busy.peek()).toBe(false);
    t.c.dispose();
  });

  it("puts the updated paths before a deleted document's fields, so an update's cell is in sight", async () => {
    const t = setup();
    await t.edit('doc[1].meta.tier', 'silver', 'gold');
    await t.c.api.onDeleteDocument(0, DOC_A);
    await t.c.api.stagedApply.review();
    expect(t.shows[0]?.columns?.map((column) => column.name)).toEqual([
      'meta.tier',
      'name',
      'meta'
    ]);
    t.c.dispose();
  });

  it('Discard on a row takes that change out and shows the rest; the last discard closes it', async () => {
    const t = setup();
    await t.edit('doc[0].name', 'Alice', 'Ann');
    await t.edit('doc[1].name', 'Bob', 'Bo');
    t.choices.push({ discard: 0 }, { discard: 0 });
    await t.c.api.stagedApply.review();
    expect(t.shows.map((view) => view.changes.length)).toEqual([2, 1]);
    expect(t.shows[1]?.changes[0]?.target).toBe('ObjectId("bbb")');
    expect(t.c.api.staging.count.peek()).toBe(0);
    expect(t.mutationReview.close).toHaveBeenCalled();
    expect(t.trpc.tab.executeGenerated.mutate).not.toHaveBeenCalled();
    t.c.dispose();
  });

  it('Apply in the review applies the draft', async () => {
    const t = setup();
    await t.edit('doc[0].name', 'Alice', 'Ann');
    t.answerWith(async () => ({ success: true, result: { done: [1] } }));
    t.choices.push('apply');
    await t.c.api.stagedApply.review();
    expect(t.trpc.tab.executeGenerated.mutate).toHaveBeenCalledOnce();
    expect(t.c.api.staging.count.peek()).toBe(0);
    t.c.dispose();
  });
});

describe('the apply', () => {
  it('each change applied: the cache holds the new values, the deleted document goes, the draft empties', async () => {
    const t = setup();
    await t.edit('doc[0].meta.tier', 'gold', 'platinum');
    await t.edit('doc[1].name', 'Bob', 'Bo');
    t.answerWith(async () => ({ success: true, result: { done: [1, 1] } }));
    await t.c.api.stagedApply.applyNow();
    // One script for both changes, with no dialog.
    expect(t.mutationReview.show).not.toHaveBeenCalled();
    expect(t.trpc.tab.executeGenerated.mutate).toHaveBeenCalledOnce();
    expect(t.sent()[0]?.['code']).toContain('done.push');
    expect(docs(t.cached())[0]).toMatchObject({ meta: { tier: 'platinum' } });
    expect(docs(t.cached())[1]).toMatchObject({ name: 'Bo' });
    expect(t.c.api.staging.count.peek()).toBe(0);
    expect(t.c.api.stagedApply.outcome.peek()).toEqual({ kind: 'applied', count: 2 });
    // The cache patch is no new result: the view stays and the generation holds.
    expect(t.c.api.resultGeneration.peek()).toBe('op-1');
    t.c.api.stagedApply.dismissOutcome();
    expect(t.c.api.stagedApply.outcome.peek()).toBeNull();
    t.c.dispose();
  });

  it('a delete in the draft makes Apply open the review, which replaces the delete confirm', async () => {
    const t = setup();
    await t.c.api.onDeleteDocument(2, DOC_C);
    t.answerWith(async () => ({ success: true, result: { done: [1] } }));
    t.choices.push('apply');
    await t.c.api.stagedApply.applyNow();
    expect(t.mutationReview.show).toHaveBeenCalledOnce();
    expect(docs(t.cached()).map((d) => d['name'])).toEqual(['Alice', 'Bob']);
    expect(t.c.api.staging.count.peek()).toBe(0);
    t.c.dispose();
  });

  it('a conflict keeps that change with its mark and its reason; the applied one leaves', async () => {
    const t = setup();
    await t.edit('doc[0].name', 'Alice', 'Ann');
    await t.edit('doc[1].name', 'Bob', 'Bo');
    t.answerWith(async () => ({ success: true, result: { done: [0, 1] } }));
    await t.c.api.stagedApply.applyNow();
    expect(t.c.api.staging.count.peek()).toBe(1);
    expect(t.c.api.staging.stale.peek()).toBe(false);
    expect(t.c.api.staging.marks.peek().get('{"$oid":"aaa"}')?.conflict).toBe(true);
    expect(docs(t.cached())[0]).toMatchObject({ name: 'Alice' });
    expect(docs(t.cached())[1]).toMatchObject({ name: 'Bo' });
    const outcome = t.c.api.stagedApply.outcome.peek();
    expect(outcome).toMatchObject({
      kind: 'partial',
      unknown: false,
      text: '1 change was not applied.'
    });
    expect(outcome?.kind === 'partial' && outcome.partial.changes).toEqual([
      expect.objectContaining({
        status: 'not-applied',
        detail: CONFLICT_TEXT,
        target: 'ObjectId("aaa")'
      }),
      expect.objectContaining({ status: 'applied', detail: null })
    ]);
    // Discard ends the conflict's mark and the line.
    t.c.api.staging.discard();
    await flush();
    expect(t.c.api.staging.marks.peek().size).toBe(0);
    expect(t.c.api.stagedApply.outcome.peek()).toBeNull();
    t.c.dispose();
  });

  it('a throw in the middle: applied, not applied with the reason, and not sent', async () => {
    const t = setup();
    await t.edit('doc[0].name', 'Alice', 'Ann');
    await t.edit('doc[1].name', 'Bob', 'Bo');
    await t.edit('doc[2].name', 'Cid', 'Cy');
    t.answerWith(async () => ({
      success: true,
      result: { done: [1], error: 'E121 Document failed validation', name: 'MongoServerError' }
    }));
    await t.c.api.stagedApply.applyNow();
    const outcome = t.c.api.stagedApply.outcome.peek();
    expect(
      outcome?.kind === 'partial' && outcome.partial.changes.map((c) => [c.status, c.detail])
    ).toEqual([
      ['applied', null],
      ['not-applied', 'E121 Document failed validation'],
      ['not-applied', NOT_SENT_TEXT]
    ]);
    expect(t.c.api.staging.count.peek()).toBe(2);
    expect(t.c.api.staging.stale.peek()).toBe(false);
    t.c.dispose();
  });

  it('an unknown outcome makes the draft stale, with words to check the documents', async () => {
    const t = setup();
    await t.edit('doc[0].name', 'Alice', 'Ann');
    await t.edit('doc[1].name', 'Bob', 'Bo');
    t.answerWith(async () => ({
      success: true,
      result: { done: [1], error: 'connection reset', name: 'MongoNetworkError' }
    }));
    await t.c.api.stagedApply.applyNow();
    expect(t.c.api.staging.count.peek()).toBe(1);
    expect(t.c.api.staging.staleText.peek()).toBe(UNKNOWN_MONGO_DRAFT_TEXT);
    expect(t.c.api.stagedApply.outcome.peek()).toMatchObject({ kind: 'partial', unknown: true });
    // A stale draft is not applied again, and takes no new change.
    await t.c.api.stagedApply.applyNow();
    expect(t.trpc.tab.executeGenerated.mutate).toHaveBeenCalledOnce();
    expect(t.c.api.editRefusal('doc[2].name')).toBe(UNKNOWN_MONGO_DRAFT_TEXT);
    t.c.dispose();
  });

  it('a request with no answer leaves each change unknown', async () => {
    const t = setup();
    await t.edit('doc[0].name', 'Alice', 'Ann');
    t.answerWith(async () => {
      throw new Error('Failed to fetch');
    });
    await t.c.api.stagedApply.applyNow();
    expect(t.c.api.staging.stale.peek()).toBe(true);
    expect(t.c.api.staging.count.peek()).toBe(1);
    t.c.dispose();
  });

  it('Write Protection asks once for the whole apply; a refusal writes nothing and keeps the draft', async () => {
    const t = setup({ writeProtection: { enabled: true } });
    await t.edit('doc[0].name', 'Alice', 'Ann');
    await t.edit('doc[1].name', 'Bob', 'Bo');
    t.confirm.ask.mockImplementationOnce(async () => false);
    await t.c.api.stagedApply.applyNow();
    expect(t.confirm.ask).toHaveBeenCalledOnce();
    expect(t.confirm.ask).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Write-Protected Connection' })
    );
    expect(t.trpc.tab.executeGenerated.mutate).not.toHaveBeenCalled();
    expect(t.c.api.staging.count.peek()).toBe(2);
    // Accepted: one write with the digest of the script the user agreed to.
    t.answerWith(async () => ({ success: true, result: { done: [1, 1] } }));
    await t.c.api.stagedApply.applyNow();
    expect(t.confirm.ask).toHaveBeenCalledTimes(2);
    expect(t.sent()).toHaveLength(1);
    expect(t.sent()[0]?.['confirmedWrite']).toEqual({ digest: expect.any(String) });
    t.c.dispose();
  });

  it("the write goes to the draft's source, not the tab's target now", async () => {
    const t = setup({ tab: makeTab({ connectionId: 'conn2', dbName: 'elsewhere' }) });
    await t.edit('doc[0].name', 'Alice', 'Ann');
    t.answerWith(async () => ({ success: true, result: { done: [1] } }));
    await t.c.api.stagedApply.applyNow();
    expect(t.sent()[0]).toMatchObject({
      connectionId: 'conn1',
      dbName: 'testdb',
      configRevision: 3,
      tabId: 'tab1'
    });
    t.c.dispose();
  });

  it('Stop cancels the write by its operation ID; the changes with no answer are unknown', async () => {
    const t = setup();
    await t.edit('doc[0].name', 'Alice', 'Ann');
    let settle: (answer: Answer) => void = () => {};
    t.answerWith(() => new Promise<Answer>((resolve) => (settle = resolve)));
    const applying = t.c.api.stagedApply.applyNow();
    await flush();
    await flush();
    expect(t.c.api.stagedApply.flow.peek()).toBe('applying');
    expect(t.c.api.staging.busy.peek()).toBe(true);
    t.c.api.stagedApply.stop();
    const operationId = t.sent()[0]?.['operationId'];
    expect(typeof operationId).toBe('string');
    expect(t.trpc.operations.cancelTask.mutate).toHaveBeenCalledWith({ operationId });
    settle({ success: false, error: 'Operation cancelled' });
    await applying;
    expect(t.c.api.staging.stale.peek()).toBe(true);
    expect(t.c.api.staging.busy.peek()).toBe(false);
    t.c.dispose();
  });

  it('Ctrl+K Review pending changes of this tab opens the review', async () => {
    const t = setup();
    await t.edit('doc[0].name', 'Alice', 'Ann');
    t.events.reviewChangesHotkey.emit({ tabId: 'other' });
    expect(t.mutationReview.show).not.toHaveBeenCalled();
    t.events.reviewChangesHotkey.emit({ tabId: 'tab1' });
    await flush();
    expect(t.mutationReview.show).toHaveBeenCalledOnce();
    t.c.dispose();
  });
});

/** The action IDs of a menu's rows, section by section. */
const actionIds = (sections: { items: readonly { actionId?: string }[] }[]) =>
  sections.flatMap((section) => section.items.map((item) => item.actionId).filter(Boolean));

describe('the menus of a draft, with the IDs and the icons of the SQL menus', () => {
  it('no draft: no staged row in any menu', () => {
    const t = setup();
    const { resultActions } = t.c.api;
    const cell = resultActions.target('cell', {
      row: { index: 0, document: DOC_A },
      field: { path: 'name', editPath: 'doc[0].name', key: 'name', value: 'Alice', complex: false }
    });
    const ids = [
      ...actionIds(resultActions.sections(cell)),
      ...actionIds(resultActions.sections(resultActions.target('background')))
    ];
    for (const id of ['grid.revertCell', 'grid.undoDelete', 'grid.review', 'grid.discard']) {
      expect(ids).not.toContain(id);
    }
    t.c.dispose();
  });

  it('Revert Field Change on a staged field and on the cell that holds it', async () => {
    const t = setup();
    await t.edit('doc[0].meta.tier', 'gold', 'bronze');
    const { resultActions } = t.c.api;
    const shownA = t.c.api.shownValue.peek() as Record<string, unknown>[];
    const cell = resultActions.target('cell', {
      row: { index: 0, document: shownA[0]! },
      field: { path: 'meta', editPath: 'doc[0].meta', key: 'meta', value: {}, complex: true }
    });
    const name = resultActions.target('cell', {
      row: { index: 0, document: shownA[0]! },
      field: { path: 'name', editPath: 'doc[0].name', key: 'name', value: 'Alice', complex: false }
    });
    expect(actionIds(resultActions.sections(cell))).toContain('grid.revertCell');
    expect(actionIds(resultActions.sections(name))).not.toContain('grid.revertCell');
    const row = resultActions
      .sections(cell)
      .flatMap((s) => s.items)
      .find((i) => i.actionId === 'grid.revertCell');
    expect(row).toMatchObject({ label: 'Revert Field Change', icon: 'undo' });
    expect(resultActions.menu.dispatch('grid.revertCell', cell)).toBe(true);
    expect(t.c.api.staging.count.peek()).toBe(0);
    t.c.dispose();
  });

  it('Undo Document Deletion takes the place of Delete Document on a deleted document', async () => {
    const t = setup();
    await t.c.api.onDeleteDocument(1, DOC_B);
    const { resultActions } = t.c.api;
    const target = resultActions.target('row', { row: { index: 1, document: DOC_B } });
    const ids = actionIds(resultActions.sections(target));
    expect(ids).toContain('grid.undoDelete');
    expect(ids).not.toContain('mongodb.document.delete');
    expect(resultActions.menu.dispatch('grid.undoDelete', target)).toBe(true);
    expect(t.c.api.staging.count.peek()).toBe(0);
    const after = actionIds(resultActions.sections(target));
    expect(after).toContain('mongodb.document.delete');
    t.c.dispose();
  });

  it('Review Changes and Discard Changes while the draft holds changes; Copy Draft once it cannot apply', async () => {
    const t = setup();
    await t.edit('doc[0].name', 'Alice', 'Ann');
    await t.edit('doc[1].name', 'Bob', 'Bo');
    const { resultActions } = t.c.api;
    const background = resultActions.target('background');
    expect(actionIds(resultActions.sections(background))).toEqual([
      'result.exportLoaded',
      'grid.review',
      'grid.discard'
    ]);
    // The tree's document menu has them too: the tree has no empty place to right-click.
    const doc = resultActions.target('document', { row: { index: 0, document: DOC_A } });
    expect(actionIds(resultActions.sections(doc))).toContain('grid.review');
    expect(resultActions.menu.dispatch('grid.review', background)).toBe(true);
    await flush();
    expect(t.mutationReview.show).toHaveBeenCalledOnce();
    // An unknown outcome: Copy Draft shows, and Review is off with the reason.
    t.answerWith(async () => ({ success: false, error: 'timeout' }));
    await t.c.api.stagedApply.applyNow();
    const sections = resultActions.sections(background);
    expect(actionIds(sections)).toContain('grid.copyDraft');
    const review = sections.flatMap((s) => s.items).find((i) => i.actionId === 'grid.review');
    expect(review).toMatchObject({ disabled: true, disabledReason: UNKNOWN_MONGO_DRAFT_TEXT });
    // Discard Changes asks nothing, as the SQL menu's.
    expect(resultActions.menu.dispatch('grid.discard', background)).toBe(true);
    expect(t.confirm.ask).not.toHaveBeenCalled();
    expect(t.c.api.staging.count.peek()).toBe(0);
    t.c.dispose();
  });
});
