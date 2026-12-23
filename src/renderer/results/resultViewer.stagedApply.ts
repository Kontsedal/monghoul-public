/**
 * Review and Apply of a MongoDB result's staged edits (`resultViewer.staging.ts` keeps the draft),
 * following the SQL draft's flow but writing one generated script (`stagedApplyScript`) through
 * `tab.executeGenerated`. No transaction: each change is written in order and gets its own status
 * (`parseApplyAnswer`).
 *
 * - Review opens `deps.mutationReview` with `stagedReviewView`; Discard on a row removes that
 *   change, and the last discard closes the dialog.
 * - Apply from the strip applies with no dialog, unless the draft holds a delete: the review
 *   replaces the delete confirm.
 * - The target is the draft's source (connection, database, collection, revision), never the tab's
 *   current target; a mismatch makes the draft stale.
 * - Write protection asks once for the whole script; the window sends the digest and the sidecar
 *   checks again. A refused confirm writes nothing.
 * - An applied update is written into the cached result and leaves the draft; an applied delete
 *   leaves both (`removeDocuments`). A change not applied stays with its reason; a conflict marks
 *   its document; any unknown outcome makes the draft stale.
 * - Stop cancels the operation; changes the script did not answer for are unknown.
 */

import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import type { PartialOutcome } from '@renderer/features/sqlQuery/edit/providerQuery.review';
import { toExtendedJSON } from '@renderer/results/values/extendedJSON';
import type { NotAppliedChanges } from '@renderer/results/values/mongoDraftMarks';
import {
  type MongoDraftChange,
  type MongoEditDraft,
  orderedChanges
} from '@renderer/results/values/mongoEditDraft';
import { outcomeLines, stagedReviewView } from '@renderer/results/values/mongoStagedReview';
import {
  type ApplyAnswer,
  type ChangeOutcome,
  CONFLICT_TEXT,
  NO_ANSWER_TEXT,
  parseApplyAnswer,
  stagedApplyScript
} from '@renderer/results/values/stagedApplyCodegen';
import { checkWriteProtection } from '@renderer/utils/writeProtection';
import type { QueryTab } from '@shared/types';
import type { DocumentSelectionState } from './documentSelection';
import {
  RESULT_CHANGED,
  resultGeneration,
  type WriteAuthority,
  type WriteTarget
} from './resultViewer.source';
import type { ResultViewerStaging } from './resultViewer.staging';
import {
  type GeneratedWrite,
  patchResultField,
  type RemovedDocuments,
  type ResultTabCacheUpdater,
  removeDocuments
} from './resultViewer.writes';

/** Where the review and the apply are; `idle` when neither runs. */
export type StagedApplyFlow = 'idle' | 'reviewing' | 'applying';

/** The last apply's outcome, as the line over the result says it. */
export type StagedApplyOutcome =
  | { kind: 'applied'; count: number }
  /** Some change was not applied or is unknown: each change's status and reason. */
  | { kind: 'partial'; text: string; unknown: boolean; partial: PartialOutcome };

/** Nothing to review: the draft holds no change. */
export const NOTHING_TO_REVIEW_TEXT = 'Stage a change first.';

export interface StagedApplyCollaborators {
  tabId: () => string;
  staging: ResultViewerStaging;
  generation: ReadSignal<string>;
  /** Where a document write goes now, or why it cannot. */
  writeAuthority: ReadSignal<WriteAuthority>;
  applyResultPatch: (updater: ResultTabCacheUpdater) => void;
  setSuppressViewReset: (next: boolean) => void;
  executeGeneratedMutation: {
    run: (vars: GeneratedWrite) => Promise<{ success: boolean; error?: string; result?: unknown }>;
  };
  /** A delete moves the rows that stay selected. */
  selection: Pick<DocumentSelectionState, 'retain'>;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The line over the result for the statuses of an apply. */
export function outcomeOf(
  changes: readonly MongoDraftChange[],
  outcomes: readonly ChangeOutcome[]
): StagedApplyOutcome {
  const applied = outcomes.filter((o) => o.status === 'applied').length;
  if (applied === changes.length) return { kind: 'applied', count: applied };
  const unknown = outcomes.filter((o) => o.status === 'unknown').length;
  const notApplied = outcomes.filter((o) => o.status === 'notApplied').length;
  const text =
    unknown > 0
      ? `Write outcome unknown for ${plural(unknown, 'change', 'changes')}. Check the documents before a new apply.`
      : `${plural(notApplied, 'change was', 'changes were')} not applied.`;
  return {
    kind: 'partial',
    text,
    unknown: unknown > 0,
    partial: { message: text, changes: outcomeLines(changes, outcomes), notes: [] }
  };
}

export function createResultViewerStagedApply(ctx: Ctx, collaborators: StagedApplyCollaborators) {
  const {
    tabId,
    staging,
    generation,
    writeAuthority,
    applyResultPatch,
    setSuppressViewReset,
    executeGeneratedMutation,
    selection
  } = collaborators;

  const flow = signal<StagedApplyFlow>('idle');
  const outcome = signal<StagedApplyOutcome | null>(null);
  /** The operation of the apply in flight, for Stop. */
  const applying = signal<string | null>(null);

  /** The held draft of the result shown now, with changes; or null after a toast that says why. */
  function heldDraft(): MongoEditDraft | null {
    const held = staging.draft.peek();
    if (!held || staging.count.peek() === 0) {
      ctx.deps.toast.info('Nothing to review', { detail: NOTHING_TO_REVIEW_TEXT });
      return null;
    }
    const staleText = staging.staleText.peek();
    if (staleText) {
      ctx.deps.toast.info('The changes cannot be applied', { detail: staleText });
      return null;
    }
    return held;
  }

  /**
   * The write target of the draft's source, or undefined after a toast: the result changed, or
   * the target turned not ok or names another place, and then the draft is stale.
   */
  function targetOf(held: MongoEditDraft, title: string): WriteTarget | undefined {
    const authority = writeAuthority.peek();
    const { source } = held;
    const reason =
      generation.peek() !== source.generation
        ? RESULT_CHANGED
        : !authority.ok
          ? authority.reason
          : authority.target.connectionId !== source.connectionId ||
              authority.target.dbName !== source.dbName ||
              authority.target.configRevision !== source.configRevision
            ? RESULT_CHANGED
            : undefined;
    if (reason !== undefined || !authority.ok) {
      ctx.deps.toast.warning(title, { detail: reason ?? RESULT_CHANGED });
      return undefined;
    }
    return authority.target;
  }

  /** The script's statuses, written into the cache and the draft, and the line over the result. */
  function settle(
    held: MongoEditDraft,
    changes: readonly MongoDraftChange[],
    outcomes: readonly ChangeOutcome[]
  ): void {
    const applied = changes.filter((_, index) => outcomes[index]?.status === 'applied');
    const updates = applied.filter((change) => change.kind === 'update');
    const deletes = new Set(applied.filter((c) => c.kind === 'delete').map((c) => c.idKey));
    let removed: RemovedDocuments | null = null;
    if (applied.length > 0) {
      // As the inline save: the patched result is no new result, so the view stays.
      setSuppressViewReset(true);
      applyResultPatch((oldTab) => {
        // A run that landed meanwhile owns the cache: its rows are not the draft's.
        if (
          oldTab?.type !== 'query' ||
          resultGeneration(oldTab.result) !== held.source.generation
        ) {
          return oldTab;
        }
        let tab: QueryTab = oldTab;
        for (const change of updates) {
          if (change.kind !== 'update') continue;
          for (const field of change.fields) {
            const patched = patchResultField(
              tab,
              {
                generation: held.source.generation,
                idKey: change.idKey,
                fieldPath: field.editPath
              },
              toExtendedJSON(field.after.value, field.after.type)
            );
            if (patched) tab = patched.tab;
          }
        }
        removed = deletes.size > 0 ? removeDocuments(tab, deletes) : null;
        return removed ? removed.tab : tab;
      });
      // The selected rows that stay move with their documents.
      const kept = (removed as RemovedDocuments | null)?.kept;
      if (kept) selection.retain(kept);
      staging.removeApplied(applied.map((change) => change.idKey));
    }
    const notApplied = new Map<string, { reason: string; conflict: boolean }>();
    changes.forEach((change, index) => {
      const status = outcomes[index];
      if (status?.status === 'notApplied') {
        notApplied.set(change.idKey, {
          reason: status.reason,
          conflict: status.reason === CONFLICT_TEXT
        });
      }
    });
    staging.setNotApplied(notApplied as NotAppliedChanges);
    if (outcomes.some((o) => o.status === 'unknown')) staging.markStale();
    outcome.set(outcomeOf(changes, outcomes));
  }

  /** Writes the held draft: the protection confirm, the script, its statuses. */
  async function run(held: MongoEditDraft): Promise<void> {
    const target = targetOf(held, 'Nothing was applied');
    if (!target) return;
    const { source } = held;
    const changes = orderedChanges(held);
    const code = stagedApplyScript(source.collection, changes);
    const operations = checkWriteProtection(target.writeProtection, source.dbName, code);
    if (operations.length > 0) {
      const confirmed = await ctx.deps.confirm.ask({
        title: 'Write-Protected Connection',
        message: `These ${plural(changes.length, 'change writes', 'changes write')} to protected scope. Apply anyway?`,
        confirmLabel: 'Apply Anyway',
        cancelLabel: 'Cancel',
        variant: 'danger',
        protection: {
          connectionName: target.connectionName ?? 'this connection',
          dbName: source.dbName,
          collectionName: source.collection,
          operations
        }
      });
      if (!confirmed) return;
      // The dialog awaited: a run, or a change of the connection, may have landed.
      if (!targetOf(held, 'Nothing was applied')) return;
    }
    const operationId = crypto.randomUUID();
    flow.set('applying');
    applying.set(operationId);
    outcome.set(null);
    staging.setNotApplied(new Map());
    let answer: ApplyAnswer;
    try {
      const answered = await executeGeneratedMutation.run({
        connectionId: source.connectionId,
        dbName: source.dbName,
        configRevision: source.configRevision,
        code,
        // Past the confirm: the sidecar gets the digest of this script.
        confirmed: operations.length > 0,
        operationId
      });
      // An empty answer says nothing of the changes: each is unknown.
      answer = answered ?? { success: false, error: NO_ANSWER_TEXT };
    } catch (error) {
      // No answer: the script may have run in part.
      answer = { success: false, error: messageOf(error) };
    } finally {
      applying.set(null);
    }
    settle(held, changes, parseApplyAnswer(answer, changes.length));
  }

  /** Holds the draft while `work` runs: no stage, revert or discard meanwhile. */
  async function holding(work: () => Promise<void>): Promise<void> {
    if (flow.peek() !== 'idle') return;
    staging.setBusy(true);
    try {
      await work();
    } finally {
      flow.set('idle');
      applying.set(null);
      staging.setBusy(false);
    }
  }

  /** Review: the dialog, its discards, and the apply on the user's word. */
  async function review(): Promise<void> {
    const first = heldDraft();
    if (!first) return;
    await holding(async () => {
      flow.set('reviewing');
      for (;;) {
        const held = staging.draft.peek();
        if (!held || staging.count.peek() === 0) {
          ctx.deps.mutationReview.close();
          return;
        }
        const target = writeAuthority.peek();
        const name = target.ok ? (target.target.connectionName ?? held.source.connectionId) : '';
        const choice = await ctx.deps.mutationReview.show(stagedReviewView(held, name));
        if (choice === 'back') return;
        if (choice === 'apply') {
          await run(held);
          return;
        }
        if (typeof choice === 'object') {
          const dropped = orderedChanges(held)[choice.discard];
          // The draft is held by this review: the discard is the review's own change.
          staging.setBusy(false);
          const refused = dropped ? staging.dropChange(dropped) : 'The change is not in the draft.';
          staging.setBusy(true);
          if (refused) {
            ctx.deps.mutationReview.close();
            ctx.deps.toast.error('The change could not be discarded', { detail: refused });
            return;
          }
        }
        // `again` and a discard: the dialog stays open and shows the draft as it is now.
      }
    });
  }

  /** Apply with no dialog; a draft with a delete opens the review, which replaces the delete confirm. */
  async function applyNow(): Promise<void> {
    const held = heldDraft();
    if (!held) return;
    if (held.deletes.size > 0) {
      await review();
      return;
    }
    await holding(() => run(held));
  }

  // A new result ends the line of an apply that wrote all or refused some; an unknown outcome
  // stays until Dismiss, because the user has to check the documents.
  let shownGeneration = generation.peek();
  ctx.effect(() => {
    const now = generation.value;
    if (now === shownGeneration) return;
    shownGeneration = now;
    const line = outcome.peek();
    if (line && !(line.kind === 'partial' && line.unknown)) outcome.set(null);
  });
  // A line of changes not applied ends with its draft: Discard leaves nothing it speaks of.
  ctx.effect(() => {
    const line = outcome.peek();
    if (staging.count.value === 0 && line?.kind === 'partial' && !line.unknown) outcome.set(null);
  });

  // Ctrl+K `Review pending changes` of this tab (`query.reviewChanges`).
  ctx.on(ctx.deps.events.reviewChangesHotkey, ({ tabId: target }) => {
    if (target === tabId()) void review();
  });

  return {
    flow: computed(() => flow.value),
    outcome: computed(() => outcome.value),
    review,
    applyNow,
    /** Stop: cancels the write's operation; the changes with no answer are unknown. */
    stop(): void {
      const operationId = applying.peek();
      if (operationId === null) return;
      void ctx.deps.trpc.operations.cancelTask.mutate({ operationId }).catch(() => {});
    },
    dismissOutcome(): void {
      outcome.set(null);
      staging.setNotApplied(new Map());
    }
  };
}

export type ResultViewerStagedApply = ReturnType<typeof createResultViewerStagedApply>;
