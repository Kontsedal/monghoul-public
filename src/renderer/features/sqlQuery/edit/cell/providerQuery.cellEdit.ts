/** An open edit of a grid cell, and what the grid draws on a cell. */
import type { PgEditValue } from '@shared/providers/postgresql/postgresqlEdit';
import type { SqlEditKind } from '../providerQuery.editValue';

/** `select` all (Enter, double-click), the `end` (F2, typed character), or an offset. */
export type EditCaret = 'select' | 'end' | number;

/** One open cell edit. */
export interface CellEdit {
  rowIndex: number;
  rowToken: string;
  columnId: string;
  /** The column's name and type: the field's name for a screen reader. */
  label: string;
  /** Redis names the edited part here; a SQL column's header names it. */
  toolbarLabel?: string;
  /** The column's `format_type`: a date or a timestamp opens MongoDB's calendar. */
  type: string;
  /** A domain's base type, which picks the editor in place of `type`. */
  baseType?: string;
  /** An enum column's labels, which the layer's list offers. */
  enumLabels?: string[];
  kind: SqlEditKind;
  text: string;
  /** The column is a boolean: its value kind is `boolean`. */
  isBoolean: boolean;
  /** The choice stages 1 and 0: a SQLite BOOL column (`providerQuery.editValue.ts`). */
  bits?: true;
  /** The column is `json` or `jsonb`: the text box edits its text. */
  isJson: boolean;
  /** The column has a default: the choice offers DEFAULT. */
  hasDefault: boolean;
  /** The column takes NULL; a required column does not. */
  nullable: boolean;
  /** A text box: once set it stays, so the box keeps its size. */
  expanded: boolean;
  /** Its line breaks were CRLF: the text field's LF goes back to CRLF. */
  crlf?: true;
  /** Typed over NULL or DEFAULT; emptied, it returns to that kind. */
  fromKind?: 'null' | 'default';
  /** Where the field puts the caret when it mounts. */
  caret: EditCaret;
  error?: string;
}

/** What the grid draws on a cell. */
export interface CellMark {
  /** The staged value of the cell, when the draft changes it. */
  staged?: PgEditValue;
  /**
   * The value an apply committed, drawn with no mark until the read after the commit lands.
   */
  held?: PgEditValue;
  /** The row is marked for deletion. */
  deleted: boolean;
  /** Why the cell cannot be edited, when the result is editable but this cell is not. */
  readOnly?: string;
  /** The last apply's conflict named this row. */
  conflict?: boolean;
  /** The staged change is being written at once (Stage edits off): it is no pending change. */
  writing?: boolean;
  /** The server refused the row (a doubled or an ambiguous ClickHouse key). */
  rowReadOnly?: boolean;
}
