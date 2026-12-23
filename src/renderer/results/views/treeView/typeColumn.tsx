import { cn } from '@renderer/utils/cn';
import type React from 'react';

/**
 * The two widest type names. In IBM Plex Sans `Decimal128` is 3.4px wider than `Timestamp`, but
 * the theme picks the font, and another face can rank them the other way round.
 */
const WIDEST_TYPE_NAMES = ['Decimal128', 'Timestamp'] as const;

/**
 * The cell of the type column, in the header, the rows and the sticky rows.
 *
 * Each cell stacks hidden badges of the widest type names under its own content, so every cell
 * is as wide as the widest badge in the theme's font and size. A fixed width in pixels fitted one
 * font at one size, and `Decimal128` ran into the cell's right padding.
 */
export const TypeColumnCell = ({
  children,
  className
}: {
  children: React.ReactNode;
  className?: string;
}): React.JSX.Element => (
  <div className={cn('tree-type-col', className)}>
    {WIDEST_TYPE_NAMES.map((name) => (
      <span
        key={name}
        aria-hidden
        className="tree-type-badge tree-type-badge--compact tree-type-col__sizer"
      >
        {name}
      </span>
    ))}
    {children}
  </div>
);
