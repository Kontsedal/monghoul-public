/**
 * The SQL grid's cell editor and Add row form. Staging goes into the grid draft
 * (`providerQuery.mutation.ts`) and writes nothing; with Stage edits off each intent writes at once
 * (`providerQuery.direct.ts`). `editorFor` picks the editor and `markOf` what each cell draws.
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import type { PgEditValue } from '@shared/providers/postgresql/postgresqlEdit';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { createNodeEdit } from '../json/providerQuery.nodeEdit';
import type { CellEdit } from './cell/providerQuery.cellEdit';
import { createCellMarks } from './cell/providerQuery.cellMarks';
import { createCellOpening } from './cell/providerQuery.cellOpening';
import { createAddRow } from './providerQuery.addRow';
import type { ProviderDirect } from './providerQuery.direct';
import { editorFor, needsArea, stepCell } from './providerQuery.editOrder';
import { editValueOf, type SqlEditKind } from './providerQuery.editValue';
import type { ProviderMutation } from './providerQuery.mutation';

export type { CellEdit, CellMark, EditCaret } from './cell/providerQuery.cellEdit';
export type { AddRowField, AddRowForm } from './providerQuery.addRow';
export type { SqlEditKind } from './providerQuery.editValue';

/** A lone carriage return: a text field would turn it into a line feed, changing untouched text. */
export const CARRIAGE_RETURN_TEXT =
  'The value has carriage returns that an edit would change into line breaks. Change it with SQL.';

/** A refused staging of the open edit, when its reason is gone; `saved` with Stage edits off. */
const openEditKeptText = (verb: string) =>
  `The open edit was not ${verb}. ${verb === 'saved' ? 'Save' : 'Stage'} or cancel it first.`;

/** The toasts of an open edit whose row left the page. */
const OFF_PAGE_DETAIL_TEXT = 'Its row is not on the page any more.';

/** A direct delete whose confirm outlived its read (Stage edits off). */
const RESULT_CHANGED_TEXT = 'The result changed while the question was open. Nothing was deleted.';

/** With Stage edits off, a write waits while the Add row form is open: its read would close it. */
export const ADD_ROW_OPEN_TEXT = 'Insert or cancel the new row first.';

export interface EditOpening {
  /** A typed character: it replaces the text, and the kind becomes a value (type-over). */
  seed?: string;
  /** Where the caret goes; `select` when absent, `end` with a seed. */
  caret?: 'select' | 'end';
}

/** The edited cell, or a node of its JSON tree in the open panel. */
export interface ActiveCell {
  rowIndex: number;
  columnId: string;
  target: 'cell' | 'node';
}

export interface EditInputs {
  mutation: ProviderMutation;
  result: ReadSignal<SqlResult | null>;
  /** The result's columns in the order the grid shows them. */
  displayColumns: ReadSignal<readonly { id: string }[]>;
  /** The rows of the shown page, by their index in the result, in the shown order. */
  pageIndexes: ReadSignal<readonly number[]>;
  /** Writes an edit at once with Stage edits off; absent, every edit stages. */
  direct?: ProviderDirect;
}

/** An edit with no reason: a new choice or a new text clears the last refusal. */
function withoutError(open: CellEdit): CellEdit {
  const { error: _error, ...rest } = open;
  return rest;
}

export function createProviderEdit(ctx: Ctx, inputs: EditInputs) {
  const { mutation, direct } = inputs;
  const editing = signal<CellEdit | null>(null);
  const { editableFacts, editOf } = createCellOpening(inputs);
  // The Add row form (`providerQuery.addRow.ts`); `editableFacts` is below.
  const addRow = createAddRow({ mutation, ...(direct ? { direct } : {}), editableFacts });
  const addRowForm = addRow.form;
  /** The word of a change that went in, or did not: `saved` with Stage edits off. */
  const verb = (): 'staged' | 'saved' => (direct?.saves.peek() ? 'saved' : 'staged');

  /** Stage, or with Stage edits off write at once. A write waits while Add row is open. */
  function apply(
    intent: () => string | null,
    cell?: { rowToken: string; columnId: string }
  ): string | null {
    if (!direct) return intent();
    if (direct.saves.peek() && addRowForm.peek() !== null) return ADD_ROW_OPEN_TEXT;
    return direct.run(intent, cell);
  }

  /** The cell Tab moves to during a direct write; it opens when the new rows land. */
  const nextCell = signal<{ key: readonly unknown[]; column: string } | null>(null);
  ctx.effect(() => {
    const next = nextCell.value;
    if (next === null || direct?.blocked.value) return;
    const facts = mutation.facts.value;
    if (facts === null) return;
    nextCell.set(null);
    if (editing.peek() !== null || addRowForm.peek() !== null) return;
    const token = mutation.tokenOfKey(next.key as never);
    const columnId = mutation.columnIdOf(next.column);
    const rowIndex = token === null || !facts.editable ? -1 : facts.rowTokens.indexOf(token);
    if (columnId === null || rowIndex < 0 || !inputs.pageIndexes.peek().includes(rowIndex)) return;
    start(rowIndex, columnId);
  });

  // A new result closes an open edit: its row token belongs to the result before it.
  ctx.effect(() => {
    void inputs.result.value;
    editing.set(null);
    addRowForm.set(null);
  });

  /** The staged value of a cell, an untracked read; undefined for none. */
  function stagedPeek(rowIndex: number, columnId: string): PgEditValue | undefined {
    const facts = mutation.facts.peek();
    if (facts === null || !facts.editable) return undefined;
    const token = facts.rowTokens[rowIndex];
    return token === undefined
      ? undefined
      : mutation.draft.peek().updates.get(token)?.get(columnId);
  }

  /** The edit of a node of a JSON cell's tree: one edit is open at a time. */
  const node = createNodeEdit(ctx, {
    mutation,
    result: inputs.result,
    cellEdit: (rowIndex, columnId) => editOf(rowIndex, columnId),
    stagedOf: stagedPeek,
    closeCellEdit: () => editing.set(null),
    setCell: (rowToken, columnId, value) =>
      apply(() => mutation.setCell(rowToken, columnId, value), { rowToken, columnId }),
    verb
  });

  /**
   * A page change can take the open edit's row off the page: it stages as a click elsewhere does,
   * with a toast. A refused edit closes, saying why.
   */
  let pageResult = inputs.result.peek();
  ctx.effect(() => {
    const rows = inputs.pageIndexes.value;
    const shown = inputs.result.value;
    if (shown !== pageResult) {
      pageResult = shown;
      return;
    }
    const cellOpen = editing.peek();
    const at = cellOpen ?? node.editing.peek();
    if (!at || rows.includes(at.rowIndex)) return;
    const word = verb();
    const staged = cellOpen ? save() : node.save();
    if (staged) {
      ctx.deps.toast.info(`The open edit was ${word}`, { detail: OFF_PAGE_DETAIL_TEXT });
      return;
    }
    const reason = cellOpen ? editing.peek()?.error : node.editing.peek()?.error;
    editing.set(null);
    node.cancel();
    ctx.deps.toast.error(`The open edit was closed and not ${word}`, {
      detail: reason ?? openEditKeptText(word)
    });
  });

  /**
   * Open the right editor on a cell, or answer why not. A seed makes the kind a value, booleans
   * aside.
   */
  function start(rowIndex: number, columnId: string, opening: EditOpening = {}): string | null {
    const open = editOf(rowIndex, columnId);
    if (typeof open === 'string') return open;
    const { seed } = opening;
    // A seed replaces the whole text, so no carriage return can change.
    if (seed === undefined && /\r/.test(open.text) && !open.crlf) return CARRIAGE_RETURN_TEXT;
    // One edit at a time: an edit open on another row or column stages first, and a refusal keeps
    // it open, with its reason, and opens nothing.
    const before = editing.peek();
    if (
      before !== null &&
      (before.rowIndex !== rowIndex || before.columnId !== columnId) &&
      !save()
    ) {
      return editing.peek()?.error ?? openEditKeptText(verb());
    }
    const typed: CellEdit = seed === undefined || open.isBoolean ? open : seeded(open, seed);
    node.cancel();
    editing.set({ ...typed, caret: seed === undefined ? (opening.caret ?? 'select') : 'end' });
    return null;
  }

  /** A typed text over the cell's value: a value now, with no CRLF of the old text. */
  function seeded(open: CellEdit, seed: string): CellEdit {
    const { crlf: _crlf, ...rest } = open;
    return {
      ...rest,
      kind: 'value',
      text: seed,
      expanded: needsArea(seed),
      ...(open.kind === 'null' || open.kind === 'default' ? { fromKind: open.kind } : {})
    };
  }

  /** The row token at a result index of an editable result, or undefined. */
  function tokenAt(rowIndex: number): string | undefined {
    const facts = mutation.facts.peek();
    return facts?.editable ? facts.rowTokens[rowIndex] : undefined;
  }

  /** Stage the open edit; a refusal keeps it open with the reason. */
  function save(): boolean {
    const open = editing.peek();
    if (!open) return false;
    const reason = apply(
      () =>
        mutation.setCell(
          open.rowToken,
          open.columnId,
          editValueOf(open.kind, open.text, open.bits)
        ),
      open
    );
    if (reason !== null) {
      editing.set({ ...open, error: reason });
      return false;
    }
    editing.set(null);
    return true;
  }

  /** Tab and Shift+Tab: stage the open edit, then open the editable cell after or before it. */
  function saveAndStep(step: 1 | -1): void {
    const open = editing.peek();
    if (!open || !save()) return;
    const facts = mutation.facts.peek();
    if (facts === null || !facts.editable) return;
    const beside = stepCell(open, step, {
      facts,
      columnIds: inputs.displayColumns.peek().map((c) => c.id),
      rows: inputs.pageIndexes.peek(),
      deletes: mutation.draft.peek().deletes,
      result: inputs.result.peek()
    });
    if (!beside) return;
    // The save started a write: the next cell opens when the new rows land, found by its key.
    if (direct?.blocked.peek()) {
      const token = facts.rowTokens[beside.rowIndex];
      const key = token === undefined ? null : mutation.keyOfToken(token);
      const column = mutation.columnNameOf(beside.columnId);
      if (key !== null && column !== null) nextCell.set({ key, column });
      return;
    }
    start(beside.rowIndex, beside.columnId);
  }

  /** The cell under an edit and what is edited, an untracked read. */
  function activeCell(): ActiveCell | null {
    const open = editing.peek();
    if (open) return { rowIndex: open.rowIndex, columnId: open.columnId, target: 'cell' };
    const nodeOpen = node.editing.peek();
    return nodeOpen
      ? { rowIndex: nodeOpen.rowIndex, columnId: nodeOpen.columnId, target: 'node' }
      : null;
  }
  /** The key of `activeCell`: it changes with the cell and the target, not with the text. */
  const activeKey = computed(() => {
    const open = editing.value;
    const target = open ? 'cell' : 'node';
    const at = open ?? node.editing.value;
    if (!at) return null;
    return `${at.rowIndex}\u0000${at.columnId}\u0000${target}`;
  });

  return {
    /** The draft and the facts, for a view that draws the marks. */
    draft: mutation.draft,
    facts: mutation.facts,
    /** The draft an apply committed, drawn until the read after it lands. */
    held: mutation.held,
    /** The editor's word: Save while an edit writes at once (Stage edits off), else Stage. */
    commit: computed<'Stage' | 'Save'>(() => (direct?.saves.value ? 'Save' : 'Stage')),
    /** The row the last apply's conflict named. */
    conflictToken: mutation.conflictToken,
    /** Whether Delete selected can stage: an editable, current result whose login may delete. */
    canDelete: computed(() => {
      const facts = mutation.facts.value;
      return !mutation.stale.value && facts !== null && facts.editable && facts.canDelete;
    }),
    /**
     * Mark rows for deletion, all or none. With Stage edits off a confirm comes first, then the
     * delete.
     */
    deleteRows(rowIndexes: readonly number[]): boolean {
      const tokens = this.tokensOf(rowIndexes);
      const intent = () =>
        tokens.length === rowIndexes.length
          ? mutation.deleteRows(tokens)
          : 'A selected row cannot be deleted here. Run the query again to edit.';
      const said = (reason: string | null) => {
        if (reason !== null) {
          const title = direct?.saves.peek()
            ? 'Nothing was deleted'
            : 'Nothing was marked for deletion';
          ctx.deps.toast.error(title, { detail: reason });
        }
        return reason === null;
      };
      if (!direct?.saves.peek()) return said(apply(intent));
      const snapshotOf = () => {
        const facts = mutation.facts.peek();
        return facts?.editable ? facts.snapshotId : null;
      };
      const snapshot = snapshotOf();
      void direct.confirmDelete(rowIndexes.length).then((ok) => {
        if (!ok) return;
        // The confirm awaited: a new read can have replaced the rows it named.
        said(snapshotOf() === snapshot ? apply(intent) : RESULT_CHANGED_TEXT);
      });
      return true;
    },
    editing: computed(() => editing.value),
    /** The node edit of a JSON cell. */
    node,
    /**
     * The edited cell or node; changes only with the target, so a keystroke does not redraw the
     * grid.
     */
    active: computed(() => (activeKey.value === null ? null : activeCell())),
    start,
    setKind(kind: SqlEditKind): void {
      const open = editing.peek();
      if (!open) return;
      // The boolean choice shows `false` for any other text: it stages what it shows.
      const text = kind === 'boolean' && open.text !== 'true' ? 'false' : open.text;
      editing.set({ ...withoutError(open), kind, text });
    },
    /**
     * Typing over NULL or DEFAULT makes a value; a line break or over 200 characters grows a text
     * box.
     */
    setText(text: string, caret?: number): void {
      const open = editing.peek();
      if (open) {
        const fromKind =
          open.kind === 'null' || open.kind === 'default' ? open.kind : open.fromKind;
        const kind =
          open.kind === 'null' || open.kind === 'default'
            ? text === ''
              ? open.kind
              : 'value'
            : text === '' && fromKind !== undefined
              ? fromKind
              : open.kind;
        const grows = !open.expanded && needsArea(text);
        editing.set({
          ...withoutError(open),
          kind,
          text: open.crlf ? text.replace(/\r?\n/g, '\r\n') : text,
          expanded: open.expanded || grows,
          ...(grows ? { caret: caret ?? 'end' } : {}),
          ...(fromKind !== undefined ? { fromKind } : {})
        });
      }
    },
    save,
    /** Tab: stage the open edit, then open the next editable cell. */
    saveAndNext(): void {
      saveAndStep(1);
    },
    /** Shift+Tab: stage the open edit, then open the editable cell before it. */
    saveAndPrevious(): void {
      saveAndStep(-1);
    },
    /**
     * Grow a one-line text into the text box; booleans, dates, enums and JSON keep their editors.
     */
    expand(caret?: number): void {
      const open = editing.peek();
      if (!open || open.expanded || editorFor(open) !== 'text') return;
      editing.set({ ...open, expanded: true, caret: caret ?? 'end' });
    },
    cancel(): void {
      editing.set(null);
    },

    ...createCellMarks({ mutation, ...(direct ? { direct } : {}) }),
    /** Why a cell cannot be edited, or null: the menus' reason. */
    cellRefusal(rowIndex: number, columnId: string): string | null {
      const open = editOf(rowIndex, columnId);
      return typeof open === 'string' ? open : null;
    },
    /** The panel was dragged to a sliver: the edit stages, with a toast; a refused one stays. */
    stageHidden(): void {
      const cellOpen = editing.peek() !== null;
      if (!cellOpen && node.editing.peek() === null) return;
      const word = verb();
      const staged = cellOpen ? save() : node.save();
      const reason = cellOpen ? editing.peek()?.error : node.editing.peek()?.error;
      if (staged) {
        ctx.deps.toast.info(`The open edit was ${word}`, {
          detail: 'The result panel is too small to show it.'
        });
      } else {
        ctx.deps.toast.error(`The open edit was not ${word}`, {
          detail: reason ?? openEditKeptText(word)
        });
      }
    },
    /** Stages NULL or DEFAULT in a cell from a menu; a refusal shows as a toast. */
    stageCell(rowIndex: number, columnId: string, value: PgEditValue): void {
      const open = editOf(rowIndex, columnId);
      const word = verb();
      const reason =
        typeof open === 'string'
          ? open
          : apply(() => mutation.setCell(open.rowToken, columnId, value), open);
      if (reason !== null) ctx.deps.toast.error(`The change was not ${word}`, { detail: reason });
    },
    revertCell(rowIndex: number, columnId: string): string | null {
      const token = tokenAt(rowIndex);
      return token === undefined ? null : mutation.revertCell(token, columnId);
    },
    undoDelete(rowIndex: number): string | null {
      const token = tokenAt(rowIndex);
      return token === undefined ? null : mutation.undoDelete(token);
    },
    // The Add row form (`providerQuery.addRow.ts`).
    ...addRow.api
  };
}

export type ProviderEdit = ReturnType<typeof createProviderEdit>;
