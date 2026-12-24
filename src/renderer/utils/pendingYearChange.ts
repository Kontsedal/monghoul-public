/**
 * The year a date picker's year field just committed, handed from the field to the month-change
 * handler in the same call stack. The field sets it before it calls `onChange`; the handler
 * consumes it in `onMonthChange`. It is here rather than in `components/dayPickerDropdown`, so
 * the date helper's controller imports no presentation module.
 */
let pending: { from: number; to: number } | null = null;

export function setPendingYearChange(change: { from: number; to: number }): void {
  pending = change;
}

export function consumePendingYearChange(): { from: number; to: number } | null {
  const value = pending;
  pending = null;
  return value;
}
