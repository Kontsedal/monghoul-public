/**
 * The pieces of the tree's hidden rows (`features/sidebar/rows/sidebar.hiddenRows.ts`): the "3 hidden"
 * label and icon, a hidden child's dim label, and its Show Again button.
 */
import type React from 'react';
import { MdVisibility, MdVisibilityOff } from 'react-icons/md';

/** "3 hidden", with the noun for a screen reader: "3 hidden databases". */
export function HiddenLabel({ count, noun }: { count: number; noun: string }) {
  return (
    <span className="text-[var(--color-foreground-secondary)]">
      {count} hidden<span className="sr-only"> {noun}</span>
    </span>
  );
}

export function renderHiddenIcon() {
  return (
    <MdVisibilityOff
      size={14}
      aria-hidden="true"
      className="text-[var(--color-foreground-tertiary)]"
    />
  );
}

/**
 * A hidden child's label: the row's own label in the tertiary text tier, which
 * `themeContrast.client.test.ts` holds to the AA floor. The words ", hidden" are for a screen reader.
 */
export function DimLabel({ children }: { children: React.ReactNode }) {
  return (
    <span className="text-[var(--color-foreground-tertiary)]">
      {children}
      <span className="sr-only">, hidden</span>
    </span>
  );
}

/**
 * A hidden child's icon, faded with its label so the whole row reads as hidden. The icon is not
 * text and carries no fact the label does not, so the AA floor of the label does not bind it; the
 * label keeps the tertiary tier, which `themeContrast.client.test.ts` holds to AA.
 */
export function DimIcon({ children }: { children: React.ReactNode }) {
  return <span className="flex items-center opacity-50">{children}</span>;
}

/**
 * A hidden child's Show Again, shown while the pointer is over the row or the keyboard cursor is
 * on it, as the refresh button. It is a mouse shortcut: the keyboard's way is the row's menu, so it
 * is out of the tab order.
 */
export function ShowAgainButton({
  rowId,
  title,
  run
}: {
  rowId: string;
  title: string;
  run: () => void;
}) {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-hidden="true"
      title={title}
      data-testid={`tree-show-${rowId}`}
      className="ml-1 flex items-center justify-center w-[18px] h-[18px] shrink-0 rounded-sm transition-opacity text-[var(--color-foreground-tertiary)] opacity-0 group-hover:opacity-100 group-data-[keyboard-focused]:opacity-100 hover:text-[var(--color-foreground)] hover:bg-hover"
      onClick={(e) => {
        e.stopPropagation();
        run();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <MdVisibility size={14} aria-hidden="true" />
    </button>
  );
}
