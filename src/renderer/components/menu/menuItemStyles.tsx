import { cn } from '@renderer/utils/cn';
import type { MenuItem } from './menu.types';

/**
 * How one menu row looks. The submenu row and the top-level row render through the same recipe,
 * so the two cannot drift apart.
 */
export const ChevronRight = () => (
  <svg
    aria-hidden="true"
    width="12"
    height="12"
    viewBox="0 0 24 24"
    fill="currentColor"
    className="flex-shrink-0 text-foreground-tertiary"
  >
    <path d="M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z" />
  </svg>
);

/**
 * A row's role and its checked state, from one place. `aria-checked` is valid on the radio and
 * checkbox roles only, so the two are handed out together and cannot be set apart. Biome reads a
 * computed `role={…}` as the button's own role and rejects `aria-checked` beside it, which is a
 * second reason the pair is one object.
 */
export const menuRowRole = (item: MenuItem) =>
  item.checked === undefined
    ? { role: 'menuitem' as const }
    : {
        role: item.checkbox ? ('menuitemcheckbox' as const) : ('menuitemradio' as const),
        'aria-checked': item.checked
      };

/**
 * The dot of a `radio` choice row, in the icon's place: a ring, filled on the chosen row. An
 * unchosen row keeps the ring, so the group reads as one choice.
 */
export const RadioMark = ({ on }: { on: boolean }) => (
  <span
    className="flex-shrink-0 w-4 h-4 flex items-center justify-center text-foreground"
    aria-hidden="true"
  >
    <span className="w-3 h-3 rounded-full border border-[var(--color-border-control)] flex items-center justify-center">
      {on && <span className="w-1.5 h-1.5 rounded-full bg-current" />}
    </span>
  </span>
);

/**
 * The check mark of an on-off row (`checkbox`), in the icon's place. An off row keeps the empty
 * place, so its label lines up with the label of an on row. A `boxed` mark (a row that keeps the
 * menu open) draws its box in both states, as a checkbox does.
 */
export const CheckMark = ({ on, boxed = false }: { on: boolean; boxed?: boolean }) => (
  <span
    className={cn(
      'flex-shrink-0 w-4 h-4 flex items-center justify-center text-foreground',
      boxed && 'rounded border border-[var(--color-border-control)]'
    )}
    aria-hidden="true"
  >
    {on && (
      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
        <path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" />
      </svg>
    )}
  </span>
);

// Shared row styling for both top-level items and submenu children, over the bridged theme
// tokens. Background priority: focused > submenu-open > active > hover. A state background is
// emitted as a class, and only the default row gets `hover:bg-*`, so a state survives hover.
// `allowActive` is false for submenu children. A `checked` choice row draws as active wherever it
// is; an on-off row (`checkbox`) shows its check mark instead.
//
// The chosen row's label is `text-foreground`, and the `bg-selection` ground says which row is
// chosen: primary on `--color-selection` measures under 4.5:1 in five built-in themes
// (`guides/ui-guide.md`). `SegmentedGroup` does the same. Since the ground is the only mark, a
// focused chosen row keeps it under the focus ring, or a menu that opens with focus on the chosen
// row would show no choice at all.
//
// A danger row hovers to `bg-hover` like any row. A wash of its own red moved the ground toward the
// red label, the convergence `Badge` lost its tint for, and the label already says the danger.
export function menuItemClasses(
  item: MenuItem,
  opts: { focused?: boolean; submenuOpen?: boolean; allowActive?: boolean } = {}
): string {
  const { focused = false, submenuOpen = false, allowActive = true } = opts;
  const active =
    (allowActive && item.active) || (item.checked === true && !item.checkbox && !item.radio);
  // No padding here on purpose: the row's `px-2 py-1.5` lives on the <button> inside, so the whole
  // visual row is clickable rather than only the text. Padding on the wrapper would need a
  // duplicate onClick to cover it.
  return cn(
    'w-full flex items-center gap-2 text-13 mx-0.5 rounded-md transition-[color,background-color,box-shadow] duration-150 ease-out',
    item.disabled
      ? 'opacity-60 cursor-not-allowed text-foreground-tertiary'
      : active
        ? 'text-foreground font-medium'
        : item.danger
          ? 'text-error'
          : 'text-foreground',
    !item.disabled &&
      (focused
        ? cn(active ? 'bg-selection' : 'bg-hover', 'shadow-[inset_0_0_0_2px_var(--color-primary)]')
        : submenuOpen
          ? 'bg-hover'
          : active
            ? 'bg-selection'
            : 'hover:bg-hover'),
    // A disabled row with a reason takes the keyboard focus: it shows the ring.
    item.disabled && focused && 'shadow-[inset_0_0_0_2px_var(--color-primary)]'
  );
}
