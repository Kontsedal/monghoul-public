/**
 * The marks of a staged draft on a result's cells, which every engine's views share: the
 * tint of a staged change, the strike of a deletion, the line of a conflict, and the title that
 * says which. The SQL grid draws them (`providerResultCells.tsx`); MongoDB's table and tree draw the
 * same classes for their staged edits.
 */

/** A cell the draft changes. */
export const STAGED_CELL = 'bg-[color-mix(in_srgb,var(--color-warning)_16%,transparent)]';
/** A cell of a row or a document the draft deletes. */
export const DELETED_CELL = 'line-through opacity-60';
/** A cell of the row the last apply's conflict named: a line in the error colour above and below. */
export const CONFLICT_CELL =
  'shadow-[inset_0_1px_0_var(--color-error),inset_0_-1px_0_var(--color-error)]';

/** What the title of a cell says about the draft: a structural subset of a grid cell's mark. */
export interface DraftMark {
  /** The draft changes the cell: any value. */
  staged?: unknown;
  /** The row is marked for deletion. */
  deleted?: boolean;
  /** The last apply's conflict named this row. */
  conflict?: boolean;
  /** The staged change is being written at once (Stage edits off): it is no pending change. */
  writing?: boolean;
  /** Why the cell cannot be edited. */
  readOnly?: string;
}

/**
 * What a draft changes: a SQL `row`, or a MongoDB `document`. MongoDB writes each change on its
 * own, so its conflict says that the change was not applied, where SQL's says rolled back.
 */
export type DraftItem = 'row' | 'document';

/** The conflict's words of each item. */
const CONFLICT_NOTE: Record<DraftItem, string> = {
  row: 'Another session changed this row, so the changes were rolled back.',
  document: 'Another client changed this document, or it is gone, so its change was not applied.'
};

/** The cell's title with the draft's word on it: a staged change, a deletion, a read-only reason. */
export function editTitle(
  title: string | undefined,
  mark: DraftMark | undefined,
  item: DraftItem = 'row'
): string | undefined {
  // A change written at once (Stage edits off) is no pending change: its title says so.
  const notes = [
    mark?.staged && mark.writing ? 'This change is being written.' : '',
    mark?.staged && !mark.writing
      ? 'Staged change. It is written only after Review changes and Apply.'
      : '',
    mark?.deleted ? (mark.writing ? `This ${item} is being deleted.` : 'Marked for deletion.') : '',
    mark?.conflict ? CONFLICT_NOTE[item] : '',
    mark?.readOnly ?? ''
  ].filter(Boolean);
  if (notes.length === 0) return title;
  return [title, ...notes].filter(Boolean).join('\n');
}
