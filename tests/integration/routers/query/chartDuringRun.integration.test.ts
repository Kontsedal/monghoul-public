/**
 * A chart saved while a run is in flight.
 *
 * `saveChartConfig`, `setTabExecuting` and `setTabResult` are links of one chain
 * (`updateTabResult`), so a chart saved during a run is not lost when the run's result lands.
 * These cases pin the outcome for each order the three can arrive in, with the writes started
 * together.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { ChartConfig } from '@shared/types';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

const CHART: ChartConfig = { chartType: 'bar', xAxisField: 'status', aggregation: 'count' };
const ROWS = [{ status: 'paid' }, { status: 'open' }];

describe('a chart saved during a run', () => {
  let app: TestApp;
  let tabId: string;

  beforeEach(async () => {
    app = await createTestApp('chart-during-run');
    const connectionId = seedConnection(app, { name: 'conn', uri: 'mongodb://localhost' });
    const tab = await app.caller.tab.addQuery({
      connectionId,
      dbName: 'shop',
      code: 'db.orders.find({})',
      title: 'orders',
      panelId: app.defaultPanelId
    });
    tabId = tab.id;
  });

  afterEach(() => app.cleanup());

  const model = () => app.mcpModels.workspaceModel;
  const resultOf = async () => {
    const tab = await app.caller.tab.get({ id: tabId });
    return tab?.type === 'query' ? tab.result : undefined;
  };

  it('keeps the chart when the run lands after it, the three writes started together', async () => {
    await Promise.all([
      model().setTabExecuting(tabId, 'op-1'),
      model().saveChartConfig(tabId, CHART),
      model().setTabResult(tabId, { value: ROWS as never, executedAt: new Date().toISOString() })
    ]);

    const result = await resultOf();
    expect(result?.chartConfig).toEqual(CHART);
    expect(result?.value).toEqual(ROWS as never);
    expect(result?.executing).toBeFalsy();
  });

  it('keeps the run when the chart lands after it', async () => {
    await model().setTabExecuting(tabId, 'op-1');
    await Promise.all([
      model().setTabResult(tabId, { value: ROWS as never, executedAt: new Date().toISOString() }),
      model().saveChartConfig(tabId, CHART)
    ]);

    const result = await resultOf();
    expect(result?.chartConfig).toEqual(CHART);
    expect(result?.value).toEqual(ROWS as never);
  });

  it('keeps the chart through a second run', async () => {
    await model().setTabResult(tabId, { value: ROWS as never });
    await model().saveChartConfig(tabId, CHART);
    await model().setTabExecuting(tabId, 'op-2');
    await model().setTabResult(tabId, { value: [ROWS[0]] as never });

    const result = await resultOf();
    expect(result?.chartConfig).toEqual(CHART);
    expect(result?.value).toEqual([ROWS[0]] as never);
  });
});
