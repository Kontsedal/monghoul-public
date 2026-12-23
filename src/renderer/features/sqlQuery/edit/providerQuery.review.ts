/**
 * Review and apply of a SQL grid draft. The batch is built by `providerMutations.prepare` and sent
 * to `applyBatch` under one operation id, so a retry after a transport failure answers the run's
 * own outcome and never runs it twice. Committed ends the draft; rolled back keeps it; unknown
 * freezes it.
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import { operationsMap } from '@renderer/data/operationsFeed';
import { PROTECTED_WRITE_CONFIRM } from '@renderer/workspace/providers/sql/sqlWriteConfirm';
import type {
  PgApplyAnswer,
  PgPreparedMutation,
  PgPreviewChange
} from '@shared/providers/postgresql/postgresqlEdit';
import { type SqlResult, WRITE_OUTCOME_UNKNOWN_TEXT } from '@shared/providers/sql/sqlResult';
import type { ProviderMutation } from './providerQuery.mutation';
import { answered, messageOf, OutcomeUnknown, sendBatch } from './review/providerQuery.applyBatch';
import type { PartialOutcome } from './review/providerQuery.partialOutcome';
import { notesOf, partialOf } from './review/providerQuery.partialOutcome';
import { changesOf, createReviewView } from './review/providerQuery.reviewView';

export type { ChangeOutcomeLine, PartialOutcome } from './review/providerQuery.partialOutcome';

/** Where the review and the apply are; `idle` when neither runs. */
export type ReviewFlow = 'idle' | 'preparing' | 'reviewing' | 'applying';

/** The last apply's outcome, as the draft's strip says it. */
export type ApplyOutcome =
  /** `refreshed`: the draft's read ran again. `notes`: ClickHouse notices. */
  | { kind: 'committed'; count: string; refreshed: boolean; notes?: string[] }
  | { kind: 'rolled-back'; message: string; conflict: boolean; row?: string }
  /** `partial`: a ClickHouse batch that ended in part, with each change's status. */
  | { kind: 'unknown'; partial?: PartialOutcome };

/** The longest text of one statement in the write-protection confirm. */
const CONFIRM_SQL_CHARS = 2048;

/** Cut at `CONFIRM_SQL_CHARS`, since a ClickHouse stage can hold 4 MiB of literals. */
const confirmSqlOf = (sql: string): string =>
  sql.length > CONFIRM_SQL_CHARS ? `${sql.slice(0, CONFIRM_SQL_CHARS)}…` : sql;

/** The title of a batch that ended in part, when its line is out of sight. */
export const PARTIAL_TITLE = 'Some changes may not be applied';

export const CONFLICT_TEXT = 'This row changed or is no longer available.';

export interface ReviewInputs {
  tabId: string;
  mutation: ProviderMutation;
  result: ReadSignal<SqlResult | null>;
  /** The database and schema of the draft's request, for the protection strip. */
  database: ReadSignal<string | undefined>;
  schema: ReadSignal<string | null | undefined>;
  /** The outcome line is visible; otherwise a toast says it once. */
  outcomeShown?: () => boolean;
  /** Rerun the shown read after a commit; false when it cannot, else whether it ran. */
  refreshAfterCommit?: (readOperationId: string, resultLimit?: number) => false | Promise<boolean>;
}

const appCodeOf = (error: unknown): string | undefined =>
  (error as { data?: { appCode?: string; code?: string } } | null)?.data?.appCode ??
  (error as { data?: { code?: string } } | null)?.data?.code;

export function createProviderReview(ctx: Ctx, inputs: ReviewInputs) {
  const { tabId, mutation } = inputs;
  const flow = signal<ReviewFlow>('idle');
  const applying = signal<string | null>(null);
  const outcome = signal<ApplyOutcome | null>(null);

  /** The apply's COMMIT went out: its operation turned Cancel off. */
  const committing = computed(() => {
    const operationId = applying.value;
    if (operationId === null) return false;
    return operationsMap.value.get(operationId)?.info.cancellable === false;
  });

  const { viewOf, targetOf } = createReviewView({ mutation, result: inputs.result });

  /** Ends a review or an apply: the draft takes changes again. */
  function settle(): void {
    flow.set('idle');
    applying.set(null);
    mutation.setBusy(false);
  }

  /** Undo one change in the draft; answers the reason when refused. */
  function dropChange(change: PgPreviewChange): string | null {
    if ('draftId' in change.target) return mutation.removeNewRow(change.target.draftId);
    const { rowToken } = change.target;
    if (change.kind === 'delete') return mutation.undoDelete(rowToken);
    const facts = mutation.facts.peek();
    for (const cell of change.cells) {
      const columnId = facts?.editable
        ? facts.columns.find((c) => c.name === cell.column)?.columnId
        : undefined;
      if (columnId === undefined) return `The column ${cell.column} is not in the result.`;
      const refused = mutation.revertCell(rowToken, columnId);
      if (refused) return refused;
    }
    return null;
  }

  /** Forgets the server's preview of the tab (Back, a dropped answer). */
  function discardPreview(previewId: string): void {
    // By its ID: a late discard never ends a newer preview of the tab.
    void ctx.deps.trpc.providerMutations.discard.mutate({ tabId, previewId }).catch(() => {});
  }

  /** A toast of the outcome, only when its line is out of sight. */
  function tellOutOfSight(title: string, detail: string, ok = false): void {
    if (inputs.outcomeShown?.() ?? true) return;
    if (ok) ctx.deps.toast.success(title, { detail });
    else ctx.deps.toast.error(title, { detail });
  }

  function settleOutcome(answer: PgApplyAnswer, prepared: PgPreparedMutation): void {
    const { result } = answer;
    if (answer.status === 'success') {
      // The change count: a ClickHouse statement is a stage of many changes.
      const count = result.affectedRows ?? String(changesOf(prepared).length);
      const read = appliedRead;
      mutation.committed();
      // Rerun the read under the line; if it cannot, the line says to refresh.
      const refresh =
        read === null
          ? false
          : (inputs.refreshAfterCommit?.(read, inputs.result.peek()?.resultLimit) ?? false);
      const title = `${count} ${count === '1' ? 'change' : 'changes'} committed`;
      // The outcome line over the grid says it; no toast repeats it.
      const notes = notesOf(result);
      const line = {
        kind: 'committed',
        count,
        refreshed: refresh !== false,
        ...(notes.length > 0 ? { notes } : {})
      } as const;
      keepThroughRead = refresh !== false;
      outcome.set(line);
      if (refresh === false) {
        mutation.readSettled();
        tellOutOfSight(title, 'Results need refresh.', true);
        return;
      }
      void refresh.then(
        (ran) => settleRefresh(line, title, ran),
        () => settleRefresh(line, title, false)
      );
      return;
    }
    if (answer.status === 'unknown') {
      const partial = partialOf(result, prepared, targetOf);
      outcome.set(partial ? { kind: 'unknown', partial } : { kind: 'unknown' });
      mutation.markUnknown();
      if (partial) tellOutOfSight(PARTIAL_TITLE, partial.message);
      else tellOutOfSight('Write outcome unknown', WRITE_OUTCOME_UNKNOWN_TEXT);
      return;
    }
    if (answer.status === 'rejected') {
      ctx.deps.toast.error('The changes were not applied', {
        detail: result.error?.message ?? 'Another run of this tab is on.'
      });
      return;
    }
    const conflict = result.error?.code === 'ROW_CONFLICT';
    const index = result.error?.changeIndex;
    // By its change index: a ClickHouse statement is a stage of many changes.
    const statement =
      index === undefined
        ? undefined
        : changesOf(prepared).find((change) => change.changeIndex === index);
    const row =
      statement === undefined
        ? undefined
        : 'rowToken' in statement.target
          ? mutation.keyTextOf(statement.target.rowToken)
          : 'a new row';
    // The server's conflict text names its cause.
    const conflictText = result.error?.message || CONFLICT_TEXT;
    const message =
      answer.status === 'cancelled'
        ? 'Stopped before the commit. The changes were rolled back.'
        : conflict
          ? conflictText
          : (result.error?.message ?? 'The database refused the changes.');
    outcome.set({
      kind: 'rolled-back',
      message,
      conflict,
      ...(row === undefined ? {} : { row })
    });
    tellOutOfSight('Changes rolled back', row === undefined ? message : `${message} (${row})`);
    // The grid marks the row the conflict names.
    mutation.markConflict(
      conflict && statement !== undefined && 'rowToken' in statement.target
        ? statement.target.rowToken
        : null
    );
  }

  /** The answer of the read a commit ran again: a read that did not run says to refresh. */
  function settleRefresh(
    line: Extract<ApplyOutcome, { kind: 'committed' }>,
    title: string,
    ran: boolean
  ): void {
    if (!ran) {
      keepThroughRead = false;
      mutation.readSettled();
      if (outcome.peek() === line) outcome.set({ ...line, refreshed: false });
    }
    tellOutOfSight(title, ran ? 'The rows were read again.' : 'Results need refresh.', true);
  }

  /** The read the applied draft was staged on, for the read after the commit. */
  let appliedRead: string | null = null;
  /** The next read is the one an apply ran again: it keeps the committed line. */
  let keepThroughRead = false;

  async function apply(prepared: PgPreparedMutation): Promise<void> {
    if (prepared.writeProtected) {
      const ok = await ctx.deps.confirm.ask({
        ...PROTECTED_WRITE_CONFIRM,
        message: 'These changes write to a protected connection. Apply them anyway?',
        confirmLabel: 'Apply Anyway',
        protection: {
          connectionName: prepared.connectionName,
          dbName: inputs.database.peek() ?? '',
          ...(inputs.schema.peek() ? { schemaName: inputs.schema.peek() as string } : {}),
          operations: [
            ...(prepared.counts.updates > 0 ? ['UPDATE'] : []),
            ...(prepared.counts.deletes > 0 ? ['DELETE'] : []),
            ...(prepared.counts.inserts > 0 ? ['INSERT'] : [])
          ],
          statement: prepared.statements.map((s) => `${confirmSqlOf(s.sql)};`).join('\n')
        }
      });
      if (!ok) {
        discardPreview(prepared.previewId);
        return;
      }
    }
    const operationId = crypto.randomUUID();
    flow.set('applying');
    applying.set(operationId);
    try {
      const answer = await sendBatch(ctx, tabId, {
        previewId: prepared.previewId,
        expectedDigest: prepared.digest,
        operationId,
        ...(prepared.writeProtected ? { confirmedProtection: true as const } : {})
      });
      settleOutcome(answer, prepared);
    } catch (error) {
      if (!answered(error) || error instanceof OutcomeUnknown) {
        // Asked twice with no answer, or the second ask failed: the batch may have committed.
        outcome.set({ kind: 'unknown' });
        mutation.markUnknown();
        return;
      }
      const code = appCodeOf(error);
      if (code === 'EDIT_SNAPSHOT_EXPIRED' || code === 'SCHEMA_CHANGED') mutation.markStale();
      ctx.deps.toast.error('The changes were not applied', { detail: messageOf(error) });
    }
  }

  /** Build the batch, show it, and apply on the user's word; `shown` false skips the dialog. */
  async function review(shown = true, direct = false): Promise<void> {
    if (flow.peek() !== 'idle') return;
    mutation.markConflict(null);
    const staged = mutation.changes();
    if (!staged) {
      ctx.deps.toast.info('Nothing to review', {
        detail: mutation.stale.peek()
          ? 'The result changed since these edits. Reload rows to keep them, or copy or discard the draft.'
          : 'Stage a change first.'
      });
      return;
    }
    const before = mutation.draft.peek();
    flow.set('preparing');
    mutation.setBusy(true);
    outcome.set(null);
    try {
      let prepared: PgPreparedMutation;
      try {
        prepared = await ctx.deps.trpc.providerMutations.prepare.mutate({
          tabId,
          operationId: staged.operationId,
          snapshotId: staged.snapshotId,
          changes: staged.changes
        });
      } catch (error) {
        const code = appCodeOf(error);
        if (code === 'EDIT_SNAPSHOT_EXPIRED' || code === 'SCHEMA_CHANGED') mutation.markStale();
        // A direct write (Stage edits off) asked for no review: its change was not saved.
        const title = direct ? 'The change was not saved' : 'The changes could not be reviewed';
        ctx.deps.toast.error(title, { detail: messageOf(error) });
        return;
      }
      // A draft that changed while the batch was built drops the late answer.
      if (mutation.draft.peek() !== before || mutation.stale.peek()) {
        discardPreview(prepared.previewId);
        return;
      }
      flow.set('reviewing');
      const choice = shown ? await ctx.deps.mutationReview.show(viewOf(prepared)) : 'apply';
      if (choice === 'back') {
        discardPreview(prepared.previewId);
        return;
      }
      // `again` and a discard keep the dialog open for the next review.
      if (choice === 'again') {
        settle();
        try {
          await review();
        } finally {
          ctx.deps.mutationReview.close();
        }
        return;
      }
      // A discarded change invalidates the digest, so prepare the rest again.
      if (typeof choice === 'object') {
        discardPreview(prepared.previewId);
        settle();
        try {
          const change = changesOf(prepared).find((c) => c.changeIndex === choice.discard);
          const refused = change ? dropChange(change) : 'The change is not in the batch.';
          if (refused) {
            ctx.deps.toast.error('The change could not be discarded', { detail: refused });
            return;
          }
          if (mutation.count.peek() > 0) await review();
        } finally {
          ctx.deps.mutationReview.close();
        }
        return;
      }
      appliedRead = staged.operationId;
      await apply(prepared);
    } finally {
      if (flow.peek() !== 'idle' || mutation.busy.peek()) settle();
    }
  }

  // A new read ends a committed or rolled-back line; unknown stays until dismissed.
  let shownRead = inputs.result.peek()?.operationId;
  ctx.effect(() => {
    const operationId = inputs.result.value?.operationId;
    if (operationId === shownRead) return;
    shownRead = operationId;
    if (keepThroughRead && outcome.peek()?.kind === 'committed') {
      keepThroughRead = false;
      return;
    }
    if (outcome.peek()?.kind !== 'unknown') outcome.set(null);
  });
  // A rolled-back line ends with its draft: Discard leaves nothing it speaks of.
  ctx.effect(() => {
    if (mutation.count.value === 0 && outcome.peek()?.kind === 'rolled-back') outcome.set(null);
  });

  /** The draft cannot be applied as it is: stale, or rolled back (Copy draft). */
  const copyable = computed(() => mutation.stale.value || outcome.value?.kind === 'rolled-back');

  // Ctrl+K `Review pending changes` of this tab.
  ctx.on(ctx.deps.events.reviewChangesHotkey, ({ tabId: target }) => {
    if (target === inputs.tabId) void review();
  });

  return {
    flow: computed(() => flow.value),
    committing,
    outcome: computed(() => outcome.value),
    /** The operation of the apply in flight, for Stop. */
    applying: computed(() => applying.value),
    review: () => review(),
    /** Apply with no dialog; protection still asks. `direct`: one unstaged edit. */
    applyNow: (direct = false) => review(false, direct),
    copyable,
    /** Stop: works until the commit starts (the sidecar ignores it from then). */
    stop(): void {
      const operationId = applying.peek();
      if (operationId === null || committing.peek()) return;
      void ctx.deps.trpc.tab.stopOperation.mutate({ operationId }).catch(() => {});
    },
    dismissOutcome(): void {
      outcome.set(null);
      mutation.markConflict(null);
    }
  };
}

export type ProviderReview = ReturnType<typeof createProviderReview>;
