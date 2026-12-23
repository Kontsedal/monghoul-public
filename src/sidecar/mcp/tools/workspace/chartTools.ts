import type { McpServer as MCPServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CHART_TYPE_IDS } from '@shared/chart/chartConfig';
import {
  inexactChartFields,
  type ResultMarks,
  roundedChartNote
} from '@shared/chart/chartExactness';
import { profileResult, type ResultProfile } from '@shared/chart/chartProfile';
import type { ExactTypeMark } from '@shared/types';
import { z } from 'zod';
import type { MCPToolContext } from '../../mcpToolContext';

export function registerChartTools(server: MCPServer, deps: MCPToolContext) {
  const { workspaceModel } = deps;

  server.tool(
    'chart_set',
    "Configure a chart visualization for a query tab's results. The tab must have array data from a previous query execution. Field paths use dot notation into result documents (e.g., '_id', 'total', 'date'). The chart renders in the app's Chart view for that tab. Tip: use tab_set_fullscreen with mode \"tab\" to give the chart maximum screen space.",
    {
      tabId: z.string().describe('Tab ID'),
      chartType: z
        .enum(CHART_TYPE_IDS)
        .describe(
          'Chart type. Use hbar for horizontal bars (Top N, long labels). kpi: one to four big numbers, each value field aggregated over all rows. histogram: the count of rows per bin of the numeric xAxisField. heatmap: a grid of X by yCategoryField, or weekday by hour. boxplot: the spread of one value field per X category'
        ),
      xAxisField: z
        .string()
        .describe(
          'Field path for X axis / category labels. The measure of a histogram. Optional ("") for kpi and boxplot'
        ),
      yAxisField: z.string().optional().describe('Field path for Y axis / values'),
      yAxisFields: z
        .array(z.string())
        .optional()
        .describe('Multiple Y-axis fields for multiple series'),
      aggregation: z
        .enum(['sum', 'count', 'avg', 'min', 'max', 'none'])
        .describe('Aggregation method'),
      title: z.string().optional().describe('Chart title'),
      showLegend: z.boolean().optional().describe('Show legend'),
      showLabels: z.boolean().optional().describe('Show data labels on chart elements'),
      groupByFields: z.array(z.string()).optional().describe('Group by fields for multiple series'),
      dateAggregation: z
        .object({
          field: z.string().describe('Date field path (must match xAxisField)'),
          interval: z
            .enum(['hour', 'day', 'week', 'month', 'quarter', 'year'])
            .describe('Grouping interval')
        })
        .optional()
        .describe('Group date x-axis by time interval'),
      stacked: z.boolean().optional().describe('Use stacked bars/areas'),
      dataLimit: z.number().optional().describe('Limit number of data points (for Top N)'),
      sortBy: z
        .object({ field: z.string(), direction: z.enum(['asc', 'desc']) })
        .optional()
        .describe('Sort by value. Use with dataLimit for Top N charts'),
      dualAxis: z
        .object({
          rightAxisIndices: z
            .array(z.number())
            .describe('0-based indices into yAxisFields to render on the right Y axis')
        })
        .optional()
        .describe('Dual Y-axis: put some series on a right axis (different scale)'),
      showTrendLine: z
        .boolean()
        .optional()
        .describe('Scatter only: draw a linear trend line fitted on the points'),
      stackMode: z
        .enum(['percent'])
        .optional()
        .describe(
          'With stacked on bar, hbar or area: draw the parts of each label as shares of 100%'
        ),
      seriesTypes: z
        .array(z.enum(['bar', 'line']))
        .optional()
        .describe(
          'Bar only: one per yAxisFields entry; line draws that measure as a line over the bars'
        ),
      bins: z
        .number()
        .int()
        .min(2)
        .max(200)
        .optional()
        .describe('Histogram only: the number of bins, 2 to 200; omit to let the chart pick'),
      yCategoryField: z
        .string()
        .optional()
        .describe('Heatmap only: field path whose categories make the Y axis'),
      heatmapMode: z
        .enum(['weekday-hour'])
        .optional()
        .describe('Heatmap only: weekday against hour of the date xAxisField, in local time')
    },
    async (args) => {
      const { tabId, ...chartConfig } = args;

      /*
       * A result that is an object, or a field present in no document, makes a chart view that can
       * only render empty. An assistant cannot see that, so a success answer would make it report
       * a chart it did not make.
       *
       * The data is already in hand, so the checks read the rows and the result profile rather
       * than a query. They sit in the tool and not in `saveChartConfig`: the app's own chart
       * editor picks fields from dropdowns built out of these same documents, so it cannot name a
       * field that is not there.
       */
      const tab = await workspaceModel.getQueryTab(tabId);
      if (!tab) return { content: [{ type: 'text', text: 'Tab not found' }], isError: true };

      const value = tab.result?.value;
      if (value === undefined || tab.result?.executing) {
        return {
          content: [
            {
              type: 'text',
              text: 'That tab has no result yet. Run the query with query_execute first, then chart it.'
            }
          ],
          isError: true
        };
      }
      if (!Array.isArray(value)) {
        return {
          content: [
            {
              type: 'text',
              text: `A chart needs an array of documents; this tab's result is ${value === null ? 'null' : typeof value}. Return the rows themselves — an aggregate or a find — rather than a summary object.`
            }
          ],
          isError: true
        };
      }
      if (value.length === 0) {
        return {
          content: [
            { type: 'text', text: 'That tab returned no documents, so there is nothing to chart.' }
          ],
          isError: true
        };
      }

      // The fields of the result profile, which the chart editor offers too, so the tool takes
      // every field the editor does: a field that first shows in row 60 is a field. The profile
      // reads up to 5,000 rows, the first 2,000 and an even stride of the rest.
      const profile = profileResult(value);
      const known = new Set(profile.fields.map((f) => f.path));
      // A result of more paths than the profile records: a later path is looked up in the rows.
      const isField = (field: string) =>
        known.has(field) || (profile.pathsCapped && value.some((row) => hasPath(row, field)));
      const named = [
        chartConfig.xAxisField,
        chartConfig.yAxisField,
        ...(chartConfig.yAxisFields ?? []),
        ...(chartConfig.groupByFields ?? []),
        chartConfig.yCategoryField,
        chartConfig.dateAggregation?.field
      ].filter((field): field is string => typeof field === 'string' && field !== '');

      const missing = named.filter((field) => !isField(field));
      if (missing.length > 0) {
        return {
          content: [
            {
              type: 'text',
              text: `No document has ${missing.map((f) => `'${f}'`).join(', ')}. Available fields: ${fieldsOf(profile).join(', ') || '(none)'}.`
            }
          ],
          isError: true
        };
      }

      // The chart rule: a field the chart reads that holds a value
      // a double cannot hold exactly is drawn rounded, and the answer names it as the chart view's
      // note does. Every row, because one such value is enough, with the result's exact-type
      // marks for a Long the text shows rounded.
      const inexact = inexactChartFields(
        value,
        chartConfig,
        resultMarks(tab.result?.exactTypes, tab.result?.exactTypesTruncated)
      );
      await workspaceModel.saveChartConfig(tabId, chartConfig);
      const note = inexact.length > 0 ? ` ${roundedChartNote(inexact)}` : '';
      return { content: [{ type: 'text', text: `Chart configuration saved.${note}` }] };
    }
  );
}

/** A stored result's marks by path, for the chart rule. */
function resultMarks(
  marks: readonly ExactTypeMark[] | undefined,
  truncated: boolean | undefined
): ResultMarks {
  const byPath = new Map<string, ExactTypeMark>();
  for (const mark of marks ?? []) byPath.set(JSON.stringify(mark.path.map(String)), mark);
  return {
    markOf: (_doc, index, path) => byPath.get(JSON.stringify([String(index), ...path])),
    truncated: truncated === true
  };
}

/** Dot-path lookup, matching how the chart view reads a field out of a document. */
function hasPath(row: unknown, path: string): boolean {
  let current = row;
  for (const key of path.split('.')) {
    if (current === null || typeof current !== 'object') return false;
    if (!Object.hasOwn(current, key)) return false;
    current = (current as Record<string, unknown>)[key];
  }
  return current !== undefined;
}

/**
 * The top-level fields of the profile, so the error can say what IS there. Nested paths are not
 * listed: the list is a hint for a caller that mistyped, not a schema. `mongodb_schema_analyze`
 * is the tool for that and it reports nesting.
 */
function fieldsOf(profile: ResultProfile): string[] {
  return profile.fields
    .map((f) => f.path)
    .filter((path) => !path.includes('.'))
    .slice(0, 30);
}
