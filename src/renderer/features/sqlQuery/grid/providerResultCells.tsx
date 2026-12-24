/**
 * What the SQL grid adds to a cell's frame: the draft's marks, the
 * title with the draft's word on it, and the cell's test ID. The draft's classes and title are
 * shared with
 * MongoDB's views (`draftMarks.ts`).
 */

import type { ActiveCell, CellMark } from '@renderer/features/sqlQuery/edit/providerQuery.edit';
import {
  CONFLICT_CELL,
  DELETED_CELL,
  editTitle,
  STAGED_CELL
} from '@renderer/results/grid/draftMarks';
import type { GridCellMeta } from '@renderer/results/grid/gridRow';

/** A cell of a row the server refused: a grey tint, and its title says why. */
const ROW_READ_ONLY_CELL = 'bg-[color-mix(in_srgb,var(--color-foreground)_6%,transparent)]';

/**
 * The frame of a SQL cell: its marks' classes, its title and its test ID. The cell under edit
 * carries the outline. A cell the layer covers has no title: a tooltip over the field
 * hides nothing the field does not show.
 */
export function sqlCellMeta({
  testId,
  title,
  mark,
  expandable,
  editing
}: {
  testId: string;
  /** The value's own title (`sqlCellTitle`). */
  title: string | undefined;
  mark: CellMark | undefined;
  /** A JSON cell that opens its panel on a click. */
  expandable: boolean;
  /** What of this cell is under edit: the cell, which the layer covers, or a node; else null. */
  editing: ActiveCell['target'] | null;
}): GridCellMeta {
  const className = [
    expandable ? 'cursor-pointer' : '',
    mark?.staged ? STAGED_CELL : '',
    mark?.deleted ? DELETED_CELL : '',
    mark?.rowReadOnly ? ROW_READ_ONLY_CELL : '',
    mark?.conflict ? CONFLICT_CELL : '',
    editing ? 'tv-cell--editing' : ''
  ]
    .filter(Boolean)
    .join(' ');
  const shownTitle = editing === 'cell' ? undefined : editTitle(title, mark);
  return {
    ...(className !== '' ? { className } : {}),
    ...(shownTitle !== undefined ? { title: shownTitle } : {}),
    attrs: { 'data-testid': testId }
  };
}
