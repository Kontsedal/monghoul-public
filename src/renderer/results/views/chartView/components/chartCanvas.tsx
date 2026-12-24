import { ErrorBoundary } from '@renderer/components/errorBoundary';
import { chartOptionForMotion } from '@renderer/results/views/reducedMotion';
import ReactECharts from 'echarts-for-react';
import { memo, type ReactNode, useEffect, useRef } from 'react';

/**
 * An ECharts canvas that fills its box and follows the box's size. The editor's strip grows and
 * shrinks above the chart (More options, a note), so the chart box changes height without a
 * window resize; a `ResizeObserver` on the box redraws the chart at its new size, as
 * `ChartDisplay` does for the saved chart.
 */
export const ChartCanvas = memo(function ChartCanvas({
  option,
  fallback
}: {
  option: unknown;
  /** What the box shows when ECharts fails to draw the option. */
  fallback: ReactNode;
}) {
  const chartRef = useRef<ReactECharts>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    // `auto`, not a bare `resize()`: the canvas keeps the size it measured at its first draw
    // otherwise, and a box that shrank under a strip that grew drew the chart past its bottom.
    const observer = new ResizeObserver(() =>
      chartRef.current?.getEchartsInstance()?.resize({ width: 'auto', height: 'auto' })
    );
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={boxRef}
      className="absolute inset-0 p-2 overflow-hidden"
      data-testid="chart-editor-chart"
    >
      <ErrorBoundary fallback={fallback}>
        <ReactECharts
          ref={chartRef}
          option={chartOptionForMotion(option)}
          notMerge
          style={{ height: '100%', width: '100%' }}
          opts={{ renderer: 'canvas' }}
        />
      </ErrorBoundary>
    </div>
  );
});
