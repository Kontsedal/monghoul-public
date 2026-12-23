import type React from 'react';

/**
 * The strip at the top of a tab. Every tab's toolbar is this box, so the tabs share one height,
 * padding, gap and ground. The query toolbar is the reference (`guides/ui-guide.md`): 33px, a 24px
 * control row inside 4px of padding over a 1px edge. `guides/tab-conventions.md` is the rule this
 * implements.
 *
 * `children` is the left group (the view switch first), `right` the right group (status, and
 * actions about the tab). The split is `ml-auto` on the right group, not `justify-between`: under
 * `flex-wrap`, a wrapped line packs its one item to the start.
 *
 * The row is its own container (`container-type`), because a split workspace narrows a panel at the
 * same viewport width. A nested toolbar (Slow Queries under the Cluster Monitor's) takes
 * `background`, so the two strips do not read as one block.
 */
export interface TabToolbarProps {
  /**
   * The left group. The view switch goes first when the tab has one, then the tab's controls.
   *
   * Items are spaced 8px apart. A tab that wants a tighter cluster wraps it in its own
   * `flex items-center gap-1.5` group, which is what the query toolbar does for its right-hand
   * pair — one number for the row, one for a group inside it.
   */
  children: React.ReactNode;
  /** The right group: status, and actions about the tab rather than about its contents. */
  right?: React.ReactNode;
  /** A second strip under a tab's own — it takes the page ground so the two stay apart. */
  nested?: boolean;
  /**
   * The row may not grow a second line: an item that does not fit squeezes instead. Only for a
   * toolbar whose items can shrink: flex wraps before it shrinks, so a row of `shrink-0` children
   * would drop its right group the moment it is a pixel short. The query toolbar's dropdowns carry
   * `min-w-0` and a truncating label. A toolbar that turns this on owes the row a floor for its
   * fixed chrome; `queryToolbar.widths.ts` computes the query tab's.
   */
  nowrap?: boolean;
  /** For the `.query-toolbar` class its container queries key off, and for nothing else. */
  className?: string;
  'data-testid'?: string;
  /** Tabs that measure their own width for a summary state attach their observer here. */
  ref?: React.Ref<HTMLDivElement>;
}

/**
 * `gap-x-2 gap-y-1` — 8px between items, 4px between wrapped lines.
 *
 * The vertical 4px matches the padding, so a wrapped second line sits the same distance from the
 * first as the first sits from the edge.
 */
const BOX =
  '@container flex items-center gap-x-2 gap-y-1 px-2 py-1 border-b border-border shrink-0';

export function TabToolbar({
  children,
  right,
  nested = false,
  nowrap = false,
  className,
  'data-testid': dataTestId,
  ref
}: TabToolbarProps) {
  return (
    <div
      ref={ref}
      data-testid={dataTestId}
      /* The wrap class is CHOSEN here rather than overridden by a caller's `className`. Both are
         one-class utilities of equal specificity, so a `flex-nowrap` appended to the class string
         loses or wins by Tailwind's own output order — which is not a decision anyone made. */
      className={[
        BOX,
        nowrap ? 'flex-nowrap' : 'flex-wrap',
        nested ? 'bg-background' : 'bg-background-secondary',
        className
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {children}
      {/* On a line of its own the right group is no wider than the line, and its items wrap there
          rather than run off the edge, such as a stacked list's count and sort at 280 px. */}
      {right && (
        <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5 shrink-0 max-w-full">
          {right}
        </div>
      )}
    </div>
  );
}
