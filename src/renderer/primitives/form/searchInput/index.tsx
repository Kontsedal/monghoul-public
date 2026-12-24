import { cn } from '@renderer/utils/cn';
import { cva } from 'class-variance-authority';
import type React from 'react';
import { MdClose, MdSearch } from 'react-icons/md';
import { FIELD_STATUS_VARIANTS_WITHIN, FIELD_SURFACE_WITHIN } from '../fieldSurface';

type SearchInputSize = 'xs' | 'sm' | 'md';

interface SearchInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'size' | 'type'> {
  /** Required, so the field is never unnamed to a screen reader. A placeholder is not a name: it
   *  disappears the moment there is a value. */
  'aria-label': string;
  /** When given AND the field has a value, a clear button appears at the trailing edge. */
  onClear?: () => void;
  /**
   * Rendered inside the box, between the field and the clear button. For the one thing that
   * belongs there rather than beside the box: the sidebar's match count, which has to sit with
   * the term it counts.
   */
  trailing?: React.ReactNode;
  searchSize?: SearchInputSize;
  /**
   * `boxed` (default) is a bordered field that sits in a form or a toolbar row. `plain` drops the
   * border and the fill for a search that is already inside a bordered surface — the first row of
   * a popover, where a second box inside the popover's own box reads as a nested control.
   * `quiet` keeps the box but softens the resting border — see the note above the variants.
   */
  variant?: 'boxed' | 'plain' | 'quiet';
  /** Classes for the WRAPPER, and where a width belongs — see `Input`'s note, which applies here. */
  wrapperClassName?: string;
  ref?: React.Ref<HTMLInputElement>;
}

/*
 * The border is on a wrapper, not the input: the leading icon and the clear button sit inside it,
 * so the input is transparent and the ring is `focus-within`. Everything else is `Input`'s
 * (surface, border token, ring, and the three heights), so a filter box lines up with the dropdown
 * beside it.
 *
 * The clear button shows only when `onClear` is given and the field has a value. A search cleared
 * some other way needs no second control.
 *
 * `quiet` uses the `--color-border` hairline instead of `--color-border-control`, the 3:1 control
 * border WCAG 1.4.11 asks for. Here the magnifier already identifies the field at over 3:1, so the
 * border needs no contrast, and focus still lights it up in `primary`. Use it where the box stands
 * alone, such as the sidebar filter.
 *
 * Not a search box, so not this: the snippet name field, the colour picker's hex box, the result
 * views' find bars and the dropdown's own search.
 */
const QUIET_BORDER = 'border-border focus-within:border-primary focus-within:ring-primary';

const searchWrapper = cva('flex items-center', {
  variants: {
    searchSize: { xs: 'h-6 px-1.5 gap-1', sm: 'h-7 px-2 gap-1.5', md: 'h-9 px-3 gap-2' },
    variant: {
      boxed: cn(FIELD_SURFACE_WITHIN, FIELD_STATUS_VARIANTS_WITHIN.none),
      plain: 'w-full bg-transparent text-foreground',
      quiet: cn(FIELD_SURFACE_WITHIN, QUIET_BORDER)
    }
  },
  defaultVariants: { searchSize: 'sm', variant: 'boxed' }
});

const searchField = cva('flex-1 min-w-0 bg-transparent border-none outline-none text-foreground', {
  variants: {
    searchSize: { xs: 'text-10', sm: 'text-xs', md: 'text-xs' }
  },
  defaultVariants: { searchSize: 'sm' }
});

const ICON_SIZE: Record<SearchInputSize, number> = { xs: 12, sm: 14, md: 16 };

export const SearchInput: React.FC<SearchInputProps> = ({
  onClear,
  trailing,
  searchSize = 'sm',
  variant = 'boxed',
  className,
  wrapperClassName,
  ref,
  ...props
}) => {
  const showClear = onClear !== undefined && `${props.value ?? ''}`.length > 0;
  return (
    <div className={cn(searchWrapper({ searchSize, variant }), wrapperClassName)}>
      <MdSearch size={ICON_SIZE[searchSize]} className="shrink-0 text-foreground-tertiary" />
      <input
        ref={ref}
        type="text"
        className={cn(searchField({ searchSize }), className)}
        autoComplete="off"
        {...props}
      />
      {trailing}
      {showClear && (
        <button
          type="button"
          onClick={onClear}
          // `aria-label` names the action; the field's own name is on the input beside it.
          aria-label="Clear search"
          className="shrink-0 cursor-pointer text-foreground-tertiary hover:text-foreground transition-colors"
        >
          <MdClose size={ICON_SIZE[searchSize]} />
        </button>
      )}
    </div>
  );
};
