/**
 * The SQL grid draft: staged cells, deletes and new rows in memory, against the shown read's edit
 * facts. A draft turns stale, keeping its changes, when the result, facts, revision or table data
 * change. Reload rows rebases it by key. ClickHouse caps changes at 50 and refuses DEFAULT.
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import { providerEditStateQuery } from '@renderer/data/queries/providerMutations';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { sqlGridEditsOf } from '@renderer/workspace/providers/sql/sqlClientAdapters';
import {
  type PgEditValue,
  type PgResultEdit,
  type PgRowChange,
  RESULT_EDIT_REFUSAL_TEXT
} from '@shared/providers/postgresql/postgresqlEdit';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { createEditFacts } from './draft/providerQuery.editFacts';
import { newRowLines } from './draft/providerQuery.newRowLines';
import { reportPendingEdits } from './draft/providerQuery.pendingReport';
import { type DraftBase, rebaseDraft } from './draft/providerQuery.rebase';
import { createShownRows } from './draft/providerQuery.shownRows';
import {
  addRow,
  changeLimitText,
  changesOf,
  deleteRows,
  draftText,
  type EditableResult,
  EMPTY_DRAFT,
  type GridDraft,
  pendingCount,
  removeNewRow,
  revertCell,
  type Staged,
  setCell,
  setNewValue,
  undoDelete
} from './providerMutationDraft';

/**
 * `idle` and `editing` while staging, `stale` when it cannot apply, plus review and apply states.
 */
export type MutationState =
  | 'idle'
  | 'editing'
  | 'preparing'
  | 'reviewing'
  | 'applying'
  | 'committing'
  | 'conflict'
  | 'unknown'
  | 'stale';

export const PREVIOUS_RESULT_TEXT =
  'The SQL changed since this result ran. Run the query again to edit, or review the changes you have.';

export const BUSY_DRAFT_TEXT = 'The changes are in review or being applied. Wait until it ends.';

export const STALE_DRAFT_TEXT =
  'The result changed since these edits. Reload rows to keep them, or copy or discard the draft.';

export interface MutationInputs {
  tabId: string;
  connectionId: ReadSignal<string | undefined>;
  /** The database of the draft's request. */
  database: ReadSignal<string | undefined>;
  /** The profile's configuration revision now. */
  revision: ReadSignal<number | undefined>;
  /** The result the grid shows: a successful read, or null. */
  result: ReadSignal<SqlResult | null>;
  /** A previous result cannot supply edit tokens, so nothing new stages. */
  previous?: ReadSignal<boolean>;
}

export const RELOAD_NOTHING_TEXT = 'There are no changes to keep. Run the query again.';

export const RELOAD_UNKNOWN_TEXT =
  'The last apply may have committed. Check the database, then copy or discard the draft.';

/** DEFAULT in an update of an engine that takes it only in a new row (ClickHouse). */
export const UPDATE_DEFAULT_TEXT = 'DEFAULT works only in a new row. Set a value or NULL.';

/** A staging intent's answer: null when it staged, else why it did not. */
export type StageAnswer = string | null;

export function createProviderMutation(ctx: Ctx, inputs: MutationInputs) {
  const { tabId } = inputs;

  /** How the shown result's engine applies a batch. */
  const gridEdits = computed(() => sqlGridEditsOf(inputs.result.value?.providerId));
  const { readOperation, facts } = createEditFacts(ctx, inputs);
  const rows = createShownRows(inputs.result, facts);
  const { readCell, keyOf, keyCellsOf } = rows;

  const draft = signal<GridDraft>(EMPTY_DRAFT);
  const base = signal<DraftBase | null>(null);
  const stale = signal(false);
  /** A review or an apply of the draft runs: it stages nothing meanwhile. */
  const busy = signal(false);
  /** Reload rows asked for a new read: the draft moves to it when its facts arrive. */
  const reloading = signal<{ fromOperation: string } | null>(null);
  /** The row of the last apply's conflict, which the grid marks. */
  const conflictToken = signal<string | null>(null);
  /** The last apply's outcome is unknown: its inserts may be in, so Reload rows is off. */
  const unknownApply = signal(false);
  /** A committed draft, drawn until the read after the commit lands. */
  const held = signal<{ draft: GridDraft; operationId: string | null } | null>(null);
  /** The read an apply committed on; the expired strip waits for the new read. */
  const awaitingRead = signal<string | null>(null);
  ctx.effect(() => {
    const operationId = readOperation.value;
    const kept = held.peek();
    if (kept && kept.operationId !== operationId) held.set(null);
    if (awaitingRead.peek() !== operationId) awaitingRead.set(null);
  });
  const count = computed(() => pendingCount(draft.value));
  const dirty = () => pendingCount(draft.peek()) > 0;

  const state = computed<MutationState>(() => {
    if (stale.value) return 'stale';
    return count.value > 0 ? 'editing' : 'idle';
  });

  /** Marks a draft with changes stale; an empty draft only forgets its base. */
  function clear(): void {
    draft.set(EMPTY_DRAFT);
    base.set(null);
    stale.set(false);
    reloading.set(null);
    conflictToken.set(null);
    unknownApply.set(false);
  }

  function outdate(): void {
    if (dirty()) stale.set(true);
    else base.set(null);
  }

  // A rerun, an expired snapshot or a new profile revision under the draft's base.
  ctx.effect(() => {
    const now = facts.value;
    const operationId = readOperation.value;
    const revision = inputs.revision.value;
    const staged = base.peek();
    if (!staged) return;
    if (operationId !== staged.operationId && reloading.peek()) {
      // Reload rows: wait for the new read and its own facts, then move the draft to it. A result
      // that is no read (an error, a write) ends the reload: the draft turns stale.
      if (operationId === null && inputs.result.value !== null) {
        reloading.set(null);
        outdate();
        return;
      }
      if (operationId === null || now === null) return;
      if (now.editable && now.snapshotId === staged.edit.snapshotId) return;
      reloading.set(null);
      return rebase(staged, now, operationId);
    }
    // The facts of a new read are loading: the staged tokens belong to the old one.
    if (operationId !== staged.operationId) return outdate();
    if (now === null) return;
    if (!now.editable || now.snapshotId !== staged.edit.snapshotId) return outdate();
    if (revision !== staged.revision) outdate();
  });

  // A write in the draft's database ended the server's snapshots there. A ClickHouse write names
  // no database: it can reach any database of the connection.
  ctx.on(ctx.deps.events.providerDataChanged, (change) => {
    if (change.connectionId !== inputs.connectionId.peek()) return;
    const database = base.peek()?.database ?? inputs.database.peek();
    if (change.database !== undefined && change.database !== database) return;
    const operationId = readOperation.peek();
    if (operationId !== null) {
      bindFor(ctx.deps.trpc, providerEditStateQuery).invalidate(
        tabId,
        operationId,
        inputs.revision.peek() ?? 0
      );
    }
    outdate();
  });

  // A batch of this tab committed, or may have, in any window. A rolled-back or unsent one
  // changed no row: the draft stays for a new review.
  ctx.on(ctx.deps.events.providerMutationComplete, (complete) => {
    if (complete.tabId !== tabId) return;
    if (complete.outcome !== 'committed' && complete.outcome !== 'unknown') return;
    outdate();
  });

  /** The facts a staging intent may use, or why it may not stage. */
  function editable(): { ok: true; edit: EditableResult } | { ok: false; reason: string } {
    if (stale.peek()) return { ok: false, reason: STALE_DRAFT_TEXT };
    if (busy.peek()) return { ok: false, reason: BUSY_DRAFT_TEXT };
    if (inputs.previous?.peek()) return { ok: false, reason: PREVIOUS_RESULT_TEXT };
    const now = facts.peek();
    if (now === null) return { ok: false, reason: 'The result is still loading its edit facts.' };
    if (!now.editable) return { ok: false, reason: RESULT_EDIT_REFUSAL_TEXT[now.refusal] };
    return { ok: true, edit: now };
  }

  /** Runs a staging intent against the current facts; the first change sets the draft's base. */
  function stage(intent: (edit: EditableResult) => Staged): StageAnswer {
    const allowed = editable();
    if (!allowed.ok) return allowed.reason;
    const staged = intent(allowed.edit);
    if (!staged.ok) return staged.reason;
    // The engine's count: a change that adds to a draft over it stages nothing.
    const limit = gridEdits.peek().changes;
    const next = pendingCount(staged.draft);
    if (next > limit && next > pendingCount(draft.peek())) return changeLimitText(limit);
    const before = base.peek();
    const keys = new Map(before?.keys);
    const keyCells = new Map(before?.keyCells);
    for (const token of [...staged.draft.updates.keys(), ...staged.draft.deletes]) {
      if (!keys.has(token)) keys.set(token, keyOf(allowed.edit, token));
      if (!keyCells.has(token)) keyCells.set(token, keyCellsOf(allowed.edit, token));
    }
    base.set({
      operationId: before?.operationId ?? (readOperation.peek() as string),
      edit: before?.edit ?? allowed.edit,
      revision: before ? before.revision : inputs.revision.peek(),
      database: before ? before.database : inputs.database.peek(),
      connectionId: before ? before.connectionId : inputs.connectionId.peek(),
      keys,
      keyCells,
      providerId: before ? before.providerId : inputs.result.peek()?.providerId
    });
    draft.set(staged.draft);
    if (pendingCount(staged.draft) === 0) base.set(null);
    return null;
  }

  /** Moves the draft to a new read, or outdates it when that read is of something else. */
  function rebase(staged: DraftBase, now: PgResultEdit, operationId: string): void {
    const moved = rebaseDraft(
      draft.peek(),
      staged,
      now,
      { connectionId: inputs.connectionId.peek(), database: inputs.database.peek() },
      rows
    );
    if (moved === null) {
      outdate();
      return;
    }
    const { draft: next, keys, keyCells, dropped } = moved;
    draft.set(next);
    stale.set(false);
    conflictToken.set(null);
    base.set(
      pendingCount(next) === 0
        ? null
        : {
            operationId,
            edit: moved.edit,
            revision: inputs.revision.peek(),
            database: inputs.database.peek(),
            connectionId: inputs.connectionId.peek(),
            keys,
            keyCells,
            providerId: inputs.result.peek()?.providerId
          }
    );
    if (dropped.length > 0) {
      ctx.deps.toast.info(
        `${dropped.length} ${dropped.length === 1 ? 'change' : 'changes'} dropped`,
        { detail: `The new read cannot take ${dropped.join(', ')}.` }
      );
    }
  }

  let draftIds = 0;

  reportPendingEdits(ctx, {
    tabId,
    count,
    pendingNow: () => pendingCount(draft.peek()),
    busy,
    discard: clear
  });

  return {
    /** The edit facts of the shown read, or null. */
    facts,
    gridEdits,
    draft: computed(() => draft.value),
    /** The committed draft, until the read after the commit lands. */
    held: computed(() => held.value?.draft ?? null),
    count,
    state,
    stale: computed(() => stale.value),

    setCell: (rowToken: string, columnId: string, value: PgEditValue): StageAnswer =>
      value.kind === 'default' && !gridEdits.peek().updateDefault
        ? UPDATE_DEFAULT_TEXT
        : stage((edit) =>
            setCell(
              draft.peek(),
              edit,
              { rowToken, columnId, read: readCell(edit, rowToken, columnId) },
              value
            )
          ),
    /** Each change below answers why it did not run, or null: a held draft changes nothing. */
    revertCell(rowToken: string, columnId: string): StageAnswer {
      if (busy.peek()) return BUSY_DRAFT_TEXT;
      draft.set(revertCell(draft.peek(), rowToken, columnId));
      if (!dirty()) base.set(null);
      return null;
    },
    deleteRows: (rowTokens: string[]): StageAnswer =>
      stage((edit) => deleteRows(draft.peek(), edit, rowTokens)),
    undoDelete(rowToken: string): StageAnswer {
      if (busy.peek()) return BUSY_DRAFT_TEXT;
      draft.set(undoDelete(draft.peek(), rowToken));
      if (!dirty()) base.set(null);
      return null;
    },
    /** Adds a new row; answers its draft ID, or why none was added. */
    addRow(): { draftId: string } | { reason: string } {
      const draftId = `new-${++draftIds}`;
      const reason = stage((edit) => addRow(draft.peek(), edit, draftId));
      return reason === null ? { draftId } : { reason };
    },
    setNewValue: (draftId: string, fieldId: string, value: PgEditValue | undefined): StageAnswer =>
      stage((edit) => setNewValue(draft.peek(), edit, { draftId, fieldId }, value)),
    removeNewRow(draftId: string): StageAnswer {
      if (busy.peek()) return BUSY_DRAFT_TEXT;
      draft.set(removeNewRow(draft.peek(), draftId));
      if (!dirty()) base.set(null);
      return null;
    },
    /** The new rows as the strip lists them: each draft ID and its values as text. */
    newRows: computed(() => newRowLines(draft.value, base.value)),
    busy: computed(() => busy.value),
    /** The review holds the draft while it prepares and applies. */
    setBusy(value: boolean): void {
      busy.set(value);
    },
    /** The server ended the draft's snapshot or changed its table: the draft turns stale. */
    markStale(): void {
      outdate();
    },
    /** Unknown outcome: stale, and Reload rows off, since new rows might insert twice. */
    markUnknown(): void {
      unknownApply.set(true);
      outdate();
    },
    /** Reload rows can keep this draft: it is stale, and no apply of it may have committed. */
    reloadable: computed(() => stale.value && !unknownApply.value),
    /** The edit snapshot ended; the grid offers Run again. */
    expired: computed(() => {
      const now = facts.value;
      // The apply ended the snapshot, and the read after it comes: no strip for the moment.
      if (awaitingRead.value !== null && awaitingRead.value === readOperation.value) return false;
      return now !== null && !now.editable && now.refusal === 'expired';
    }),
    /** The row the last apply's conflict named, which the grid marks; null when none. */
    conflictToken: computed(() => conflictToken.value),
    markConflict(rowToken: string | null): void {
      conflictToken.set(rowToken);
    },
    /** Why Reload rows cannot take the draft along, or null. */
    prepareReload(): StageAnswer {
      if (busy.peek()) return BUSY_DRAFT_TEXT;
      if (unknownApply.peek()) return RELOAD_UNKNOWN_TEXT;
      const staged = base.peek();
      if (staged === null || !dirty()) return RELOAD_NOTHING_TEXT;
      reloading.set({ fromOperation: staged.operationId });
      return null;
    },
    /** The read did not start: the draft stays where it was. */
    cancelReload(): void {
      reloading.set(null);
    },
    /** An apply committed, and the read after the commit has not landed (a direct write waits). */
    afterCommit: computed(() => awaitingRead.value !== null),
    ...rows.lookups,
    /** The read the draft was staged on, or null with no draft. */
    stagedOperationId(): string | null {
      return base.peek()?.operationId ?? null;
    },
    /** A staged row's key text, as the read showed it: the review names rows by it. */
    keyTextOf(rowToken: string): string {
      return base.peek()?.keys.get(rowToken) ?? 'a loaded row';
    },
    /** Drops every change, also of a stale draft; a held draft refuses. */
    discard(): StageAnswer {
      if (busy.peek()) return BUSY_DRAFT_TEXT;
      clear();
      return null;
    },
    /** The apply committed the draft: it is done, though the review still holds it. */
    committed(): void {
      held.set({ draft: draft.peek(), operationId: readOperation.peek() });
      awaitingRead.set(readOperation.peek());
      clear();
    },
    /** The read after the commit does not run: a read that is still expired says so again. */
    readSettled(): void {
      awaitingRead.set(null);
    },
    /** Copies the draft as text with no token; false when there is nothing to copy. */
    async copyDraft(): Promise<boolean> {
      const staged = base.peek();
      if (staged === null || !dirty()) return false;
      await ctx.deps.clipboard.writeText(
        draftText(
          draft.peek(),
          staged.edit,
          (token) => staged.keys.get(token) ?? 'a loaded row',
          staged.providerId
        )
      );
      return true;
    },
    /** The changes for review, against their own read; null when stale or empty. */
    changes(): { operationId: string; snapshotId: string; changes: PgRowChange[] } | null {
      const staged = base.peek();
      if (stale.peek() || staged === null || !dirty()) return null;
      return {
        operationId: staged.operationId,
        snapshotId: staged.edit.snapshotId,
        changes: changesOf(draft.peek())
      };
    }
  };
}

export type ProviderMutation = ReturnType<typeof createProviderMutation>;
