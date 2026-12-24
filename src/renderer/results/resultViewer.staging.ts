/**
 * The staged edits of a MongoDB result: inline edits and deletes that wait for an apply while the
 * connection has Stage edits on. The draft's rules are in `mongoEditDraft.ts`; this keeps one
 * result viewer's draft.
 *
 * - `stages()` says whether an edit or delete goes to the draft: Stage edits is on, or the draft
 *   already holds changes, so the result never mixes written and pending edits. It is asked before
 *   any confirm, write or cache patch.
 * - `shownValue` is the result with the draft over the documents it changes, as Extended JSON; a
 *   deleted document stays, struck through. `marks` gives each touched document its mark
 *   (`mongoDraftMarks.ts`). The raw view, chart, export, Copy and every action that leaves the
 *   result read the result as read (`resultValue`).
 * - The edit and copy paths read exact-type marks from the result as read, so a staged value is
 *   never read against the mark of the value it replaces.
 * - Run and Load more ask first; a tab close, detach and reattach go through `pendingEdits`. Any
 *   other new result, a write target that turns not ok, or an unknown outcome makes the draft
 *   stale: it keeps its changes and offers only Copy draft and Discard. The count goes to the
 *   sidecar, so an assistant's tab close answers `GRID_CHANGES_PENDING`.
 * - Review and Apply are `resultViewer.stagedApply.ts`; while they run they hold the draft
 *   (`setBusy`).
 */

import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import type { EditableType } from '@renderer/results/values/documentEdit';
import { toExtendedJSON } from '@renderer/results/values/extendedJSON';
import {
  type DraftMarks,
  draftMarksOf,
  NO_DRAFT_MARKS,
  type NotAppliedChanges
} from '@renderer/results/values/mongoDraftMarks';
import {
  createMongoDraft,
  DELETED_DOCUMENT_TEXT,
  type MongoDraftChange,
  type MongoEditDraft,
  orderedChanges,
  pendingCount,
  readValueAt,
  revertFieldChange,
  stageDeletes,
  stageFieldEdit,
  undoDeletion
} from '@renderer/results/values/mongoEditDraft';
import { stagedApplyScript } from '@renderer/results/values/stagedApplyCodegen';
import { mongoStagesEdits } from '@renderer/workspace/providers/stageEdits';
import { idKeyOf, type WriteAuthority } from './resultViewer.source';
import { documentAt, positionOf, withFieldValue } from './resultViewer.writes';

/** Why a staged draft takes no new change: its result changed, or its target cannot write. */
export const STALE_MONGO_DRAFT_TEXT =
  'The result changed since these edits. Copy or discard the draft.';
/** Edit Document, Edit Field and Unset Field of a document the draft changes or deletes. */
export const STAGED_DOCUMENT_TEXT =
  'This document has staged changes. Apply or discard them first.';
/** A staged edit whose document is no longer in the result. */
export const DOCUMENT_GONE_TEXT = 'The document is no longer in the result';
/** An unknown outcome: the draft may be written in part, so it is not applied again. */
export const UNKNOWN_MONGO_DRAFT_TEXT =
  'The last apply may have written some of these changes. Check the documents before a new apply. Copy or discard the draft.';
/** A review or an apply holds the draft. */
export const BUSY_MONGO_DRAFT_TEXT =
  'The changes are in review or being applied. Wait until it ends.';

/** How long a failed pending-count report waits before it is sent again. */
const PENDING_RETRY_MS = 2000;

export interface ResultViewerStagingCollaborators {
  tabId: () => string;
  /** The result as read. */
  resultValue: ReadSignal<unknown>;
  generation: ReadSignal<string>;
  writeAuthority: ReadSignal<WriteAuthority>;
}

export interface ResultViewerStaging {
  draft: ReadSignal<MongoEditDraft | null>;
  /** The number of pending changes: a changed and a deleted document count one each. */
  count: ReadSignal<number>;
  /** The draft holds changes that can no longer be applied. */
  stale: ReadSignal<boolean>;
  /** A review or an apply runs: the draft takes no change. */
  busy: ReadSignal<boolean>;
  /** Why the draft is stale: its result changed, or the last apply's outcome is unknown. */
  staleText: ReadSignal<string | undefined>;
  /** The marks of the documents the draft touches, for the result shown now. */
  marks: ReadSignal<DraftMarks>;
  /** The result's source profile stages edits (the setting, and the feature is ready). */
  staging: ReadSignal<boolean>;
  /** The editor's commit word: Stage while an edit goes to the draft, else Save. */
  commit: ReadSignal<'Stage' | 'Save'>;
  /** The result with the draft over the documents it changes. */
  shownValue: ReadSignal<unknown>;
  /** An edit or a delete goes to the draft now. */
  stages: () => boolean;
  /** Why the document at `index` takes no inline edit now, or undefined. */
  editRefusal: (index: number | undefined) => string | undefined;
  /** Why a document action that opens a generated tab cannot run on `document`, or undefined. */
  documentRefusal: (document: unknown) => string | undefined;
  /** Whether the draft holds a change at the field `fieldPath` of the document at `index`. */
  stagedAt: (index: number | undefined, fieldPath: string) => boolean;
  /** Stages one field's new value; answers why nothing staged, or null. */
  stageEdit: (edit: {
    documentId: unknown;
    idKey: string;
    fieldPath: string;
    after: { value: unknown; type: EditableType };
  }) => string | null;
  /** Marks documents for deletion; answers why nothing staged, or null. */
  stageDeletes: (documents: readonly Record<string, unknown>[]) => string | null;
  /** The draft as one script, on the clipboard. */
  copyDraft: () => Promise<void>;
  discard: () => void;
  /** An unknown outcome: the draft keeps its changes and offers only Copy draft and Discard. */
  markStale: () => void;
  /** The review and the apply hold the draft (`resultViewer.stagedApply.ts`). */
  setBusy: (next: boolean) => void;
  /** The last apply's changes that stay in the draft: a conflict marks its document. */
  setNotApplied: (changes: NotAppliedChanges) => void;
  /** Takes back each staged change at the field `path` (a dot path) or inside it. */
  revertField: (idKey: string, path: string) => string | null;
  /** Takes back the deletion of a document. */
  undoDeletion: (idKey: string) => string | null;
  /** Takes one change of the review out of the draft. */
  dropChange: (change: MongoDraftChange) => string | null;
  /** The changes an apply wrote leave the draft. */
  removeApplied: (idKeys: readonly string[]) => void;
}

/**
 * The result value with the draft's new values written over the documents it changes. Only those
 * documents are cloned; every other one is the object as read.
 */
export function overlayDraft(value: unknown, draft: MongoEditDraft): unknown {
  if (draft.updates.size === 0) return value;
  const list = Array.isArray(value);
  const documents = list ? [...(value as unknown[])] : [value];
  let changed = false;
  documents.forEach((document, index) => {
    const idKey = idKeyOf(document);
    const update = idKey === undefined ? undefined : draft.updates.get(idKey);
    if (!update) return;
    let next: Record<string, unknown> | null = document as Record<string, unknown>;
    for (const field of update.fields.values()) {
      const shown = toExtendedJSON(field.after.value, field.after.type);
      next = next ? withFieldValue(next, field.editPath, shown) : null;
    }
    if (next) {
      documents[index] = next;
      changed = true;
    }
  });
  if (!changed) return value;
  return list ? documents : documents[0];
}

export function createResultViewerStaging(
  ctx: Ctx,
  collaborators: ResultViewerStagingCollaborators
): ResultViewerStaging {
  const { tabId, resultValue, generation, writeAuthority } = collaborators;

  const draft = signal<MongoEditDraft | null>(null);
  /** Stale, and why: null while the draft can be applied. */
  const staleWhy = signal<'result' | 'unknown' | null>(null);
  const stale = computed(() => staleWhy.value !== null);
  const staleText = computed(() =>
    staleWhy.value === 'unknown'
      ? UNKNOWN_MONGO_DRAFT_TEXT
      : staleWhy.value === 'result'
        ? STALE_MONGO_DRAFT_TEXT
        : undefined
  );
  const busy = signal(false);
  const notApplied = signal<NotAppliedChanges>(new Map());
  const count = computed(() => {
    const current = draft.value;
    return current ? pendingCount(current) : 0;
  });
  const staging = computed(() => {
    const authority = writeAuthority.value;
    return authority.ok && mongoStagesEdits(authority.target);
  });
  const commit = computed<'Stage' | 'Save'>(() =>
    staging.value || count.value > 0 ? 'Stage' : 'Save'
  );
  /** The draft belongs to the result shown now. */
  const current = computed(() => {
    const held = draft.value;
    return held !== null && held.source.generation === generation.value ? held : null;
  });
  const shownValue = computed(() => {
    const value = resultValue.value;
    const held = current.value;
    return held ? overlayDraft(value, held) : value;
  });
  // Each document keeps its mark object while its part of the draft does not change.
  let lastMarks: DraftMarks = NO_DRAFT_MARKS;
  const marks = computed(() => {
    lastMarks = draftMarksOf(current.value, notApplied.value, lastMarks);
    return lastMarks;
  });

  const stages = (): boolean => staging.peek() || count.peek() > 0;

  /** The draft to stage into: the held one, or a new one for the result shown now. */
  function draftForStage(): MongoEditDraft | string {
    if (busy.peek()) return BUSY_MONGO_DRAFT_TEXT;
    if (stale.peek()) return staleText.peek() ?? STALE_MONGO_DRAFT_TEXT;
    const held = draft.peek();
    if (held && pendingCount(held) > 0) return held;
    const authority = writeAuthority.peek();
    if (!authority.ok) return authority.reason;
    const { target } = authority;
    return createMongoDraft({
      generation: generation.peek(),
      connectionId: target.connectionId,
      dbName: target.dbName,
      collection: target.collectionName,
      configRevision: target.configRevision
    });
  }

  const deletedAt = (index: number | undefined): boolean => {
    const idKey = idKeyOf(documentAt(resultValue.peek(), index));
    return idKey !== undefined && current.peek()?.deletes.has(idKey) === true;
  };

  function editRefusal(index: number | undefined): string | undefined {
    if (!stages()) return undefined;
    if (busy.peek()) return BUSY_MONGO_DRAFT_TEXT;
    if (stale.peek()) return staleText.peek() ?? STALE_MONGO_DRAFT_TEXT;
    if (deletedAt(index)) return DELETED_DOCUMENT_TEXT;
    return undefined;
  }

  function documentRefusal(document: unknown): string | undefined {
    const held = current.peek();
    const idKey = idKeyOf(document);
    if (!held || idKey === undefined) return undefined;
    return held.updates.has(idKey) || held.deletes.has(idKey) ? STAGED_DOCUMENT_TEXT : undefined;
  }

  function stagedAt(index: number | undefined, fieldPath: string): boolean {
    const idKey = idKeyOf(documentAt(resultValue.peek(), index));
    const fields = idKey === undefined ? undefined : current.peek()?.updates.get(idKey)?.fields;
    if (!fields) return false;
    return [...fields.values()].some((field) => field.editPath === fieldPath);
  }

  function stageEdit(edit: Parameters<ResultViewerStaging['stageEdit']>[0]): string | null {
    const base = draftForStage();
    if (typeof base === 'string') return base;
    const index = positionOf(resultValue.peek(), edit.idKey);
    if (index === null) return DOCUMENT_GONE_TEXT;
    const staged = stageFieldEdit(base, {
      documentId: edit.documentId,
      editPath: edit.fieldPath,
      // The field as read: a field staged already keeps its first `before` in the draft.
      before: readValueAt(resultValue.peek(), index, edit.fieldPath),
      after: edit.after
    });
    if (!staged.ok) return staged.reason;
    draft.set(staged.draft);
    return null;
  }

  function stageDeletesOf(documents: readonly Record<string, unknown>[]): string | null {
    const base = draftForStage();
    if (typeof base === 'string') return base;
    // The documents as read: a view hands the shown ones, with staged values in them.
    const value = resultValue.peek();
    const asRead = documents.map((document) => {
      const idKey = idKeyOf(document);
      const at = idKey === undefined ? null : positionOf(value, idKey);
      return at === null ? document : (documentAt(value, at) as Record<string, unknown>);
    });
    const staged = stageDeletes(base, asRead);
    if (!staged.ok) return staged.reason;
    draft.set(staged.draft);
    return null;
  }

  async function copyDraft(): Promise<void> {
    const held = draft.peek();
    if (!held || pendingCount(held) === 0) return;
    try {
      await ctx.deps.clipboard.writeText(
        stagedApplyScript(held.source.collection, orderedChanges(held))
      );
      ctx.deps.toast.success('Draft copied to clipboard');
    } catch {
      ctx.deps.toast.error('Failed to copy to clipboard');
    }
  }

  function discard(): void {
    if (busy.peek()) return;
    draft.set(null);
    staleWhy.set(null);
    notApplied.set(new Map());
  }

  function markStale(): void {
    if (count.peek() > 0) staleWhy.set('unknown');
  }

  /** A change of the held draft by a pure rule; refused while a review or an apply holds it. */
  function change(next: (held: MongoEditDraft) => MongoEditDraft): string | null {
    if (busy.peek()) return BUSY_MONGO_DRAFT_TEXT;
    const held = draft.peek();
    if (!held) return null;
    const changed = next(held);
    if (changed !== held) draft.set(changed);
    return null;
  }

  function revertField(idKey: string, path: string): string | null {
    return change((held) => {
      let next = held;
      for (const staged of held.updates.get(idKey)?.fields.keys() ?? []) {
        if (staged === path || staged.startsWith(`${path}.`)) {
          next = revertFieldChange(next, idKey, staged);
        }
      }
      return next;
    });
  }

  function dropChange(dropped: MongoDraftChange): string | null {
    if (dropped.kind === 'delete') return change((held) => undoDeletion(held, dropped.idKey));
    return change((held) =>
      dropped.fields.reduce(
        (next, field) => revertFieldChange(next, dropped.idKey, field.path),
        held
      )
    );
  }

  function removeApplied(idKeys: readonly string[]): void {
    const held = draft.peek();
    if (!held || idKeys.length === 0) return;
    const updates = new Map(held.updates);
    const deletes = new Map(held.deletes);
    for (const idKey of idKeys) {
      updates.delete(idKey);
      deletes.delete(idKey);
    }
    draft.set({ ...held, updates, deletes });
  }

  // A new result that no Run discarded first (an assistant's run), or a write target that turns
  // not ok, leaves the draft stale with its changes. An empty draft goes.
  ctx.effect(() => {
    const now = generation.value;
    const ok = writeAuthority.value.ok;
    const held = draft.peek();
    if (!held) return;
    if (pendingCount(held) === 0) {
      if (held.source.generation !== now) draft.set(null);
      return;
    }
    if ((held.source.generation !== now || !ok) && staleWhy.peek() === null) {
      staleWhy.set('result');
    }
  });

  // A not-applied change that left the draft (a revert, a discard) marks nothing more.
  ctx.effect(() => {
    const held = draft.value;
    const now = notApplied.peek();
    if (now.size === 0) return;
    const kept = new Map(
      [...now].filter(([idKey]) => held?.updates.has(idKey) || held?.deletes.has(idKey))
    );
    if (kept.size !== now.size) notApplied.set(kept);
  });

  // The sidecar knows the tab's pending count, so an assistant's tab close or move refuses while
  // there are some (`providerMutations.setPending`, as `providerQuery.mutation.ts` reports it). A
  // MongoDB tab's count goes to the first store. The first report says 0, so a count a reloaded
  // window left behind ends.
  let queue: Promise<unknown> = Promise.resolve();
  let disposed = false;
  let reported = -1;
  const reportPending = (pending: number): void => {
    queue = queue
      .then(() =>
        ctx.deps.trpc.providerMutations.setPending.mutate({ tabId: tabId(), count: pending })
      )
      .catch(() => {
        setTimeout(() => {
          if (!disposed && reported === pending) reportPending(pending);
        }, PENDING_RETRY_MS);
      });
  };
  ctx.effect(() => {
    const pending = count.value;
    if (pending === reported) return;
    reported = pending;
    reportPending(pending);
  });
  ctx.onDispose(() => {
    if (reported > 0) reportPending(0);
    disposed = true;
  });

  // Run, Load more, a close, a detach and a reattach ask before they drop the draft.
  try {
    const pendingEdits = ctx.deps.commands?.pendingEdits();
    if (pendingEdits) {
      ctx.onDispose(
        pendingEdits.register(tabId(), {
          count: () => count.peek(),
          busy: () => busy.peek(),
          discard
        })
      );
    }
  } catch {
    // No command owner in this root: nothing to guard.
  }

  return {
    draft: computed(() => draft.value),
    count,
    stale,
    busy: computed(() => busy.value),
    staleText,
    marks,
    staging,
    commit,
    shownValue,
    stages,
    editRefusal,
    documentRefusal,
    stagedAt,
    stageEdit,
    stageDeletes: stageDeletesOf,
    copyDraft,
    discard,
    markStale,
    setBusy: (next) => busy.set(next),
    setNotApplied: (changes) => notApplied.set(changes),
    revertField,
    undoDeletion: (idKey) => change((held) => undoDeletion(held, idKey)),
    dropChange,
    removeApplied
  };
}
