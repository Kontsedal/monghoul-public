/**
 * The pieces of one row of the tree select (`treeFilterSection.tsx`): the checkbox and the name
 * with its quiet facts, the row's end, and the Add a Name field a container opens.
 */
import type { TreeFilterRow } from '@renderer/features/modals/system/connectionModal/treeFilter/treeFilter.rows';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { Input } from '@renderer/primitives/form/input';
import { useState } from 'react';
import { MdClose, MdMoreHoriz } from 'react-icons/md';

/**
 * MongoDB's every-database rule as the tree select shows it: its mode, and a way to open its
 * section under the tree.
 */
export interface EveryDatabaseLink {
  mode: 'ignore' | 'allow';
  reveal: () => void;
}

/**
 * The words of the every-database rule in its two modes. The section's summary, the reason on a
 * row it hides, and that row's menu use the same words.
 */
export function everyDatabaseWords(mode: 'ignore' | 'allow'): {
  summary: string;
  link: string;
  title: string;
  reason: string;
} {
  return mode === 'ignore'
    ? {
        summary: 'Collections hidden in every database',
        link: 'hidden in every database',
        title: 'On the list "Collections hidden in every database". Edit that list below.',
        reason: 'The list of collections hidden in every database hides it'
      }
    : {
        summary: 'Collections shown in every database',
        link: 'not shown in every database',
        title: 'Not on the list "Collections shown in every database". Edit that list below.',
        reason: 'It is not on the list of collections shown in every database'
      };
}

/** A row's checkbox, name and facts. A note row is its line of text. */
export function RowLabel({
  row,
  noun,
  everyDatabase
}: {
  row: TreeFilterRow;
  /** The noun of the row's children, for its count. */
  noun: string;
  everyDatabase?: EveryDatabaseLink | undefined;
}) {
  if (row.note) {
    return (
      // A note wraps: a sentence cut by an ellipsis cannot be read (`layout:check`).
      <span
        className={
          row.note.tone === 'error'
            ? 'block whitespace-normal py-0.5 text-xs text-error'
            : 'block whitespace-normal py-0.5 text-xs text-foreground-secondary'
        }
      >
        {row.note.text}
      </span>
    );
  }
  return (
    <span className="flex items-center gap-2 min-w-0">
      <Checkbox presentational size="sm" checked={row.checked} onChange={() => {}} />
      <span
        className={row.checked ? 'truncate' : 'truncate text-foreground-secondary'}
        title={row.name}
      >
        {row.name}
      </span>
      <span className="sr-only">, {row.checked ? 'shown' : 'hidden'}</span>
      {row.locked && (
        <span className="shrink-0 text-11 text-foreground-tertiary" title={row.locked}>
          always shown
        </span>
      )}
      {row.stale && (
        <span className="shrink-0 text-11 text-foreground-tertiary">not on the server</span>
      )}
      {row.everyDatabase &&
        (everyDatabase ? (
          <button
            type="button"
            tabIndex={-1}
            className="shrink-0 text-11 text-foreground-tertiary underline decoration-dashed underline-offset-2 hover:text-foreground"
            title={everyDatabaseWords(everyDatabase.mode).title}
            onClick={(e) => {
              e.stopPropagation();
              everyDatabase.reveal();
            }}
          >
            {everyDatabaseWords(everyDatabase.mode).link}
          </button>
        ) : (
          <span className="shrink-0 text-11 text-foreground-tertiary">
            {everyDatabaseWords('ignore').link}
          </span>
        ))}
      {row.hiddenCount > 0 && (
        <span className="shrink-0 text-11 text-foreground-tertiary">
          {row.hiddenCount} hidden<span className="sr-only"> {noun}</span>
        </span>
      )}
      {row.mode === 'allow' && (
        <span className="shrink-0 text-11 text-foreground-tertiary">new {noun} stay hidden</span>
      )}
    </span>
  );
}

const endButton =
  'flex items-center justify-center w-[18px] h-[18px] shrink-0 rounded-sm text-foreground-tertiary hover:text-foreground hover:bg-hover';

/**
 * A row's end: a container's menu button, a stale name's Remove, or a note's action. The buttons
 * show on hover and on the keyboard cursor, and are mouse shortcuts: Shift+F10 opens the same menu.
 */
export function RowEnd({
  row,
  onMenu,
  onRemove,
  onNote
}: {
  row: TreeFilterRow;
  onMenu: (position: { x: number; y: number }) => void;
  onRemove: () => void;
  onNote: () => void;
}) {
  if (row.note?.action) {
    return (
      <button
        type="button"
        tabIndex={-1}
        className="ml-2 text-xs text-foreground underline decoration-[var(--color-border-hover)] underline-offset-2"
        onClick={(e) => {
          e.stopPropagation();
          onNote();
        }}
      >
        {row.note.action === 'more' ? 'Show more' : 'Retry'}
      </button>
    );
  }
  if (row.stale) {
    return (
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        title="Remove from the filter"
        data-testid={`tree-filter-remove-${row.name}`}
        className={`${endButton} opacity-0 group-hover:opacity-100 group-data-[keyboard-focused]:opacity-100`}
        onClick={(e) => {
          e.stopPropagation();
          onRemove();
        }}
      >
        <MdClose size={14} aria-hidden="true" />
      </button>
    );
  }
  if (!row.container) return null;
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-hidden="true"
      title="Show all, hide all, or what new ones do"
      className={`${endButton} opacity-0 group-hover:opacity-100 group-data-[keyboard-focused]:opacity-100`}
      onClick={(e) => {
        e.stopPropagation();
        const box = e.currentTarget.getBoundingClientRect();
        onMenu({ x: box.left, y: box.bottom });
      }}
    >
      <MdMoreHoriz size={14} aria-hidden="true" />
    </button>
  );
}

/**
 * A container's Add a Name field. Enter adds the name to the container's rule and keeps the field
 * open for the next one; Escape closes it. Its keys stop here, so the tree's own keys (Space, the
 * arrows) do not act while the user types.
 */
export function AddNameField({
  noun,
  onAdd,
  onClose
}: {
  noun: string;
  onAdd: (name: string) => boolean;
  onClose: () => void;
}) {
  const [value, setValue] = useState('');
  const one = noun.replace(/s$/, '');
  return (
    <Input
      // The field opens from its container's menu, so the typing starts here.
      autoFocus
      inputSize="sm"
      value={value}
      aria-label={`Add a ${one} by name`}
      placeholder={`Add a ${one} by name, then Enter`}
      onChange={(e) => setValue(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter' && onAdd(value)) setValue('');
        if (e.key === 'Escape') onClose();
      }}
      onBlur={() => {
        if (!value.trim()) onClose();
      }}
      wrapperClassName="w-full"
    />
  );
}
