import type React from 'react';

/* `Menu`'s shapes, apart so the row recipe and builders avoid an import cycle. */

export interface MenuItem {
  id: string;
  label: React.ReactNode;
  icon?: React.ReactNode;
  shortcut?: string;
  disabled?: boolean;
  onClick?: (e: React.MouseEvent | KeyboardEvent) => void;
  separator?: boolean;
  danger?: boolean;
  active?: boolean;
  /** One choice of several: a `menuitemradio` with `aria-checked`. Unset on an action. */
  checked?: boolean;
  /**
   * The row is one on-off setting, not a choice of several. With `checked` set, the row is a
   * `menuitemcheckbox` and draws a check mark when it is on, in place of the chosen row's ground.
   */
  checkbox?: boolean;
  /** A choice drawn as a dot in the icon's place, so labels line up with `checkbox` rows. */
  radio?: boolean;
  /** Runs and keeps the menu open, for a setting later rows read. */
  keepOpen?: boolean;
  /** Action button that appears on the right side of the menu item */
  action?: {
    icon: React.ReactNode;
    onClick: (e: React.MouseEvent) => void;
    label?: string;
  };
  /** Submenu items shown on hover */
  children?: MenuItem[];
  /** Debloater feature id — when hidden via the registry, this item is filtered out. */
  featureId?: string;
  /**
   * Why a disabled row is off. A pointer reads it as the row's tooltip and
   * a screen reader as its description, and the arrow keys stop on the row so it can be read.
   */
  disabledReason?: string;
  /** The registered action the row runs (`workspace/providers/providerActions.ts`). */
  actionId?: string;
  /** A short note beside a working row's label, read as its description. */
  hint?: string;
  /** Draw the `hint` under the label, wrapping, so a sentence does not widen the menu. */
  hintBelow?: boolean;
}

export interface MenuSection {
  id: string;
  items: MenuItem[];
  /**
   * A visible group heading, for menus with many groups; without it the `id` is the `aria-label`.
   */
  title?: string;
}

export interface MenuProps {
  /** Flat list of menu items (use this OR sections, not both) */
  items?: MenuItem[];
  /** Grouped menu items with separators between sections */
  sections?: MenuSection[];
  /** Anchor element for dropdown-style menus */
  anchorEl?: HTMLElement | null;
  /** Position for context menu style (cursor position) */
  position?: { x: number; y: number } | null;
  open: boolean;
  onClose: () => void;
  anchorOrigin?: {
    vertical: 'top' | 'bottom';
    horizontal: 'left' | 'right';
  };
  transformOrigin?: {
    vertical: 'top' | 'bottom';
    horizontal: 'left' | 'right';
  };
  className?: string;
  /** Use portal to render menu at the end of body */
  portal?: boolean;
  minWidth?: number;
  /** In pixels; defaults to four fifths of the viewport. */
  maxHeight?: number;
  /** Focus the first item on open and restore on close, for a keyboard-opened menu. */
  focusOnOpen?: boolean;
}
