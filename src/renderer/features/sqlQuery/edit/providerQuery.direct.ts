/**
 * Grid edits that write at once: a connection whose Stage edits setting is off (PostgreSQL and
 * SQLite; ClickHouse always stages). The edit takes the same path as an Apply: it stages the one
 * change in the draft, and `review.applyNow` prepares and applies it with every server check (the
 * edit snapshot, the revision, read-only access, the row check, the limits, an open transaction).
 *
 * - **When an edit writes.** Only while the draft holds no change. A draft that holds changes, from
 *   a failed write or from edits made before the setting went off, takes new edits as staged
 *   changes, so the grid never mixes written and pending edits. The strip then works as before.
 * - **A failed write** keeps its change in the draft. The strip and the outcome line say what
 *   they say for a failed Apply, with Review, Apply and Discard, so no edit goes without words.
 * - **The write and the read after it.** A commit ends the read's edit snapshot, and the draft's
 *   read runs again (`refreshAfterCommit`). Until that read lands (`mutation.afterCommit`) no edit
 *   starts and no change stages (`WRITING_TEXT`), because the new rows replace the old ones and
 *   close an open editor. Tab remembers the next cell, and the editor opens there when the rows
 *   land (`providerQuery.edit.ts`).
 * - **Write Protection** asks before each write, as it asks before each Apply.
 * - **Undo.** A direct change of one cell keeps the value it replaced, when that value was whole.
 *   The committed line offers Undo while it shows and the row is found again by its key in the new
 *   read; Undo writes the old value through the same path.
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import type { PgEditValue } from '@shared/providers/postgresql/postgresqlEdit';
import type { SqlCell } from '@shared/providers/sql/sqlResult';
import type { ProviderMutation, StageAnswer } from './providerQuery.mutation';
import type { ApplyOutcome, ProviderReview } from './providerQuery.review';

/** Why an edit waits: a direct write, or the read after it, runs. */
export const WRITING_TEXT = 'The last change is being written. Wait until the rows are read again.';

/** The cell a direct write changed, found again by its key, and the value it replaced. */
interface UndoTarget {
  key: readonly (SqlCell | undefined)[];
  /** The column's name: a column made again under another ID is found by name. */
  column: string;
  value: PgEditValue;
}

export interface DirectInputs {
  mutation: ProviderMutation;
  review: ProviderReview;
  /** The connection's edits stage (the setting on, ClickHouse, or a profile not read yet). */
  stages: ReadSignal<boolean>;
}

export function createProviderDirect(ctx: Ctx, inputs: DirectInputs) {
  const { mutation, review } = inputs;
  /** A direct write runs: from its stage until its apply answers. */
  const writing = signal(false);
  /** The Undo of the last direct write, with the committed line it belongs to. */
  const undo = signal<{ target: UndoTarget; line: ApplyOutcome } | null>(null);

  /** Edits write at once: the setting is off, and the draft holds no change. */
  const saves = computed(
    () => !inputs.stages.value && mutation.count.value === 0 && !mutation.stale.value
  );

  /** A direct write or the read after it runs: no edit starts and nothing stages. */
  const blocked = computed(
    () => !inputs.stages.value && (writing.value || mutation.afterCommit.value)
  );

  /** The value a cell holds in the shown read, when it is whole: what Undo writes back. */
  function undoTargetOf(rowToken: string, columnId: string): UndoTarget | null {
    const value = mutation.readValueOf(rowToken, columnId);
    const key = mutation.keyOfToken(rowToken);
    const column = mutation.columnNameOf(columnId);
    return value === null || key === null || column === null ? null : { key, column, value };
  }

  async function write(target: UndoTarget | null): Promise<void> {
    writing.set(true);
    undo.set(null);
    try {
      await review.applyNow(true);
    } finally {
      writing.set(false);
    }
    const line = review.outcome.peek();
    if (target && line?.kind === 'committed' && line.refreshed) undo.set({ target, line });
  }

  /**
   * Runs a staging intent. With the setting on, or with changes in the draft, it only stages.
   * Else it stages the one change and writes it at once. Answers why nothing staged, or null.
   * `cell` names the one cell an update changes, so its committed line can offer Undo.
   */
  function run(
    intent: () => StageAnswer,
    cell?: { rowToken: string; columnId: string; undo?: false }
  ): StageAnswer {
    if (blocked.peek()) return WRITING_TEXT;
    const now = saves.peek();
    const target =
      now && cell && cell.undo !== false ? undoTargetOf(cell.rowToken, cell.columnId) : null;
    const answer = intent();
    if (answer !== null || !now) return answer;
    void write(target);
    return null;
  }

  /** The row and the column of the Undo in the shown read, or null when it cannot run now. */
  function undoPlace(): { rowToken: string; columnId: string; value: PgEditValue } | null {
    const kept = undo.value;
    if (kept === null || review.outcome.value !== kept.line || blocked.value) return null;
    if (!saves.value) return null;
    const rowToken = mutation.tokenOfKey(kept.target.key);
    const columnId = mutation.columnIdOf(kept.target.column);
    if (rowToken === null || columnId === null) return null;
    return { rowToken, columnId, value: kept.target.value };
  }
  const undoable = computed(() => undoPlace() !== null);

  // The line Undo belongs to went away: a new read, Dismiss, another outcome.
  ctx.effect(() => {
    const kept = undo.value;
    if (kept !== null && review.outcome.value !== kept.line) undo.set(null);
  });

  return {
    /** Edits write at once now: the editor's word is Save, and Enter saves. */
    saves,
    /** A direct write runs, from its stage until its apply answers. */
    writing: computed(() => writing.value),
    /** A direct write or the read after it runs: no edit starts and nothing stages. */
    blocked,
    run,
    /** The committed line of the last direct write offers Undo. */
    undoable,
    /** Writes the value the last direct change replaced, through the same path. */
    undo(): void {
      const place = undoPlace();
      if (place === null) return;
      const answer = run(() => mutation.setCell(place.rowToken, place.columnId, place.value), {
        ...place,
        undo: false
      });
      if (answer !== null) ctx.deps.toast.error('The change was not undone', { detail: answer });
    },
    /**
     * Asks before a direct delete of rows, with the table and the count (MongoDB's Delete
     * Document). True with no question when the delete only stages.
     */
    async confirmDelete(count: number): Promise<boolean> {
      if (!saves.peek()) return true;
      const facts = mutation.facts.peek();
      const table = facts?.editable
        ? `${facts.relation.schema}.${facts.relation.name}`
        : 'the table';
      const rows = count === 1 ? 'the row' : `${count.toLocaleString('en-US')} rows`;
      return ctx.deps.confirm.ask({
        title: count === 1 ? 'Delete row?' : `Delete ${count.toLocaleString('en-US')} rows?`,
        message: `This will permanently delete ${rows} from "${table}". This cannot be undone.`,
        confirmLabel: count === 1 ? 'Delete' : `Delete ${count.toLocaleString('en-US')}`,
        cancelLabel: 'Cancel',
        variant: 'danger'
      });
    }
  };
}

export type ProviderDirect = ReturnType<typeof createProviderDirect>;
