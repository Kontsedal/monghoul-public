/**
 * What the result grid reads and calls of an edit: the SQL draft's (`createProviderEdit`) or an
 * engine's adapter over its own draft (`createRedisCellEdit`). The grid, rows, keys and the
 * anchored editor's cell layer know only this, so every engine draws one layer. `start` opens an
 * edit or says why not, `editing` holds it, and the layer calls `setText`, `expand`, `setKind`,
 * `save`, `cancel` and the Tab steps. `markOf` says what a cell draws, and the four triggers move
 * with what it reads. A JSON node edit (`node`) is the SQL draft's only.
 */
import type { ReadSignal } from '@kontsedal/olas-core';
import type { ProviderNodeEdit } from '../json/providerQuery.nodeEdit';
import type {
  ActiveCell,
  CellEdit,
  CellMark,
  EditOpening,
  SqlEditKind
} from './providerQuery.edit';

export interface GridEdit {
  /** The triggers of the marks: each changes when what `markOf` reads changes. */
  readonly draft: ReadSignal<unknown>;
  readonly facts: ReadSignal<unknown>;
  readonly held: ReadSignal<unknown>;
  readonly conflictToken: ReadSignal<unknown>;
  /** Whether Delete selected stages the selected rows' deletion. */
  readonly canDelete: ReadSignal<boolean>;
  /** Marks the rows for deletion, all or none; answers whether they staged. */
  deleteRows(rowIndexes: readonly number[]): boolean;
  /** The cell under an edit: its outline and its scroll. It keeps its identity while it is open. */
  readonly active: ReadSignal<ActiveCell | null>;
  /** The open cell edit, which the layer draws. */
  readonly editing: ReadSignal<CellEdit | null>;
  /** The edit of a JSON node; none on a grid with no JSON edit. */
  readonly node?: ProviderNodeEdit;
  /** Opens the editor on a cell; answers why it did not, or null. */
  start(rowIndex: number, columnId: string, opening?: EditOpening): string | null;
  /** Whether a column's cells open the editor: a typed character opens it on them only. */
  canEdit(columnId: string): boolean;
  /** What the grid draws on a cell of the row at `rowIndex`. */
  markOf(rowIndex: number, columnId: string): CellMark;
  setKind(kind: SqlEditKind): void;
  setText(text: string, caret?: number): void;
  /** Alt+Enter, or a paste of several lines: one line grows into the text box. */
  expand(caret?: number): void;
  /** Stages the open edit; answers whether it closed. A refusal keeps it open with the reason. */
  save(): boolean;
  /**
   * The commit word of the editor: `Save` when an edit is written at once (Stage edits off), else
   * `Stage`; `Stage` when absent.
   */
  readonly commit?: ReadSignal<'Stage' | 'Save'>;
  /** Tab: stage, then open the next editable cell. */
  saveAndNext(): void;
  /** Shift+Tab: stage, then open the editable cell before. */
  saveAndPrevious(): void;
  cancel(): void;
}
