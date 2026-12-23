import { useValue } from '@kontsedal/olas-react';
import type { ProviderChart } from '@renderer/features/sqlQuery/resultArea/providerQuery.chart';
import type { ChartViewApi } from '@renderer/results/views/chartView/chartView.controller';
import { lazy, Suspense } from 'react';

/*
 * The chart of a PostgreSQL draft: MongoDB's chart view, lazy as the
 * MongoDB result viewer loads it, over the documents `providerQuery.chart.ts` makes of the loaded
 * rows.
 */
const ChartView = lazy(() =>
  import('@renderer/results/views/chartView').then((m) => ({
    default: m.ChartView
  }))
);

export function ProviderChartView({ chart, isSmall }: { chart: ProviderChart; isSmall: boolean }) {
  const api = useValue(chart.view.items, { select: (items) => items[0]?.api ?? null });
  const data = useValue(chart.documents);
  const config = useValue(chart.config);
  return (
    <div className="h-full min-h-0" data-testid="result-chart">
      <Suspense fallback={<div className="h-full w-full" />}>
        <ChartView
          api={api as ChartViewApi | null}
          data={data}
          chartConfig={config}
          onConfigSave={chart.saveConfig}
          isSmall={isSmall}
        />
      </Suspense>
    </div>
  );
}
