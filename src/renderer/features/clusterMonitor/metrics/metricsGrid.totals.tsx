import type { MonitorTotal } from '@renderer/features/clusterMonitor/monitorModel';
import { Disclosure } from '@renderer/primitives/layout/disclosure';
import { memo } from 'react';

/**
 * The lifetime totals, folded away, closed by default. They count since server start, barely move
 * within a session, and matter after an incident rather than during one. The adapter names them
 * (MongoDB's five are in `mongodb.monitorAdapter.ts`). `Cursors → Timed out` stays in its card: a
 * rising count is the signal, so it keeps its sparkline.
 */
export const LifetimeTotals = memo(function LifetimeTotals({
  totals
}: {
  totals: readonly MonitorTotal[];
}) {
  return (
    <Disclosure
      summary={`Lifetime totals · ${totals.length}`}
      variant="heading"
      className="rounded-lg border p-3 bg-background-secondary border-border"
      data-testid="monitor-lifetime-totals"
    >
      {/*
        A grid rather than the cards' single column: five figures that never change do not need
        five rows of vertical rhythm, and this is the one place on the screen where density is
        the point.
      */}
      <div className="grid grid-cols-1 @min-[640px]:grid-cols-2 @min-[1024px]:grid-cols-3 gap-x-6 gap-y-1">
        {totals.map((t) => (
          <div key={t.label} className="flex items-baseline justify-between gap-3 min-w-0">
            <span
              className="text-xs truncate"
              style={{ color: 'var(--color-foreground-secondary)' }}
              title={t.tooltip}
            >
              {t.label}
            </span>
            <span
              className="text-xs font-mono tabular-nums whitespace-nowrap"
              style={{ color: 'var(--color-foreground)' }}
            >
              {t.value}
            </span>
          </div>
        ))}
      </div>
    </Disclosure>
  );
});
