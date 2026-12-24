/**
 * What the SQL table dialogs share: the profile's access mode, the preview that
 * keeps the last good statement while the design has problems, the problems a field shows before
 * and after the first Create, and the run with its three endings. Create Table and Add Column use
 * it; each owns its own form.
 */
import { type Ctx, computed, createQuery, type ReadSignal, signal } from '@kontsedal/olas-core';
import { sqlProfileViewQuery } from '@renderer/data/queries/catalog/postgresqlCatalog';
import {
  cancelSqlDesignAction,
  openSqlDesignDraft,
  runSqlDesignAction,
  type SqlDesignOutcome
} from '@renderer/workspace/providers/sql/sqlDesignActions';
import { designStatement } from '@shared/providers/sql/tableDesign/tableDesign';
import type {
  DesignResult,
  FieldProblem,
  TableDesign
} from '@shared/providers/sql/tableDesign/tableDesign.types';
import { nanoid } from 'nanoid';
import type { DesignRunNote } from './tableDialogs.types';

/**
 * The problems the fields show. A required field that is empty (`required`) waits for the first
 * Create, so a new dialog shows no red; every other problem shows at once, such as a default with
 * a comment or SQLite's NOT NULL column with no default.
 */
export function visibleProblems(
  problems: readonly FieldProblem[],
  attempted: boolean
): FieldProblem[] {
  if (attempted) return [...problems];
  return problems.filter((problem) => problem.required !== true);
}

/**
 * The line under a stale statement: what to fix when a field is marked, else what is still
 * missing, such as "Enter a name.", so the line never points at a mark that is not there.
 */
export function previewHint(
  all: readonly FieldProblem[],
  visible: readonly FieldProblem[]
): string | null {
  if (all.length === 0) return null;
  if (visible.length > 0) return 'Fix the marked fields to update the SQL.';
  const first = all[0];
  if (!first) return null;
  const place = placeOf(first.path);
  return place === null ? first.message : `${place}: ${first.message}`;
}

/**
 * Where a problem is, in the words the dialog uses: "Column 4", "Key 2", "Schema". Null for a
 * place the dialog shows by itself, such as the table's own name field.
 */
export function placeOf(path: string): string | null {
  const column = /^columns\.(\d+)\./.exec(path);
  if (column) return `Column ${Number(column[1]) + 1}`;
  const key = /^keys\.(\d+)\./.exec(path);
  if (key) return `Key ${Number(key[1]) + 1}`;
  if (path === 'target') return 'Schema';
  return null;
}

export type { DesignRunNote } from './tableDialogs.types';

/** The text of a run that did not succeed, as the dialog shows it in place. */
export function noteOf(
  outcome: Exclude<SqlDesignOutcome, { status: 'success' | 'declined' }>
): DesignRunNote {
  if (outcome.status === 'refused') return { tone: 'error', message: outcome.message, notices: [] };
  if (outcome.status === 'unknown') {
    return {
      tone: 'warning',
      message: `${outcome.message} Check the database before you run it again.`,
      notices: outcome.notices
    };
  }
  if (outcome.status === 'cancelled') {
    return { tone: 'warning', message: 'The change was stopped.', notices: outcome.notices };
  }
  return { tone: 'error', message: outcome.message, notices: outcome.notices };
}

export interface DesignDialogState {
  readOnly: ReadSignal<boolean>;
  result: ReadSignal<DesignResult>;
  /** The statement the preview shows: the current one, or the last good one while problems hold. */
  preview: ReadSignal<string>;
  /** The preview is the last good statement, not the current design's. */
  previewStale: ReadSignal<boolean>;
  /** The line under a stale preview (`previewHint`). */
  hint: ReadSignal<string | null>;
  /**
   * A problem that is not an empty required field: Create waits. With only required fields
   * empty, Create stays on, and a click marks them.
   */
  blocked: ReadSignal<boolean>;
  problems: ReadSignal<FieldProblem[]>;
  attempted: ReadSignal<boolean>;
  /** From Create to the run's end: the review, the confirm and the run. */
  pending: ReadSignal<boolean>;
  /** The statement went to the server: Stop can cancel it now. */
  executing: ReadSignal<boolean>;
  note: ReadSignal<DesignRunNote | null>;
  /** Runs the design; answers true when it succeeded. */
  run(): Promise<boolean>;
  /**
   * Stop: cancels the statement on the server when it went out, or keeps it from going out when
   * the review or the confirm still holds it.
   */
  stop(): void;
  openDraft(): Promise<boolean>;
  /** The preview's statement to the clipboard, when it is the current design's. */
  copy(): void;
  clearNote(): void;
}

export function createDesignDialogState(
  ctx: Ctx,
  connectionId: string,
  design: ReadSignal<TableDesign>
): DesignDialogState {
  const profile = createQuery(ctx, sqlProfileViewQuery, () => [connectionId] as [string]);
  const readOnly = computed(() => {
    const view = profile.data.value as { config?: { accessMode?: string } } | undefined;
    return view?.config?.accessMode === 'read-only';
  });
  const result = computed(() => designStatement(design.value));
  // The last good statement, which the preview keeps, dimmed, while a field has a problem.
  const lastGood = signal('');
  ctx.effect(() => {
    const now = result.value;
    if (now.ok) lastGood.set(now.text);
  });
  const preview = computed(() => {
    const now = result.value;
    return now.ok ? now.text : lastGood.value;
  });
  const attempted = signal(false);
  const pending = signal(false);
  const executing = signal(false);
  const note = signal<DesignRunNote | null>(null);
  let operationId: string | null = null;
  let stopRequested = false;
  const problems = computed(() => {
    const now = result.value;
    return now.ok ? [] : visibleProblems(now.problems, attempted.value);
  });

  return {
    readOnly,
    result,
    preview,
    previewStale: computed(() => !result.value.ok),
    hint: computed(() => {
      const now = result.value;
      return now.ok ? null : previewHint(now.problems, problems.value);
    }),
    blocked: computed(() => {
      const now = result.value;
      return !now.ok && now.problems.some((problem) => problem.required !== true);
    }),
    problems,
    attempted,
    pending,
    executing,
    note,
    async run() {
      attempted.set(true);
      if (!result.peek().ok || pending.peek() || readOnly.peek()) return false;
      pending.set(true);
      note.set(null);
      stopRequested = false;
      const id = nanoid();
      operationId = id;
      try {
        const outcome = await runSqlDesignAction(ctx.deps, connectionId, design.peek(), id, {
          onExecute: () => executing.set(true),
          stopped: () => stopRequested
        });
        if (outcome.status === 'success') return true;
        if (outcome.status !== 'declined') note.set(noteOf(outcome));
        return false;
      } finally {
        pending.set(false);
        executing.set(false);
        operationId = null;
      }
    },
    stop() {
      if (!pending.peek()) return;
      stopRequested = true;
      if (executing.peek() && operationId !== null) {
        void cancelSqlDesignAction(ctx.deps, operationId);
      }
    },
    async openDraft() {
      attempted.set(true);
      if (!result.peek().ok) return false;
      return (await openSqlDesignDraft(ctx.deps, connectionId, design.peek())) !== null;
    },
    copy() {
      if (!result.peek().ok) return;
      void ctx.deps.clipboard
        .writeText(preview.peek())
        .then(() => ctx.deps.toast.success('Copied to clipboard'))
        .catch(() => ctx.deps.toast.error('Failed to copy to clipboard'));
    },
    clearNote: () => note.set(null)
  };
}
