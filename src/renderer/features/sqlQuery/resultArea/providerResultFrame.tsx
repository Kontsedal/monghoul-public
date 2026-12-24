import { useValue } from '@kontsedal/olas-react';
import type { ProviderGrid } from '@renderer/features/sqlQuery/grid/providerQuery.grid';
import { usePlatformInsets } from '@renderer/hooks/usePlatformInsets';
import { ResultRunning, ResultStateFrame } from '@renderer/results/components/resultFrame';
import { type ReactNode, useEffect, useState } from 'react';

/*
 * The frame of a result state with no rows in fullscreen, a badge of the result header, and the
 * spinner of a run. A Redis
 * console's result uses them too, so the frame takes the grid, not the draft.
 */

/** `ResultStateFrame` over a grid's fullscreen signal: a SQL or a Redis result's state. */
export function StateFrame({
  grid,
  tabFullscreenTarget,
  children
}: {
  grid: Pick<ProviderGrid, 'fullscreen' | 'setFullscreen'>;
  tabFullscreenTarget: HTMLElement | null;
  children: ReactNode;
}) {
  const fullscreen = useValue(grid.fullscreen);
  const { needsTitleBarTopPadding } = usePlatformInsets();
  return (
    <ResultStateFrame
      fullscreen={fullscreen}
      onExit={() => grid.setFullscreen(null)}
      tabFullscreenTarget={tabFullscreenTarget}
      needsTitleBarTopPadding={needsTitleBarTopPadding}
    >
      {children}
    </ResultStateFrame>
  );
}

/** MongoDB's spinner with the elapsed seconds, and a detail line. */
export function Running({
  startedAt,
  detail
}: {
  startedAt: string | undefined;
  detail: string | null;
}) {
  return <ResultRunning elapsed={useElapsed(startedAt)} detail={detail} />;
}

/** Seconds since `startedAt` with one decimal, ticking every 100 ms; `null` with no start. */
function useElapsed(startedAt: string | undefined): string | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (startedAt === undefined) return;
    const timer = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(timer);
  }, [startedAt]);
  if (startedAt === undefined) return null;
  const started = Date.parse(startedAt);
  if (Number.isNaN(started)) return null;
  return (Math.max(0, now - started) / 1000).toFixed(1);
}

/** A badge in the header, as MongoDB's `capped` one: a warning, or a plain fact. */
export function Badge({
  children,
  warn = false,
  title,
  'data-testid': testId
}: {
  children: ReactNode;
  warn?: boolean;
  title?: string;
  'data-testid'?: string;
}) {
  return (
    // A badge wider than the stats row truncates, with its text as the tooltip.
    <span
      className="max-w-full truncate whitespace-nowrap font-medium px-1.5 py-0.5 rounded-full text-10"
      style={
        warn
          ? {
              backgroundColor: 'color-mix(in srgb, var(--color-warning) 15%, transparent)',
              color: 'var(--color-warning)'
            }
          : {
              backgroundColor: 'var(--color-background-tertiary)',
              color: 'var(--color-foreground-secondary)'
            }
      }
      title={title ?? (typeof children === 'string' ? children : undefined)}
      data-testid={testId}
    >
      {children}
    </span>
  );
}
