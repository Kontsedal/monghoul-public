/**
 * The batch as one table, the way the grid showed it.
 *
 * - The columns are the table's own, in its order (`MutationReviewView.columns`), less the ones no
 *   change touches. A mark column (`−`, `~`, `+`) and the Row column (the key, or "New row N")
 *   come first; the Row column stays in place while a wide table scrolls sideways.
 * - A delete is a grey row of its values from the loaded result.
 * - An update's changed cell is tinted and holds the new value with the old one small above it;
 *   a cell the update does not change is empty.
 * - An insert lists its values; a keyword (NULL, DEFAULT) is in italics, so it differs from the
 *   text `NULL`.
 * - A value is one line in its cell, cut at 16rem with the whole text as its title, so a narrow
 *   window scrolls the table sideways rather than squeezing each value onto lines a cell then
 *   clips (the layout check). A JSON cell's update keeps Show Diff, which compares the
 *   two in full.
 * - A value the result holds only as the grid shows it (cut, or bytes) shows that text.
 *
 * The rows keep the server's order: deletes, then updates, then inserts.
 */

import {
  type JsonValueDiff,
  jsonValueDiff
} from '@renderer/features/sqlQuery/edit/providerJsonDiff';
import { sqlLiteral } from '@renderer/features/sqlQuery/edit/providerMutationDraft';
import type {
  MutationReviewChange,
  MutationReviewPreview,
  MutationReviewValue,
  MutationReviewView
} from '@renderer/platform/services/mutationReview';
import { Button } from '@renderer/primitives/form/button';
import { cn } from '@renderer/utils/cn';
import { MdClose, MdCompare } from 'react-icons/md';

/** The grey mark of each kind: a shape, not a colour. */
const KIND_MARK: Record<MutationReviewChange['kind'], string> = {
  delete: '−',
  update: '~',
  insert: '+'
};

const KIND_WORD: Record<MutationReviewChange['kind'], string> = {
  delete: 'Delete',
  update: 'Update',
  insert: 'Insert'
};

/**
 * A value as the review shows it: a keyword in italics, a text as SQL writes it. A MongoDB
 * value shows its text, and a field the document does not hold shows `absent`.
 */
function Value({
  value,
  type,
  providerId,
  testId,
  old = false,
  preview
}: {
  value: MutationReviewValue | null;
  type: string;
  providerId: string;
  testId?: string;
  /** A value the change replaces or removes: the secondary colour. */
  old?: boolean;
  /** A value the result holds only as the grid shows it: cut, or bytes. */
  preview?: MutationReviewPreview | undefined;
}) {
  if (value === null && preview) {
    return (
      <span
        className="block max-w-[16rem] truncate font-mono text-foreground-secondary"
        title={preview.text}
        data-testid={testId}
      >
        {preview.text}
        {preview.cut && (
          <span className="font-sans italic text-foreground-tertiary"> … the start</span>
        )}
      </span>
    );
  }
  if (value === null) {
    return (
      <span className="italic text-foreground-tertiary" data-testid={testId}>
        unavailable
      </span>
    );
  }
  if (value.kind === 'value') {
    // MongoDB's value is the text the window wrote for it: no SQL literal.
    const literal =
      providerId === 'mongodb' ? value.text : sqlLiteral(value.text, type, providerId);
    return (
      <span
        className={cn('block max-w-[16rem] truncate font-mono', old && 'text-foreground-secondary')}
        title={literal}
        data-testid={testId}
      >
        {literal}
      </span>
    );
  }
  return (
    <span className="font-mono italic text-foreground-secondary" data-testid={testId}>
      {value.kind === 'null' ? 'NULL' : value.kind === 'default' ? 'DEFAULT' : 'absent'}
    </span>
  );
}

/** The columns the table shows: the table's order, less the ones no change touches. */
function reviewColumns(view: MutationReviewView): { name: string; type: string }[] {
  const touched = new Map<string, string>();
  for (const change of view.changes) {
    for (const cell of change.cells)
      if (!touched.has(cell.column)) touched.set(cell.column, cell.type);
    for (const value of change.values ?? []) {
      if (!touched.has(value.column)) touched.set(value.column, value.type);
    }
  }
  const ordered = (view.columns ?? []).filter((column) => touched.has(column.name));
  const listed = new Set(ordered.map((column) => column.name));
  // A column the view's order does not name (an older view) goes at the end, as it came.
  for (const [name, type] of touched) if (!listed.has(name)) ordered.push({ name, type });
  return ordered;
}

/** The sticky Row column's cell classes: an opaque ground, so the scrolled cells pass under it. */
const STICKY = 'sticky left-0 z-[1]';
/** The Discard column, at the right edge while a wide table scrolls. */
const STICKY_END = 'sticky right-0 z-[1]';

export function ReviewDiffTable({
  view,
  itemHeading = 'Row',
  onDiff,
  onDiscard,
  discardDisabled = false
}: {
  view: MutationReviewView;
  /** The first column's heading: `Row`, or MongoDB's `Document`. */
  itemHeading?: string;
  /** Opens the Document Diff window of a JSON cell's old and new value. */
  onDiff: (diff: JsonValueDiff) => void;
  /** Drops one change from the draft; the review then shows the rest. */
  onDiscard?: (changeIndex: number) => void;
  /** The review is updating after a discard: the buttons wait for the new batch. */
  discardDisabled?: boolean;
}) {
  const columns = reviewColumns(view);
  let inserts = 0;
  return (
    <div
      className="overflow-x-auto rounded-md border border-[var(--color-border)] bg-background"
      data-testid="review-table"
    >
      <table className="w-full border-collapse text-xs">
        <thead className="bg-background-tertiary text-left text-foreground-secondary">
          <tr>
            <th className="w-6 px-2 py-1.5 font-medium border-b border-[var(--color-border)]">
              <span className="sr-only">Change</span>
            </th>
            <th
              className={cn(
                STICKY,
                'px-2 py-1.5 font-medium border-b border-[var(--color-border)] bg-background-tertiary whitespace-nowrap'
              )}
            >
              {itemHeading}
            </th>
            {columns.map((column) => (
              <th
                key={column.name}
                className="px-2 py-1.5 font-mono font-medium border-b border-[var(--color-border)] whitespace-nowrap"
                title={column.type}
              >
                {column.name}
              </th>
            ))}
            {onDiscard && (
              <th
                className={cn(
                  STICKY_END,
                  'w-8 px-1 py-1.5 border-b border-[var(--color-border)] bg-background-tertiary'
                )}
              >
                <span className="sr-only">Discard</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {view.changes.map((change) => {
            const deleted = change.kind === 'delete';
            const row = change.kind === 'insert' ? `New row ${++inserts}` : change.target;
            const cells = new Map(change.cells.map((cell) => [cell.column, cell]));
            const values = new Map((change.values ?? []).map((value) => [value.column, value]));
            return (
              <tr
                key={change.changeIndex}
                className={cn('align-top', deleted && 'text-foreground-secondary')}
                data-testid={`review-change ${change.changeIndex}`}
              >
                <td className="px-2 py-1.5 font-mono text-foreground-secondary">
                  <span aria-hidden="true">{KIND_MARK[change.kind]}</span>
                  <span className="sr-only">{KIND_WORD[change.kind]}</span>
                </td>
                <td
                  className={cn(STICKY, 'px-2 py-1.5 font-mono whitespace-nowrap bg-background')}
                  title={row}
                >
                  {row}
                </td>
                {columns.map((column) => {
                  const cell = cells.get(column.name);
                  const value = values.get(column.name);
                  if (change.kind === 'update' && cell) {
                    return (
                      <td
                        key={column.name}
                        className="px-2 py-1.5 whitespace-nowrap"
                        // The changed cell is tinted, as the grid tints a pending edit.
                        style={{
                          backgroundColor:
                            'color-mix(in srgb, var(--color-warning) 12%, transparent)'
                        }}
                        data-testid={`review-cell ${change.changeIndex} ${column.name}`}
                      >
                        <span className="flex flex-col gap-0.5">
                          <span className="text-10 line-through decoration-[var(--color-foreground-tertiary)]">
                            <span className="sr-only">Before: </span>
                            <Value
                              value={cell.before}
                              type={cell.type}
                              providerId={view.providerId}
                              testId="review-before"
                              old
                              preview={cell.beforePreview}
                            />
                          </span>
                          <span className="flex flex-wrap items-baseline gap-x-1.5">
                            <span className="sr-only">After: </span>
                            <Value
                              value={cell.after}
                              type={cell.type}
                              providerId={view.providerId}
                              testId="review-after"
                            />
                            {/* A MongoDB field's new BSON type: the path is the column. */}
                            {view.providerId === 'mongodb' && cell.type && (
                              <span
                                className="text-10 text-foreground-tertiary"
                                data-testid="review-type"
                              >
                                {cell.type}
                              </span>
                            )}
                            {cell.json &&
                              cell.before?.kind === 'value' &&
                              cell.after.kind === 'value' && (
                                <Button
                                  variant="ghost"
                                  size="2xs"
                                  onClick={() => {
                                    if (
                                      cell.before?.kind !== 'value' ||
                                      cell.after.kind !== 'value'
                                    )
                                      return;
                                    onDiff(
                                      jsonValueDiff(column.name, cell.before.text, cell.after.text)
                                    );
                                  }}
                                  title={`Compare the old and the new ${column.name} in the Document Diff window`}
                                  data-testid="review-diff"
                                >
                                  <MdCompare size={12} />
                                  Show Diff
                                </Button>
                              )}
                          </span>
                        </span>
                      </td>
                    );
                  }
                  if (change.kind === 'insert' && cell) {
                    return (
                      <td key={column.name} className="px-2 py-1.5 whitespace-nowrap">
                        <Value
                          value={cell.after}
                          type={cell.type}
                          providerId={view.providerId}
                          testId="review-after"
                        />
                      </td>
                    );
                  }
                  if (deleted && value) {
                    return (
                      <td key={column.name} className="px-2 py-1.5 whitespace-nowrap">
                        <Value
                          value={value.value}
                          type={value.type}
                          providerId={view.providerId}
                          old
                          preview={value.preview}
                        />
                      </td>
                    );
                  }
                  return <td key={column.name} className="px-2 py-1.5" />;
                })}
                {onDiscard && (
                  // The last column stays in place too, so a wide row's Discard is in reach.
                  <td className={cn(STICKY_END, 'px-1 py-1 align-middle bg-background')}>
                    <Button
                      variant="ghost"
                      size="2xs"
                      onClick={() => onDiscard(change.changeIndex)}
                      disabled={discardDisabled}
                      aria-label={`Discard this change: ${KIND_WORD[change.kind]} ${row}`}
                      title="Discard this change. It leaves the draft, and the review shows the rest."
                      data-testid={`review-discard ${change.changeIndex}`}
                    >
                      <MdClose size={13} />
                    </Button>
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
