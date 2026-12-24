/**
 * The edit of one node of a `json` or `jsonb` cell: a key's value in the expanded JSON tree, in the
 * anchored editor's layer over the node's row, as a cell edit is over its cell.
 *
 * - **Start.** A double-click on a leaf, or Edit Value on a node's menu. It takes the cell's own
 *   checks (`cellEdit`: an editable current result, an editable column, a row not deleted, a value
 *   not cut), then the JSON ones: the cell holds JSON text and the node is in it. The edit starts
 *   from the node's text, so a number keeps its digits and an object opens as JSON.
 * - **The value.** String, Number, Boolean, Null (JSON's null, not SQL NULL) and JSON. A bad input
 *   keeps the edit open with the reason (`valueTextOf`).
 * - **Save.** It reads the cell's text at that moment (the staged text, else the read's), changes
 *   the node in it by position (`setNode`), and stages the whole new text as a cell edit would.
 *   So a change that came meanwhile (a Revert, a Discard, another node edit) is kept, and two node
 *   edits of one cell are one change of the cell. A refusal of the draft keeps the edit open.
 * - **Unset Field** removes an object member the same way (`removeMember`).
 * One edit is open at a time: a node edit closes the cell edit, and the cell edit closes it.
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import type { PgEditValue } from '@shared/providers/postgresql/postgresqlEdit';
import { type SqlResult, tabularOf } from '@shared/providers/sql/sqlResult';
import { BUSY_DRAFT_TEXT, type ProviderMutation } from '../edit/providerQuery.mutation';
import {
  inputOf,
  type JsonEditResult,
  type JsonInputKind,
  type JsonSegment,
  NODE_GONE_TEXT,
  nodeText,
  removeMember,
  setNode,
  valueTextOf
} from './providerJsonEdit';

/** The part of a cell edit (`providerQuery.edit.ts` `CellEdit`) a node edit reads. */
export interface NodeCell {
  rowToken: string;
  columnId: string;
  /** The column's name and type. */
  label: string;
  /** The column's `format_type`. */
  type: string;
  kind: string;
  text: string;
}

/** One open node edit. */
export interface NodeEdit {
  rowIndex: number;
  rowToken: string;
  columnId: string;
  segments: readonly JsonSegment[];
  /** The tree's dotted path of the node: its label, and its row (`data-node-path`). */
  path: string;
  /** The column's name and type, and the node's path: the field's name for a screen reader. */
  label: string;
  /** A `jsonb` column: its strings cannot hold U+0000. */
  jsonb: boolean;
  kind: JsonInputKind;
  text: string;
  error?: string;
}

export const NOT_JSON_TEXT = 'This cell is not JSON.';
export const STAGED_KEYWORD_TEXT = (keyword: string) =>
  `The cell is set to ${keyword}. Revert the cell change first.`;
export const STAGED_NOT_JSON_TEXT = 'The staged text is not JSON, so it does not expand.';

export interface NodeEditInputs {
  mutation: ProviderMutation;
  result: ReadSignal<SqlResult | null>;
  /** The edit a cell would open, or why it cannot (`createProviderEdit`'s check). */
  cellEdit(rowIndex: number, columnId: string): NodeCell | string;
  /** The staged value of a cell, an untracked read. */
  stagedOf(rowIndex: number, columnId: string): PgEditValue | undefined;
  /** Closes the cell edit: one edit is open at a time. */
  closeCellEdit(): void;
  /**
   * Stages a cell's new text, and writes it at once with Stage edits off
   * (`providerQuery.direct.ts`); the draft's own `setCell` when absent.
   */
  setCell?(rowToken: string, columnId: string, value: PgEditValue): string | null;
  /** The word of a change that did not go in: `staged`, or `saved` with Stage edits off. */
  verb?(): 'staged' | 'saved';
}

export function createNodeEdit(ctx: Ctx, inputs: NodeEditInputs) {
  const { mutation } = inputs;
  const editing = signal<NodeEdit | null>(null);

  // A new result closes an open edit: its row token belongs to the result before it.
  ctx.effect(() => {
    void inputs.result.value;
    editing.set(null);
  });

  const isJsonColumn = (columnId: string) =>
    tabularOf(inputs.result.peek())?.columns.find((c) => c.id === columnId)?.category === 'json';

  /**
   * The cell's JSON text now, with its cell edit, or why a node of it cannot change. The staged
   * text wins over the read's; a staged NULL or DEFAULT has no JSON.
   */
  function cellText(
    rowIndex: number,
    columnId: string
  ): { cell: NodeCell; text: string } | { reason: string } {
    const cell = inputs.cellEdit(rowIndex, columnId);
    if (typeof cell === 'string') return { reason: cell };
    // A review or an apply holds the draft: the rows say so before the edit opens.
    if (mutation.busy.peek()) return { reason: BUSY_DRAFT_TEXT };
    if (!isJsonColumn(columnId)) return { reason: NOT_JSON_TEXT };
    const staged = inputs.stagedOf(rowIndex, columnId);
    if (staged && staged.kind !== 'value') {
      return { reason: STAGED_KEYWORD_TEXT(staged.kind === 'null' ? 'NULL' : 'DEFAULT') };
    }
    if (cell.kind === 'null' || cell.kind === 'default') return { reason: NOT_JSON_TEXT };
    return { cell, text: cell.text };
  }

  /** Stages the new text of a cell; answers why the draft refused it, or null. */
  function stage(cell: NodeCell, next: JsonEditResult): string | null {
    if (!next.ok) return next.error;
    const value: PgEditValue = { kind: 'value', text: next.text };
    return inputs.setCell
      ? inputs.setCell(cell.rowToken, cell.columnId, value)
      : mutation.setCell(cell.rowToken, cell.columnId, value);
  }

  return {
    editing: computed(() => editing.value),
    /** Opens the edit on a node; answers why it did not, or null. */
    start(
      rowIndex: number,
      columnId: string,
      segments: readonly JsonSegment[],
      path: string
    ): string | null {
      const now = cellText(rowIndex, columnId);
      if ('reason' in now) return now.reason;
      const input = inputOf(now.text, segments);
      if (!input) return NODE_GONE_TEXT;
      inputs.closeCellEdit();
      editing.set({
        rowIndex,
        rowToken: now.cell.rowToken,
        columnId,
        segments,
        path,
        label: `${now.cell.label} · ${path}`,
        jsonb: now.cell.type === 'jsonb',
        kind: input.kind,
        text: input.input
      });
      return null;
    },
    setKind(kind: JsonInputKind): void {
      const open = editing.peek();
      if (!open) return;
      // A boolean shows `false` for any other text: it stages what it shows.
      const text = kind === 'boolean' && open.text !== 'true' ? 'false' : open.text;
      const { error: _error, ...rest } = open;
      editing.set({ ...rest, kind, text });
    },
    setText(text: string): void {
      const open = editing.peek();
      if (!open) return;
      const { error: _error, ...rest } = open;
      editing.set({ ...rest, text });
    },
    /** Stages the open edit into the cell's text as it is now; answers whether the draft took it. */
    save(): boolean {
      const open = editing.peek();
      if (!open) return false;
      const now = cellText(open.rowIndex, open.columnId);
      const value = valueTextOf(open.kind, open.text, open.jsonb);
      const reason =
        'reason' in now
          ? now.reason
          : !value.ok
            ? value.error
            : stage(now.cell, setNode(now.text, open.segments, value.text));
      if (reason !== null) {
        editing.set({ ...open, error: reason });
        return false;
      }
      editing.set(null);
      return true;
    },
    cancel(): void {
      editing.set(null);
    },
    /** Why a node of a cell cannot be edited, or null: the menu's reason. */
    refusal(rowIndex: number, columnId: string, segments: readonly JsonSegment[]): string | null {
      const now = cellText(rowIndex, columnId);
      if ('reason' in now) return now.reason;
      return inputOf(now.text, segments) ? null : NODE_GONE_TEXT;
    },
    /** Unset Field: removes the object member and stages the cell; a refusal shows as a toast. */
    unset(rowIndex: number, columnId: string, segments: readonly JsonSegment[]): boolean {
      const now = cellText(rowIndex, columnId);
      const verb = inputs.verb?.() ?? 'staged';
      const reason =
        'reason' in now ? now.reason : stage(now.cell, removeMember(now.text, segments));
      if (reason !== null) ctx.deps.toast.error(`The change was not ${verb}`, { detail: reason });
      return reason === null;
    },
    /**
     * The node's exact source text in the cell now (the staged text, else the read's), for Copy
     * Value: a number keeps its digits, a string its quotes. It works on a read-only result too.
     */
    textOf(rowIndex: number, columnId: string, segments: readonly JsonSegment[]): string | null {
      const staged = inputs.stagedOf(rowIndex, columnId);
      if (staged) return staged.kind === 'value' ? nodeText(staged.text, segments) : null;
      const table = tabularOf(inputs.result.peek());
      const index = table?.columns.findIndex((c) => c.id === columnId) ?? -1;
      const cell = index < 0 ? undefined : table?.rows[rowIndex]?.[index];
      return typeof cell === 'string' ? nodeText(cell, segments) : null;
    }
  };
}

export type ProviderNodeEdit = ReturnType<typeof createNodeEdit>;
