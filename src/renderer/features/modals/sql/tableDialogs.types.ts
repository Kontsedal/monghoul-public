/**
 * The props and notes of the SQL table dialogs, with no import from the renderer:
 * `modalProps.ts` names them, and a controller import there would close a ring through `deps`.
 */
import type {
  ColumnDesign,
  CreateTableDesign,
  DesignTarget,
  TableTarget
} from '@shared/providers/sql/tableDesign/tableDesign.types';

/** The table a Create Table Like This copies from, already read. */
export interface CreateTableLike {
  /** `schema.table` or `table`, for the note. */
  sourceName: string;
  columns: ColumnDesign[];
  options: Partial<CreateTableDesign>;
  /** What the copy leaves out, for the note: indexes, foreign keys, checks and triggers. */
  notCopied: string;
  /** The source's generated columns, which the copy makes plain. */
  generated: string[];
}

export interface CreateTableModalProps {
  connectionId: string;
  connectionName: string;
  target: DesignTarget;
  like?: CreateTableLike;
}

export interface AddColumnModalProps {
  connectionId: string;
  connectionName: string;
  /** The revision the menu saw, for the table's description. */
  configRevision: number;
  target: TableTarget;
}

/** The dialog's state after a run that did not succeed. */
export interface DesignRunNote {
  tone: 'error' | 'warning';
  message: string;
  notices: string[];
}
