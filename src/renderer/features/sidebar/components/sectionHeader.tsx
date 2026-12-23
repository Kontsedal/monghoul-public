import type { ReactNode } from 'react';
import { MdChevronRight, MdExpandMore } from 'react-icons/md';

interface SectionHeaderProps {
  label: string;
  isCollapsed: boolean;
  onToggle: () => void;
  right?: ReactNode;
  count?: number;
}

/**
 * A sidebar section's header: a collapse toggle and an optional action slot.
 *
 * - The label is spaced caps in the UI sans (IBM Plex Sans), not the mono: letter-spacing on a
 *   monospace face spaces the caps twice.
 * - Caps at 10px need `font-semibold` to read as structure.
 * - `--color-foreground-tertiary` measures 2.93:1 here against the 4.5:1 floor; secondary measures
 *   5.65:1.
 *
 * The colours are classes, not inline style, so `group-hover/sh:` can apply. The label and its
 * count differ by weight, not dimming.
 *
 * The toggle is a real `<button>`, so `{right}` must be its sibling (a button may not contain
 * interactive content), and Enter and Space come from the platform.
 */
export const SectionHeader = ({
  label,
  isCollapsed,
  onToggle,
  right,
  count
}: SectionHeaderProps) => (
  <div
    className="group/sh pr-1 flex items-center justify-between sticky top-0 z-10 rounded-sm transition-colors hover:bg-[var(--color-hover)]"
    style={{ backgroundColor: 'var(--color-background)', padding: '3px 4px 3px 0' }}
  >
    <button
      type="button"
      aria-expanded={!isCollapsed}
      onClick={onToggle}
      className="flex items-center min-w-0 flex-1 cursor-pointer text-left"
    >
      <div className="flex items-center justify-center w-4 h-4 mr-1 shrink-0">
        {isCollapsed ? (
          <MdChevronRight
            size={14}
            className="transition-colors"
            style={{ color: 'var(--color-foreground-tertiary)' }}
          />
        ) : (
          <MdExpandMore
            size={14}
            className="transition-colors"
            style={{ color: 'var(--color-foreground-tertiary)' }}
          />
        )}
      </div>
      {/* `truncate` because the sidebar is a percentage of the app column and a docked drawer
          takes that column down with it: at 1024px with a drawer open the sidebar is about 129px,
          which is 25px short of what CONNECTIONS plus its count needs. Without it the label
          keeps its width and pushes the count out of the panel. `title` because an ellipsis with
          nothing behind it is a dead end. */}
      <span
        className="truncate text-10 font-semibold uppercase tracking-wider transition-colors text-[var(--color-foreground-secondary)] group-hover/sh:text-[var(--color-foreground)]"
        title={label}
      >
        {label}
      </span>
      {count != null && count > 0 && (
        <span className="ml-1.5 shrink-0 text-10 font-normal tabular-nums text-[var(--color-foreground-secondary)]">
          {count}
        </span>
      )}
    </button>
    {right}
  </div>
);
