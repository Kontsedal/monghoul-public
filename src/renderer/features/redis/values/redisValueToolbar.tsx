/**
 * The one row of controls over a value in the inspector: the value's tabs, a JSON path
 * field and the edit buttons on the left, a Copy menu on the right. The value views put their own
 * controls in the slots, so each view keeps its tabs. The row wraps in a narrow panel, and the
 * tabs keep their own width. With both slots empty the row is not drawn.
 */
import type { ReactNode } from 'react';

export function RedisValueToolbar({ left, right }: { left?: ReactNode; right?: ReactNode }) {
  if (!left && !right) return null;
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-1.5 min-w-0"
      data-testid="redis-value-toolbar"
    >
      <div className="flex flex-wrap items-center gap-1.5 min-w-0 flex-1">{left}</div>
      {right ? <div className="flex shrink-0 items-center gap-1.5">{right}</div> : null}
    </div>
  );
}
