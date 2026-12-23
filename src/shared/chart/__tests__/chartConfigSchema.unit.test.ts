import { describe, expect, it } from 'bun:test';
import type { McpServer as MCPServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CHART_TYPE_IDS, type ChartType } from '@shared/chart/chartConfig';
import type { MCPToolContext } from '@sidecar/mcp/mcpToolContext';
import { registerChartTools } from '@sidecar/mcp/tools/workspace/chartTools';
import { registerFavoriteTools } from '@sidecar/mcp/tools/workspace/favoriteTools';
import { chartConfigSchema } from '@sidecar/schema/schemas';
import { z } from 'zod';

/**
 * The trend line of a scatter chart survives every schema a chart config crosses. Zod strips a key
 * an object does not name, so `chartConfigSchema` must name `showTrendLine`. Otherwise the advanced
 * wizard's Trend Line box is dropped on save.
 */

const SCATTER = {
  chartType: 'scatter',
  xAxisField: 'height',
  yAxisFields: ['weight'],
  aggregation: 'none',
  showTrendLine: true
} as const;

/** The argument shape of each tool, read from a server that only records registrations. */
function toolShapes(): Map<string, z.ZodRawShape> {
  const shapes = new Map<string, z.ZodRawShape>();
  const server = {
    tool: (name: string, _description: string, shape: z.ZodRawShape) => {
      shapes.set(name, shape);
    }
  } as unknown as MCPServer;
  const deps = {} as MCPToolContext;
  registerChartTools(server, deps);
  registerFavoriteTools(server, deps);
  return shapes;
}

describe('showTrendLine in the chart config schemas', () => {
  it('survives chartConfigSchema, which every tab and favorite save reads', () => {
    expect(chartConfigSchema.parse(SCATTER).showTrendLine).toBe(true);
  });

  it('survives the chart_set arguments', () => {
    const shape = toolShapes().get('chart_set');
    if (!shape) throw new Error('chart_set is not registered');
    const parsed: { showTrendLine?: boolean } = z.object(shape).parse({ tabId: 't1', ...SCATTER });
    expect(parsed.showTrendLine).toBe(true);
  });

  it('survives the favorite_save chart config', () => {
    const shape = toolShapes().get('favorite_save');
    if (!shape) throw new Error('favorite_save is not registered');
    const parsed: { chartConfig?: { showTrendLine?: boolean } } = z.object(shape).parse({
      name: 'Scatter',
      connectionId: 'c1',
      dbName: 'db',
      code: 'db.people.find()',
      chartConfig: SCATTER
    });
    expect(parsed.chartConfig?.showTrendLine).toBe(true);
  });
});

/** The six 2.3.0 chart kinds and their keys survive every schema, and the type lists agree. */
describe('the 2.3.0 chart kinds in the chart config schemas', () => {
  const NEW_KEYS = {
    stackMode: 'percent',
    seriesTypes: ['bar', 'line'],
    bins: 20,
    yCategoryField: 'country',
    heatmapMode: 'weekday-hour'
  } as const;
  const HEATMAP = {
    chartType: 'heatmap',
    xAxisField: 'ts',
    yAxisFields: ['ts'],
    aggregation: 'count',
    ...NEW_KEYS
  } as const;

  it('lists the same chart types in the zod enums as in the TypeScript union', () => {
    type Stored = z.infer<typeof chartConfigSchema>['chartType'];
    const same: [Stored] extends [ChartType]
      ? [ChartType] extends [Stored]
        ? true
        : false
      : false = true;
    expect(same).toBe(true);
    expect(chartConfigSchema.shape.chartType.options).toEqual([...CHART_TYPE_IDS]);
    const shapes = toolShapes();
    const chartSet = z.object(shapes.get('chart_set') ?? {});
    const favorite = z.object(shapes.get('favorite_save') ?? {});
    for (const chartType of CHART_TYPE_IDS) {
      const config = { chartType, xAxisField: 'x', aggregation: 'sum' as const };
      expect(chartConfigSchema.parse(config).chartType).toBe(chartType);
      const set = chartSet.parse({ tabId: 't1', ...config }) as { chartType?: string };
      expect(set.chartType).toBe(chartType);
      const saved = favorite.parse({
        name: 'n',
        connectionId: 'c1',
        dbName: 'db',
        code: 'db.a.find()',
        chartConfig: config
      }) as { chartConfig?: { chartType: string } };
      expect(saved.chartConfig?.chartType).toBe(chartType);
    }
  });

  it('keeps the new keys through chartConfigSchema, chart_set and favorite_save', () => {
    expect(chartConfigSchema.parse(HEATMAP)).toMatchObject(NEW_KEYS);
    const shapes = toolShapes();
    expect(
      z.object(shapes.get('chart_set') ?? {}).parse({ tabId: 't1', ...HEATMAP })
    ).toMatchObject(NEW_KEYS);
    const saved = z.object(shapes.get('favorite_save') ?? {}).parse({
      name: 'n',
      connectionId: 'c1',
      dbName: 'db',
      code: 'db.a.find()',
      chartConfig: HEATMAP
    }) as { chartConfig?: unknown };
    expect(saved.chartConfig).toMatchObject(NEW_KEYS);
  });

  it('refuses a bin count outside 2 to 200 from a tool, and keeps a stored one', () => {
    const chartSet = z.object(toolShapes().get('chart_set') ?? {});
    expect(chartSet.safeParse({ tabId: 't1', ...HEATMAP, bins: 1 }).success).toBe(false);
    expect(chartSet.safeParse({ tabId: 't1', ...HEATMAP, bins: 201 }).success).toBe(false);
    expect(chartConfigSchema.parse({ ...HEATMAP, bins: 500 }).bins).toBe(500);
  });
});
