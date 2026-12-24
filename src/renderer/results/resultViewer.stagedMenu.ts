/**
 * The result menu rows of a MongoDB result's staged edits (`resultViewer.staging.ts`), with the SQL
 * grid's IDs, icons and words (`providerResult.menus.ts`): Revert Field Change, Undo
 * Document Deletion, and while the draft holds changes Review Changes, Copy Draft and Discard
 * Changes (registered by `resultViewer.actions.ts`). Copy Draft shows only for a draft that cannot
 * apply as is; Discard asks nothing; during a review or apply each row that changes the draft is
 * off with the reason.
 */

import type { ToastService } from '@renderer/platform/services';
import {
  type DocumentDraftMark,
  fieldStaged,
  markOfDocument
} from '@renderer/results/values/mongoDraftMarks';
import { extractFieldPath } from '@renderer/results/values/pathUtils';
import type { ActionMenuRow, ActionMenuSection } from '@renderer/workspace/providers/actionMenu';
import type {
  ActionAvailability,
  ActionDescriptor
} from '@renderer/workspace/providers/providerActions';
import type { ResultViewerStagedApply } from './resultViewer.stagedApply';
import { BUSY_MONGO_DRAFT_TEXT, type ResultViewerStaging } from './resultViewer.staging';

/** What a staged row reads of a result menu's target. */
export interface StagedMenuTarget {
  readonly kind: string;
  readonly row?: { readonly document: Record<string, unknown>; readonly idKey: string | undefined };
  readonly field?: { readonly path: string };
}

/** The SQL menu's words when there is nothing to review. */
export const NO_CHANGE_TO_REVIEW_TEXT = 'No current change to review.';

export interface StagedMenuDeps {
  staging: Pick<
    ResultViewerStaging,
    | 'count'
    | 'busy'
    | 'staleText'
    | 'marks'
    | 'revertField'
    | 'undoDeletion'
    | 'copyDraft'
    | 'discard'
  >;
  apply?: Pick<ResultViewerStagedApply, 'review' | 'flow' | 'outcome'> | undefined;
  toast?: Pick<ToastService, 'info'> | undefined;
}

const OK: ActionAvailability = { ok: true };
const FIELDS = ['cell', 'field', 'node'] as const;
const DOCUMENTS = ['cell', 'row', 'field', 'document', 'node'] as const;
const EVERY = [...DOCUMENTS, 'background'] as const;

export function stagedDescriptors<K extends string, T extends StagedMenuTarget>(
  deps: StagedMenuDeps
): ActionDescriptor<K, T>[] {
  const { staging, apply } = deps;
  const held = (): ActionAvailability =>
    staging.busy.peek() ? { ok: false, reason: BUSY_MONGO_DRAFT_TEXT } : OK;
  const reviewable = (): ActionAvailability => {
    if (staging.count.peek() === 0) return { ok: false, reason: NO_CHANGE_TO_REVIEW_TEXT };
    const stale = staging.staleText.peek();
    if (stale) return { ok: false, reason: stale };
    return apply?.flow.peek() === 'idle' ? OK : { ok: false, reason: BUSY_MONGO_DRAFT_TEXT };
  };
  const targets = (kinds: readonly string[]) => kinds as readonly K[];
  return [
    {
      id: 'grid.revertCell',
      label: 'Revert Field Change',
      icon: 'undo',
      targets: targets(FIELDS),
      availability: held
    },
    {
      id: 'grid.undoDelete',
      label: 'Undo Document Deletion',
      icon: 'undo',
      targets: targets(DOCUMENTS),
      availability: held
    },
    {
      id: 'grid.review',
      label: 'Review Changes',
      icon: 'diff',
      targets: targets(EVERY),
      availability: reviewable
    },
    { id: 'grid.copyDraft', label: 'Copy Draft', icon: 'copy', targets: targets(EVERY) },
    {
      id: 'grid.discard',
      label: 'Discard Changes',
      icon: 'clear',
      targets: targets(EVERY),
      danger: true,
      availability: held
    }
  ];
}

/** Why a row's change ran nothing: a toast, as the SQL menu's `refused`. */
function said(deps: StagedMenuDeps, refused: string | null): void {
  if (refused) deps.toast?.info('The draft did not change', { detail: refused });
}

export function stagedHandlers<T extends StagedMenuTarget>(
  deps: StagedMenuDeps
): Record<string, (target: T) => unknown> {
  const { staging } = deps;
  return {
    'grid.revertCell': (t) => {
      const idKey = t.row?.idKey;
      if (idKey === undefined || !t.field) return;
      said(deps, staging.revertField(idKey, extractFieldPath(t.field.path).replace(/^\./, '')));
    },
    'grid.undoDelete': (t) => {
      const idKey = t.row?.idKey;
      if (idKey !== undefined) said(deps, staging.undoDeletion(idKey));
    },
    'grid.review': () => void deps.apply?.review(),
    'grid.copyDraft': () => void staging.copyDraft(),
    'grid.discard': () => staging.discard()
  };
}

/** The staged mark of the target's document, while the draft holds changes. */
export function markOfTarget(
  deps: StagedMenuDeps,
  target: StagedMenuTarget
): DocumentDraftMark | undefined {
  return target.row ? markOfDocument(deps.staging.marks.peek(), target.row.document) : undefined;
}

/** Whether the target's field holds a staged change: Revert Field Change shows. */
export function fieldIsStaged(deps: StagedMenuDeps, target: StagedMenuTarget): boolean {
  return !!target.field && fieldStaged(markOfTarget(deps, target), target.field.path);
}

/** Whether the target's document is marked for deletion: Undo Document Deletion shows. */
export function documentIsDeleted(deps: StagedMenuDeps, target: StagedMenuTarget): boolean {
  return markOfTarget(deps, target)?.deleted === true;
}

/** Review Changes, Copy Draft and Discard Changes, while the draft holds changes. */
export function stagedSection(
  deps: StagedMenuDeps,
  row: (id: string, rowId: string) => ActionMenuRow
): ActionMenuSection | undefined {
  if (deps.staging.count.peek() === 0) return undefined;
  // A draft that cannot be applied as it is keeps its changes as text.
  const copyable =
    deps.staging.staleText.peek() !== undefined || deps.apply?.outcome.peek()?.kind === 'partial';
  return {
    id: 'staged',
    items: [
      row('grid.review', 'review-changes'),
      ...(copyable ? [row('grid.copyDraft', 'copy-draft')] : []),
      row('grid.discard', 'discard-changes')
    ]
  };
}
