import type { ReactNode } from 'react';

/**
 * One band over a SQL result: the grid draft's count and actions, an apply's
 * outcome, an edit snapshot that ended, a script that did not succeed. Every band has one height,
 * one type size and `2xs` buttons (`tint` for its main action), so a result with two bands reads as one surface. The message is
 * on the left in its tone's color; the actions sit on the right.
 */

/** A band's message color: plain, a warning, an error, or a success. */
export type StripTone = 'plain' | 'warning' | 'error' | 'success';

const TONE_COLOR: Record<StripTone, string> = {
  plain: 'var(--color-foreground-secondary)',
  warning: 'var(--color-warning)',
  error: 'var(--color-error)',
  success: 'var(--color-success)'
};

export function ResultStrip({
  tone = 'plain',
  role = 'status',
  actions,
  children,
  'data-testid': testId
}: {
  tone?: StripTone;
  /** `alert` for a failure the user must act on; `status` for the rest. */
  role?: 'status' | 'alert';
  /** The buttons on the right. */
  actions?: ReactNode;
  children: ReactNode;
  'data-testid'?: string;
}) {
  return (
    <div
      className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-h-7 px-3 py-1 border-b text-10 shrink-0"
      style={{ borderColor: 'var(--color-border)', color: 'var(--color-foreground-secondary)' }}
      role={role}
      data-testid={testId}
    >
      <span
        className="min-w-0 flex flex-wrap items-center gap-x-2 gap-y-0.5"
        style={{ color: TONE_COLOR[tone] }}
      >
        {children}
      </span>
      {/* The actions wrap among themselves at a narrow width (280px holds four buttons in two
          rows), so no button runs past the panel's edge. */}
      {actions && (
        <span className="ml-auto flex flex-wrap items-center justify-end gap-1 min-w-0">
          {actions}
        </span>
      )}
    </div>
  );
}
