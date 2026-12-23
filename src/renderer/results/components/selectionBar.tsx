import { Button } from '@renderer/primitives/form/button';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import type React from 'react';
import { memo } from 'react';
import { MdClose, MdCompare, MdContentCopy, MdDelete } from 'react-icons/md';

// The bulk-action bar shown above a result view while documents are selected.
// Shared by the Table and Tree views so the two can't drift; purely
// presentational — the selection state and the actions live in
// `hooks/useDocumentSelection`.

export interface SelectionBarProps {
  count: number;
  /** Singular noun for the selected unit — 'row' in the table, 'document' in the tree. */
  noun: string;
  allSelected: boolean;
  onSelectAll: (checked: boolean) => void;
  onCopy: () => void;
  /** Omitted where an engine has no document diff (a SQL grid) — hides Diff. */
  onDiff?: () => void;
  /** Omitted when the result isn't attributable to a collection — hides Delete. */
  onDelete: (() => void) | undefined;
  /** Why Delete cannot run now: the button is off, with the reason as its tooltip. */
  deleteDisabledReason?: string | null;
  onCancel: () => void;
}

export const SelectionBar = memo(
  ({
    count,
    noun,
    allSelected,
    onSelectAll,
    onCopy,
    onDiff,
    onDelete,
    deleteDisabledReason,
    onCancel
  }: SelectionBarProps): React.JSX.Element => (
    <div
      data-testid="selection-bar"
      className="min-h-7 shrink-0 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-2.5 py-0.5 border-b border-border bg-[color-mix(in_srgb,var(--color-primary)_8%,var(--color-background))]"
    >
      <div className="flex items-center gap-2">
        <Checkbox
          checked={allSelected}
          indeterminate={count > 0 && !allSelected}
          onChange={onSelectAll}
          size="sm"
        />
        <span className="text-11 font-medium text-foreground-secondary">
          {count} {noun}
          {count !== 1 ? 's' : ''} selected
        </span>
      </div>
      <div className="flex items-center gap-1">
        <Button variant="secondary" size="xs" onClick={onCopy}>
          <MdContentCopy size={12} />
          Copy
        </Button>
        {count >= 2 && onDiff && (
          <Button variant="secondary" size="xs" onClick={onDiff} data-testid="selection-diff-btn">
            <MdCompare size={12} />
            Diff
          </Button>
        )}
        {onDelete && (
          <Button
            variant="danger"
            size="xs"
            onClick={onDelete}
            disabled={!!deleteDisabledReason}
            title={deleteDisabledReason ?? undefined}
            data-testid="selection-delete-btn"
          >
            <MdDelete size={12} />
            Delete
          </Button>
        )}
        <Button variant="ghost" size="xs" onClick={onCancel}>
          <MdClose size={12} />
          Cancel
        </Button>
      </div>
    </div>
  )
);

SelectionBar.displayName = 'SelectionBar';
