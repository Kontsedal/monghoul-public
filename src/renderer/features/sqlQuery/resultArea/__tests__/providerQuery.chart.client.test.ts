import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  createProviderChart,
  draftChartInputs
} from '@renderer/features/sqlQuery/resultArea/providerQuery.chart';
import { createProviderResultViews } from '@renderer/features/sqlQuery/resultArea/providerQuery.resultViews';
import { declaredChartColumnTypes } from '@renderer/results/views/chartView/chartFields';
import { chartRoundingNote } from '@renderer/results/views/chartView/chartRoundingNote';
import { chartViewController } from '@renderer/results/views/chartView/chartView.controller';
import { chartViewParts } from '@renderer/results/views/chartView/chartView.load';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type { SqlColumn, SqlResult } from '@shared/providers/sql/sqlResult';
import type { ChartConfig } from '@shared/types';
import { beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * The chart of a PostgreSQL draft: the chart's member lives while the view is Chart, it reads the
 * result's documents and the saved configuration, and a save goes through `providerTabs.updateView`
 * with MongoDB's tip. The chart's chunk loads once here, so each chart builds its member in the
 * same turn.
 */

beforeAll(async () => {
  await chartViewParts.load();
});

const CONFIG: ChartConfig = { chartType: 'bar', xAxisField: 'region', aggregation: 'count' };

function resultOf(operationId: string, amount: string): SqlResult {
  return {
    version: 1,
    providerId: 'postgresql',
    operationId,
    requestDigest: 'd',
    status: 'success',
    executedAt: 'x',
    executionTimeMs: 1,
    connectionTimeMs: 1,
    resultLimit: 1000,
    statementClass: 'read',
    payload: {
      kind: 'tabular',
      columns: [
        {
          id: 'c0',
          ordinal: 0,
          name: 'region',
          typeOid: 25,
          typeName: 'text',
          format: 'postgres-text',
          category: 'text'
        },
        {
          id: 'c1',
          ordinal: 1,
          name: 'amount',
          typeOid: 1700,
          typeName: 'numeric',
          format: 'postgres-text',
          category: 'decimal'
        }
      ],
      rows: [['north', amount]],
      completeness: {
        rowsComplete: true,
        valuesComplete: true,
        reason: 'complete',
        continuation: null,
        rerunRequired: false
      }
    }
  };
}

function setup(
  updateView: (input: unknown) => Promise<unknown> = async () => undefined,
  /** The features the Interface settings hide. */
  hidden: readonly string[] = []
) {
  const record = signal({ view: 'table', chart: CONFIG } as unknown as ProviderQueryTab);
  const result = signal<SqlResult | null>(resultOf('op-1', '12.50'));
  const tips = { show: vi.fn() };
  const toast = { success: vi.fn(), error: vi.fn() };
  const host = defineController((ctx) => {
    const { shownView } = createProviderResultViews(ctx, record);
    return createProviderChart(ctx, { ...draftChartInputs(ctx, 't1', record, shownView), result });
  });
  const features = { isVisible: (id: string) => !hidden.includes(id) };
  const c = createTestController(host, {
    deps: {
      trpc: { providerTabs: { updateView: { mutate: updateView } } },
      tips,
      toast,
      features
    } as never,
    props: undefined as never
  });
  return { ...c.api, record, result, tips, toast };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the draft chart', () => {
  it('the member lives only while the view is Chart, seeded with the documents and config', () => {
    const chart = setup();
    expect(chart.view.items.peek()).toHaveLength(0);
    chart.record.set({ ...chart.record.peek()!, view: 'chart' });
    const [member] = chart.view.items.peek();
    expect(member?.api.dataArray.peek()).toEqual([
      { region: 'north', amount: { $numberDecimal: '12.50' } }
    ]);
    expect(member?.api.localConfig.peek()).toEqual(CONFIG);
    chart.record.set({ ...chart.record.peek()!, view: 'raw' });
    expect(chart.view.items.peek()).toHaveLength(0);
  });

  it('a stored Chart that the Interface settings hide keeps no member', () => {
    const chart = setup(undefined, ['result.view.chart']);
    chart.record.set({ ...chart.record.peek()!, view: 'chart' });
    // The result shows the grid, the first view left on, so the chart's controller is not built.
    expect(chart.view.items.peek()).toHaveLength(0);
  });

  it("a new result makes new documents, marked as SQL for the note's words", () => {
    const chart = setup();
    const first = chart.documents.peek();
    chart.result.set(resultOf('op-2', '1'));
    expect(chart.documents.peek()).not.toBe(first);
    expect(
      chartRoundingNote(chart.documents.peek(), {
        ...CONFIG,
        yAxisField: 'amount',
        aggregation: 'sum'
      })
    ).toContain('numeric values');
    chart.result.set(null);
    expect(chart.documents.peek()).toEqual([]);
  });

  it('a RETURNING write charts its loaded rows; a command-only write has none', () => {
    const chart = setup();
    const write = {
      ...resultOf('op-w', '7'),
      statementClass: 'dml' as const,
      command: 'UPDATE',
      affectedRows: '1',
      writeOutcome: 'committed' as const
    };
    chart.result.set(write);
    expect(chart.documents.peek()).toEqual([{ region: 'north', amount: { $numberDecimal: '7' } }]);
    chart.result.set({
      ...write,
      payload: { kind: 'command', command: 'UPDATE', affectedRows: '1' }
    });
    expect(chart.documents.peek()).toEqual([]);
  });

  it("a save writes the draft's chart, then shows MongoDB's tip; a refusal is a toast", async () => {
    const calls: unknown[] = [];
    const saved = setup(async (input) => calls.push(input));
    saved.saveConfig(CONFIG);
    await flush();
    expect(calls).toEqual([{ tabId: 't1', patch: { chart: CONFIG } }]);
    expect(saved.tips.show).toHaveBeenCalledWith('chart-created');
    const refused = setup(async () => {
      throw new Error('The tab is gone');
    });
    refused.saveConfig(CONFIG);
    await flush();
    expect(refused.tips.show).not.toHaveBeenCalled();
    expect(refused.toast.error).toHaveBeenCalledWith('Could not save the chart', {
      detail: 'The tab is gone'
    });
  });
});

describe('the column types of a SQL result (2.3.0 chart rework)', () => {
  const column = (ordinal: number, name: string, category: SqlColumn['category']): SqlColumn => ({
    id: `c${ordinal}`,
    ordinal,
    name,
    typeOid: 0,
    typeName: category,
    format: 'postgres-text',
    category
  });
  /** A text column of digits, a timestamp column and a count. */
  const typed = (): SqlResult => {
    const base = resultOf('op-t', '1');
    return {
      ...base,
      payload: {
        ...(base.payload as Extract<SqlResult['payload'], { kind: 'tabular' }>),
        columns: [
          column(0, 'code', 'text'),
          column(1, 'at', 'timestamp'),
          column(2, 'n', 'integer')
        ],
        rows: [
          ['123', '2026-10-01 10:00:00+00', '4'],
          ['456', '2026-10-02 11:00:00+00', '5'],
          ['789', '2026-10-03 12:00:00+00', '6']
        ]
      }
    };
  };

  function fieldsOf(documents: Record<string, unknown>[]) {
    const c = createTestController(chartViewController, {
      deps: {},
      props: { data: documents, chartConfig: undefined }
    });
    const fields = new Map(c.api.fields.peek().map((f) => [f.path, f]));
    const kinds = c.api.fieldKinds.peek();
    c.dispose();
    return { fields, kinds };
  }

  it('keeps a text column of digits as text and reads a timestamp column as dates', () => {
    const chart = setup();
    chart.result.set(typed());
    const documents = chart.documents.peek();
    expect(declaredChartColumnTypes(documents)).toEqual({
      code: 'string',
      at: 'date',
      n: 'number'
    });
    const { fields, kinds } = fieldsOf(documents);
    expect(fields.get('code')?.type).toBe('categorical');
    expect(fields.get('at')?.type).toBe('date');
    expect(fields.get('at')?.stats?.dateRange?.[0]?.toISOString()).toBe('2026-10-01T10:00:00.000Z');
    expect(fields.get('n')?.type).toBe('numeric');
    expect(kinds.size).toBe(0);
  });

  it("declares no type for a caller's own documents, so the profile reads the values", () => {
    const host = defineController((ctx) =>
      createProviderChart(ctx, {
        result: signal<SqlResult | null>(typed()),
        active: signal(false),
        config: signal(undefined),
        persist: async () => undefined,
        documents: () => [{ code: '123' }, { code: '456' }]
      })
    );
    const c = createTestController(host, { deps: {} as never, props: undefined as never });
    const documents = c.api.documents.peek();
    expect(declaredChartColumnTypes(documents)).toBeUndefined();
    expect(fieldsOf(documents).kinds.get('code')).toEqual({ numericText: true });
    c.dispose();
  });
});
