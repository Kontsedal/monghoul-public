import { cn } from '@renderer/utils/cn';
import { cva } from 'class-variance-authority';
import type React from 'react';
import { forwardRef } from 'react';

interface ToolbarButtonProps {
  /** The click. A button that opens a menu reads `event.detail`: 0 is a click from a key. */
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  title?: string;
  /**
   * An accessible name that differs from the `title`, such as user management's Refresh, which
   * announces "Refresh users" or "Refresh roles".
   */
  'aria-label'?: string;
  /** A toggle that is on, such as Builder or a pinned inspector: the thing the user chose. */
  active?: boolean;
  /**
   * A toggle's state for assistive tech. `active` only paints it, so a button that stays on
   * passes this as well. Leave it out for a one-shot action.
   */
  'aria-pressed'?: boolean;
  /**
   * For a button that opens a menu or a popover: whether it is open. It also paints the open
   * look, the hover ground, so pass this rather than `active` for a menu trigger.
   */
  'aria-expanded'?: boolean;
  'aria-haspopup'?: 'menu' | 'dialog';
  disabled?: boolean;
  /**
   * Off, but still in the Tab order: a `disabled` button takes no focus, so nobody hears why it
   * is off. The caller ignores the click and says the reason in `title`.
   */
  'aria-disabled'?: boolean | undefined;
  children: React.ReactNode;
  className?: string;
  'data-testid'?: string;
}

// Colours use the theme tokens bridged in main.css, so the states are CSS variants. `active` is the
// persistent toggled state, not the `active:` press pseudo-class. Hover is off when active or
// disabled. An open menu's trigger takes the hover ground, not the active tint, so an open Export
// does not read as chosen beside the chosen Table tab.
const toolbarButton = cva(
  'shrink-0 flex items-center gap-1 h-6 px-1.5 rounded-md transition-[color,background-color,border-color,transform] duration-200 active:scale-95 leading-none',
  {
    variants: {
      active: { true: '', false: '' },
      open: { true: '', false: '' },
      disabled: {
        true: 'text-disabled cursor-not-allowed',
        false: 'cursor-pointer'
      }
    },
    compoundVariants: [
      {
        active: false,
        open: false,
        disabled: false,
        className: 'text-foreground-tertiary hover:text-foreground hover:bg-hover'
      },
      {
        active: false,
        open: true,
        disabled: false,
        className: 'text-foreground bg-hover'
      },
      {
        active: true,
        disabled: false,
        className: 'text-primary bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)]'
      },
      {
        active: true,
        disabled: true,
        className: 'bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)]'
      }
    ],
    defaultVariants: { active: false, open: false, disabled: false }
  }
);

/**
 * Small toolbar button for the query toolbar and result header.
 *
 * - Rest: tertiary text, transparent ground.
 * - Hover: foreground text, hover ground.
 * - Active (a toggle that is on): primary text, 12% primary ground.
 * - Open (`aria-expanded`): foreground text, hover ground.
 *
 * Not a `Button` variant: `Button` does not forward refs (`dateHelper.view.tsx` anchors a popover
 * to this one), has no persistent toggle state, shows disabled as `opacity-50` (which reads as a
 * rendering bug in a dense toolbar), and carries a spinner, focus ring and centring this does not
 * want. `h-6` and `rounded-md` match the `xs` step of `Input`, `Select` and `Button`, so the row
 * lines up.
 */
export const ToolbarButton = forwardRef<HTMLButtonElement, ToolbarButtonProps>(
  (
    {
      onClick,
      title,
      active = false,
      disabled = false,
      children,
      className,
      'aria-label': ariaLabel,
      'aria-pressed': ariaPressed,
      'aria-expanded': ariaExpanded,
      'aria-haspopup': ariaHaspopup,
      'aria-disabled': ariaDisabled,
      'data-testid': dataTestId
    },
    ref
  ) => {
    return (
      <button
        type="button"
        ref={ref}
        onClick={onClick}
        title={title}
        aria-label={ariaLabel}
        aria-pressed={ariaPressed}
        aria-expanded={ariaExpanded}
        aria-haspopup={ariaHaspopup}
        aria-disabled={ariaDisabled}
        disabled={disabled}
        data-testid={dataTestId}
        className={cn(toolbarButton({ active, open: ariaExpanded === true, disabled }), className)}
      >
        {children}
      </button>
    );
  }
);

ToolbarButton.displayName = 'ToolbarButton';
