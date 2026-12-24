import type React from 'react';
import { PLAN_ROLES_OFF, PLAN_ROLES_SELECTED } from './planTones';

/**
 * The styles of a plan row by its state. A row sets its text tokens from the
 * theme's own values, which the plan section keeps as `--plan-fg`, `--plan-fg-2` and `--plan-fg-3`,
 * never from the tokens the same row sets. A selected row replaces the path's text; it does not
 * refer to it. A row that set `--color-foreground` from the secondary token and the secondary
 * token from `--color-foreground` would make a cycle, which makes both invalid.
 */

/**
 * A row the filter does not match: the muted text for both text tokens, a lighter
 * share bar and a muted finding mark, which the share bar and the mark read.
 */
const DIMMED_TEXT = {
  ...PLAN_ROLES_OFF,
  '--color-foreground': 'var(--plan-fg-3)',
  '--color-foreground-secondary': 'var(--plan-fg-3)',
  '--plan-bar': 'color-mix(in srgb, var(--plan-fg-3) 45%, transparent)',
  '--plan-mark': 'var(--plan-fg-3)'
} as React.CSSProperties;

/** A row on the path to a match: the secondary text, weaker than the match. */
const PATH_TEXT = {
  ...PLAN_ROLES_OFF,
  '--color-foreground': 'var(--plan-fg-2)'
} as React.CSSProperties;

/**
 * A selected row: its ground, and secondary text that keeps 4.5:1 on it in both themes. Its tones
 * move toward the text colour (`PLAN_ROLES_SELECTED`).
 */
const SELECTED_ROW = {
  ...PLAN_ROLES_SELECTED,
  backgroundColor: 'var(--color-selection)',
  '--color-foreground-secondary': 'color-mix(in srgb, var(--plan-fg) 60%, var(--plan-fg-3))'
} as React.CSSProperties;

/** A selected row the filter does not match keeps the muted text on the selection ground. */
const SELECTED_DIMMED = {
  backgroundColor: 'var(--color-selection)'
} as React.CSSProperties;

/** The state of a row that its style follows. */
export interface PlanRowState {
  dimmed: boolean;
  /** On a match's path: a filter is on, and the row neither matches nor is dimmed. */
  path: boolean;
  match: boolean;
  selected: boolean;
  /**
   * A compare is on and the row's numbers did not change past the threshold, or the step is gone:
   * the row is quieter than a row that changed.
   */
  quiet?: boolean;
}

/** The custom properties and the ground of a row, by its state. */
export function rowStyleOf(state: PlanRowState): React.CSSProperties {
  if (state.dimmed) {
    return { ...DIMMED_TEXT, ...(state.selected ? SELECTED_DIMMED : {}) };
  }
  return {
    ...((state.path || state.quiet) && !state.selected ? PATH_TEXT : {}),
    ...(state.selected ? SELECTED_ROW : {})
  };
}
