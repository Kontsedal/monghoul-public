/**
 * The key browser's draft wiring: the inspector's edit and the key actions on the tab's routes,
 * the guard that asks before pending changes are lost, and the facts the views read (whether the
 * key on view may be edited, and why not; whether New Key may write). It also makes the value's
 * table and the edit form, whose row edits that table's menu shows. The controller calls it once.
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { computed, signal } from '@kontsedal/olas-core';
import { openRedisCheck } from '@renderer/workspace/providers/redis/openRedisCheck';
import { bytesOfBase64 } from '@shared/providers/redis/redisChangePlans';
import type { RedisCheckFamily } from '@shared/providers/redis/redisCheckDraft';
import type { RedisInspectorWrite } from '@shared/providers/redis/redisInspector';
import { createRedisBulk, type RedisBulk } from '../keyActions/redisBrowser.bulk';
import {
  createRedisKeyRequests,
  type RedisKeyRequests
} from '../keyActions/redisBrowser.keyRequests';
import {
  createRedisKeyWrites,
  keyActionRefusal,
  type RedisKeyWrites
} from '../keyActions/redisBrowser.keyWrites';
import { createRedisTable, type RedisTable } from '../redisTable';
import type { RedisInspectorApi } from './redisBrowser.inspector';
import { createRedisCellEdit, type RedisCellEdit } from './redisInspector.cellEdit';
import { createRedisDirect, type RedisDirect } from './redisInspector.direct';
import { createRedisInspectorEdit, type RedisInspectorEdit } from './redisInspector.edit';
import { createRedisEditForm, type RedisEditForm } from './redisInspector.editForm';
import {
  editTypeOf,
  keyEditRefusal,
  OFF_PAGE_TEXT,
  READ_ONLY_EDIT_TEXT,
  UNKNOWN_WRITE_EDIT_TEXT
} from './redisInspector.editRules';
import {
  canRebase,
  changedParts,
  draftMatchesRead,
  draftUnchecked,
  rebasedDraft
} from './redisInspector.recheck';

export interface RedisBrowserEdit {
  edit: RedisInspectorEdit;
  /** Why the key on view takes no change now, or null. */
  refusal: ReadSignal<string | null>;
  /** Asks before an action that would lose the draft; true to go on. */
  guard(action: string): Promise<boolean>;
  /** New key, Set TTL, Persist, Rename and Delete. */
  keyWrites: RedisKeyWrites;
  /** Set TTL, Rename and Delete asked from the key list, on a key that opens first. */
  keyRequests: RedisKeyRequests;
  /** Whether the tab may write with no key read, for New Key. */
  write: ReadSignal<RedisInspectorWrite>;
  /** Reads `write` again, after an edit of the profile. */
  loadWrite(): void;
  /**
   * The table of a hash, list, set, sorted set or stream value, with its row edits and
   * its cell editor (`edit`).
   */
  inspectorTable: RedisTable;
  /** The open edit form, and the row edits of the table's menu. */
  rowEdit: RedisEditForm;
  /** Delete and Set TTL on the selected keys, and Delete Keys Matching Pattern. */
  bulk: RedisBulk;
  /** The edits that write at once while the Stage edits setting is off, and their Undo. */
  direct: RedisDirect;
}

interface RedisBrowserEditArgs {
  tabId: string;
  connectionId: string;
  database: number;
  inspector: RedisInspectorApi;
  /** The profile's Stage edits setting: on (true) while the profile is not read. */
  stages: ReadSignal<boolean>;
  withPassword: <T>(read: () => Promise<T>) => Promise<T>;
  /** Opens a key through the draft's guard; false on a no at the guard. */
  inspect(key: string): Promise<boolean>;
  /** Opens a key through the guard; `before` runs on a yes, before the read starts. */
  open(key: string, before: () => void): void;
  /** Puts the list's cursor on a key's row, when the list shows it. */
  cursorTo(key: string): void;
  /** The tab's key list: a key added when its filters match it, taken out, or renamed. */
  list: {
    add(key: string, type: string): void;
    remove(key: string): void;
    move(from: string, to: string, type: string): void;
  };
  /** The key list as the bulk actions read and change it. */
  bulkList: {
    /** The selected keys the list shows. */
    selected(): readonly string[];
    /** The filter bar's pattern and type, or their problem. */
    pattern(): { pattern: string; type: string } | { problem: string };
    /** The pattern and the type of the last new scan. */
    scanned(): { pattern: string; type: string };
    /** Takes keys out of the list and the selection. */
    removeKeys(keys: readonly string[]): void;
    /** Forgets these keys' facts: each reads again when it shows. */
    refreshFacts(keys: readonly string[]): void;
    /** A new scan with the filters. */
    rescan(): void;
  };
}

/**
 * The guard that asks before the tab's pending changes are lost. The window asks before the tab
 * closes with changes pending; a test with no command owner has no guard, as the SQL draft's.
 */
function createDraftGuard(ctx: Ctx, tabId: string, edit: RedisInspectorEdit) {
  const ui = {
    confirm: (options: Parameters<typeof ctx.deps.confirm.ask>[0]) => ctx.deps.confirm.ask(options),
    toastError: (message: string, detail: string) => ctx.deps.toast.error(message, { detail })
  };
  let guardOf: ((action: string) => Promise<boolean>) | null = null;
  let askOf: ((action: string) => Promise<boolean | (() => void)>) | null = null;
  try {
    const pendingEdits = ctx.deps.commands?.pendingEdits();
    if (pendingEdits) {
      ctx.onDispose(
        pendingEdits.register(tabId, {
          count: () => edit.count.peek(),
          busy: () => edit.busy.peek(),
          discard: () => edit.discard()
        })
      );
      guardOf = (action) => pendingEdits.guard(tabId, ui, action);
      askOf = (action) => pendingEdits.ask(tabId, ui, action);
    }
  } catch {
    // No command owner in this root: nothing to guard.
  }
  return {
    guard: (action: string) => (guardOf ? guardOf(action) : Promise.resolve(true)),
    ask: (action: string) => (askOf ? askOf(action) : Promise.resolve(true))
  };
}

/**
 * The value's table and the ways to edit a row of it: the form, the cell editor, and the edits
 * that write at once. Each one needs the others, so they are made together.
 */
function createValueEdits(
  ctx: Ctx,
  inputs: Pick<RedisBrowserEditArgs, 'tabId' | 'inspector' | 'stages'> & {
    edit: RedisInspectorEdit;
    refusal: ReadSignal<string | null>;
    /** A key action writes now. */
    keyBusy: ReadSignal<boolean>;
  }
): Pick<RedisBrowserEdit, 'inspectorTable' | 'direct' | 'rowEdit'> {
  const { tabId, inspector, stages, edit, refusal, keyBusy } = inputs;
  // The table of a hash, list, set, sorted set or stream value, in the result grid. Its
  // cell and row menus end with the row edits; the form is made after it.
  let rowEditOf: RedisEditForm | undefined;
  let cellEditOf: RedisCellEdit | undefined;
  const inspectorTable = createRedisTable(ctx, {
    tabId,
    payload: computed(() => {
      const current = inspector.state.value;
      return current?.answer === 'ok' && current.value?.shape === 'table'
        ? current.value.table
        : null;
    }),
    resultKey: computed(() => {
      const current = inspector.state.value;
      return current?.answer === 'ok' && current.value?.shape === 'table'
        ? `${current.base64}:${current.type ?? ''}`
        : null;
    }),
    extras: { sectionsFor: (target) => rowEditOf?.sectionsFor(target) ?? [] },
    // A hash row's TTL cell reads its own page's read.
    fieldTtlReads: computed(() => {
      const current = inspector.state.value;
      return current?.answer === 'ok' && current.value?.shape === 'table'
        ? current.value.fieldTtlReads
        : undefined;
    })
  });
  // The edits that write at once with Stage edits off: the form and the cell stage through it.
  const direct = createRedisDirect(ctx, {
    edit,
    stages,
    reading: computed(() => inspector.state.value?.phase === 'reading'),
    readCount: inspector.readCount,
    current() {
      const state = inspector.state.peek();
      const type = editTypeOf(state?.type ?? state?.fact?.type);
      if (!state || type === null) return null;
      const count = state.fact?.size?.count;
      return { key: state.base64, type, size: count === undefined ? null : Number(count) };
    },
    confirm: (options) => ctx.deps.confirm.ask(options),
    toastError: (message, detail) => ctx.deps.toast.error(message, detail ? { detail } : undefined)
  });
  const rowEdit = createRedisEditForm(ctx, {
    state: inspector.state,
    payload: inspectorTable.payload,
    resultKey: inspectorTable.resultKey,
    selection: inspectorTable.grid.selection,
    refusal,
    draftBusy: edit.busy,
    stale: edit.stale,
    keyBusy,
    stage: (change) => direct.stage(change),
    directLock: direct.locked,
    confirmStage: (change) => direct.confirmRemove(change),
    // The cell editor is made next; with no cell editor the form edits.
    openInCell: (row) => (cellEditOf ? cellEditOf.openRow(row) : OFF_PAGE_TEXT)
  });
  rowEditOf = rowEdit;
  // The grid's cell editor stages through the form's path; the form's Edit Value opens it.
  const cellEdit = createRedisCellEdit(ctx, {
    state: inspector.state,
    payload: inspectorTable.payload,
    pageIndexes: inspectorTable.grid.pageIndexes,
    draft: edit.draft,
    refusal,
    form: rowEdit,
    unstage: (id) => edit.unstage(id),
    direct
  });
  cellEditOf = cellEdit;
  return { inspectorTable: { ...inspectorTable, edit: cellEdit }, direct, rowEdit };
}

/** The bulk actions on the key list, with what they change in the list and the inspector. */
function createKeyListBulk(
  ctx: Ctx,
  inputs: Pick<RedisBrowserEditArgs, 'tabId' | 'inspector' | 'withPassword'> & {
    list: RedisBrowserEditArgs['bulkList'];
    edit: RedisInspectorEdit;
    write: ReadSignal<RedisInspectorWrite>;
    /** A key action or the draft writes now. */
    writing(): boolean;
  }
): RedisBulk {
  const { tabId, inspector, withPassword, list, edit, write, writing } = inputs;
  /** Keys a bulk delete took: out of the list, and out of the inspector when it shows one. */
  const removeBulk = (keys: readonly string[]) => {
    list.removeKeys(keys);
    const shown = inspector.state.peek()?.base64;
    if (shown === undefined || !keys.includes(shown)) return;
    // A draft stays on view and turns stale on the read, as after another client's delete.
    if (edit.count.peek() === 0) inspector.clear();
    else inspector.refresh();
  };
  return createRedisBulk(ctx, {
    selected: () => list.selected(),
    pattern: () => list.pattern(),
    scanned: () => list.scanned(),
    refusal: () =>
      write.peek() === 'allowed'
        ? null
        : write.peek() === 'read-only'
          ? READ_ONLY_EDIT_TEXT
          : UNKNOWN_WRITE_EDIT_TEXT,
    busy: writing,
    prepare: (action, signal) =>
      withPassword(() =>
        ctx.deps.trpc.redisBulk.prepare.mutate(
          { tabId, action, operationId: crypto.randomUUID() },
          { signal }
        )
      ),
    // The review asked for the password already; a run is never sent twice.
    run: (action, token, operationId) =>
      ctx.deps.trpc.redisBulk.run.mutate({ tabId, action, operationId, writeReviewToken: token }),
    cancel: (operationId) =>
      void ctx.deps.trpc.operations.cancelTask.mutate({ operationId }).catch(() => {}),
    confirm: (options) => ctx.deps.confirm.ask(options),
    removeKeys: removeBulk,
    rescan: () => list.rescan(),
    refreshFacts: (keys) => {
      list.refreshFacts(keys);
      // The inspector reads its key again when the TTL changed under it.
      const shown = inspector.state.peek()?.base64;
      if (shown !== undefined && keys.includes(shown)) inspector.refresh();
    },
    toastError: (text) => ctx.deps.toast.error(text)
  });
}

export function createRedisBrowserEdit(ctx: Ctx, args: RedisBrowserEditArgs): RedisBrowserEdit {
  const { tabId, connectionId, inspector, withPassword } = args;
  /** The read draft of keys whose write may have run, in a new console. */
  const openCheck = (keys: readonly { key: string; family: RedisCheckFamily | null }[]) =>
    void openRedisCheck(ctx.deps, {
      connectionId,
      database: args.database,
      keys: keys.map((one) => ({ key: bytesOfBase64(one.key), family: one.family }))
    });
  const trpc = ctx.deps.trpc;
  const refusal = computed(() => {
    const state = inspector.state.value;
    return keyEditRefusal(state, state?.write ?? 'unknown');
  });
  let keyWritesOf: RedisKeyWrites | undefined;
  let bulkOf: RedisBulk | undefined;
  /** A bulk action counts or runs: no other write starts. */
  const bulkBusy = () => bulkOf !== undefined && bulkOf.phase.peek().kind !== 'idle';
  const edit = createRedisInspectorEdit(ctx, {
    current() {
      const state = inspector.state.peek();
      const expect = state?.type ?? state?.fact?.type;
      const type = editTypeOf(expect);
      if (!state || refusal.peek() !== null || expect === undefined || type === null) return null;
      return { key: state.base64, expect, type };
    },
    applyPlan: (plan, writeReviewToken, operationId) =>
      withPassword(() =>
        trpc.redisTabs.applyPlan.mutate({
          tabId,
          plan,
          operationId: operationId ?? crypto.randomUUID(),
          ...(writeReviewToken === undefined ? {} : { writeReviewToken })
        })
      ),
    prepareApply: (plan, refusedOperationId) =>
      withPassword(() =>
        trpc.redisTabs.prepareApply.mutate({
          tabId,
          plan,
          ...(refusedOperationId === undefined ? {} : { refusedOperationId })
        })
      ),
    confirm: (options) => ctx.deps.confirm.ask(options),
    copy: (text) =>
      void ctx.deps.clipboard
        .writeText(text)
        .then(() => ctx.deps.toast.success('Copied to clipboard'))
        .catch(() => ctx.deps.toast.error('Failed to copy to clipboard')),
    refresh: () => inspector.refresh(),
    reads: () => inspector.readCount.peek(),
    moreReads: () => inspector.moreCount.peek(),
    // A stage is the user's next act: the key action's line goes.
    onStage: () => keyWritesOf?.clearOutcome(),
    toastError: (message, detail) => ctx.deps.toast.error(message, detail ? { detail } : undefined),
    // One write at a time on the tab; the key actions are made below.
    blocked: () => keyWritesOf?.busy.peek() === true || bulkBusy(),
    openCheck,
    // Check them reads the staged parts on the browse connection and writes nothing.
    checkParts: (plan) =>
      withPassword(() =>
        trpc.redisInspector.checkParts.mutate({ connectionId, database: args.database, plan })
      ),
    // Keep my changes rebases the draft on the read on view after a conflict.
    rebase: (draft) => rebasedDraft(draft, inspector.state.peek()),
    // The strip shows Keep my changes only when the rebase can run.
    keepReady: (draft) => canRebase(draft, inspector.state.value),
    // After a conflict the staged lines show each changed part's new value.
    changedParts: (draft) => changedParts(draft, inspector.state.value),
    // The size command's count of the key on view, as its read said (HLEN, SCARD, ZCARD).
    size: (key) => {
      const state = inspector.state.value;
      const count = state?.base64 === key ? state.fact?.size?.count : undefined;
      return count === undefined ? null : Number(count);
    }
  });
  // A read of the key on view that finds it changed or gone makes the draft stale, and a
  // Refresh's read that shows the staged parts as they were takes the stale state away. The
  // outcome lines of another key go.
  ctx.effect(() => {
    const state = inspector.state.value;
    edit.noteKey(state?.base64 ?? null);
    keyWritesOf?.noteKey(state?.base64 ?? null);
    if (state?.phase !== 'done') return;
    edit.noteAnswer(state.answer, state.base64);
    const now = edit.draft.peek();
    edit.noteRead(draftMatchesRead(now, state), draftUnchecked(now, state));
  });
  const { guard, ask } = createDraftGuard(ctx, tabId, edit);
  const write = signal<RedisInspectorWrite>('unknown');
  // Any failure, a missing route too, leaves New Key off.
  const loadWrite = () =>
    void Promise.resolve()
      .then(() => trpc.redisInspector.write.query({ connectionId }))
      .then((answer) => write.set(answer))
      .catch(() => write.set('unknown'));
  loadWrite();
  keyWritesOf = createRedisKeyWrites(ctx, {
    // A key too large to read takes key actions too, and so does a key whose value read failed:
    // its fact holds its type. The tab's write is checked by the route.
    current() {
      const state = inspector.state.peek();
      const expect = state?.type ?? state?.fact?.type;
      if (!state || keyActionRefusal(state, 'allowed') !== null || expect === undefined) {
        return null;
      }
      return { key: state.base64, expect };
    },
    draftBusy: () => edit.busy.peek() || bulkBusy(),
    ask,
    applyPlan: (plan, writeReviewToken, operationId) =>
      withPassword(() =>
        trpc.redisTabs.applyPlan.mutate({
          tabId,
          plan,
          operationId: operationId ?? crypto.randomUUID(),
          ...(writeReviewToken === undefined ? {} : { writeReviewToken })
        })
      ),
    prepareApply: (plan, refusedOperationId) =>
      withPassword(() =>
        trpc.redisTabs.prepareApply.mutate({
          tabId,
          plan,
          ...(refusedOperationId === undefined ? {} : { refusedOperationId })
        })
      ),
    confirm: (options) => ctx.deps.confirm.ask(options),
    // A TTL changes no value: the draft keeps its baseline.
    // Only the action's own key: another key opened while it ran stays.
    refresh: (key) => {
      if (inspector.state.peek()?.base64 === key) inspector.refresh();
    },
    reads: () => inspector.readCount.peek(),
    inspect: (key) => args.inspect(key),
    clear: (key) => {
      if (inspector.state.peek()?.base64 === key) inspector.clear();
    },
    listAdd: (key, type) => args.list.add(key, type),
    listRemove: (key) => args.list.remove(key),
    listMove: (from, to, type) => args.list.move(from, to, type),
    toastSuccess: (text) => ctx.deps.toast.success(text),
    toastError: (text, detail) => ctx.deps.toast.error(text, detail ? { detail } : undefined),
    openCheck
  });
  const keyWrites = keyWritesOf;
  const keyRequests = createRedisKeyRequests(ctx, {
    state: inspector.state,
    write: () => write.peek(),
    busy: () => keyWrites.busy.peek() || edit.busy.peek(),
    cursorTo: (key) => args.cursorTo(key),
    open: (key, before) => args.open(key, before),
    remove: () => void keyWrites.remove(),
    toastError: (text) => ctx.deps.toast.error(text)
  });
  const { inspectorTable, direct, rowEdit } = createValueEdits(ctx, {
    tabId,
    inspector,
    stages: args.stages,
    edit,
    refusal,
    keyBusy: keyWrites.busy
  });
  const bulk = createKeyListBulk(ctx, {
    tabId,
    inspector,
    withPassword,
    list: args.bulkList,
    edit,
    write,
    writing: () => keyWrites.busy.peek() || edit.busy.peek()
  });
  bulkOf = bulk;
  return {
    bulk,
    direct,
    edit,
    refusal,
    guard,
    keyWrites,
    keyRequests,
    write,
    loadWrite,
    inspectorTable,
    rowEdit
  };
}
