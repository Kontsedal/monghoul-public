/** The column editor's contract: what its owner passes, and what one row's parts read. */
import type {
  ColumnEditorEngine,
  ColumnRow
} from '@renderer/features/modals/sql/columnEditor/columnEditor';
import type {
  ColumnDesign,
  FieldProblem
} from '@shared/providers/sql/tableDesign/tableDesign.types';

export interface ColumnEditorViewProps {
  engine: ColumnEditorEngine;
  rows: ColumnRow[];
  focusRow: string | null;
  problems: FieldProblem[];
  /** The design path of the row at an index: `columns.3`, or `column` for Add Column. */
  pathOf: (index: number) => string;
  /** Add Column: one row, its well open, no key, no move, no remove, no Add. */
  single?: boolean;
  /** The table names a reference suggests. */
  referenceTables?: string[];
  disabled?: boolean;
  onAdd: () => void;
  onRemove: (id: string) => void;
  onMove: (id: string, delta: -1 | 1) => void;
  onUpdate: (id: string, patch: Partial<ColumnDesign>) => void;
  onSetOpen: (id: string, open: boolean) => void;
  onFocusDone: () => void;
  onEnter: (id: string) => void;
  /** Mod+Enter in any field: the dialog's primary action. */
  onSubmitKey: () => void;
}

/** What the cells and the well of one row read, and the change they make. */
export interface ColumnRowScope {
  engine: ColumnEditorEngine;
  column: ColumnDesign;
  /** The column's name for a control's accessible name, or its place while it has none. */
  label: string;
  single: boolean;
  disabled: boolean;
  /** The problem of one field of this row. */
  problemOf: (field: string) => string | undefined;
  update: (patch: Partial<ColumnDesign>) => void;
}
