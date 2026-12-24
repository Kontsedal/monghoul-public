import { CHART_TYPE_IDS } from '@shared/chart/chartConfig';
import type { FieldNode, LayoutNode, WindowBounds } from '@shared/types';
import z from 'zod';

export const layoutNodeSchema: z.ZodType<LayoutNode> = z.lazy(() =>
  z.union([
    z.object({
      type: z.literal('split'),
      direction: z.enum(['horizontal', 'vertical']),
      children: z.array(layoutNodeSchema),
      sizes: z.array(z.number())
    }),
    z.object({
      type: z.literal('panel'),
      panelId: z.string()
    })
  ])
);

export const windowBoundsSchema: z.ZodType<WindowBounds> = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
  isMaximized: z.boolean().optional()
});

export const readPreferenceSchema = z.enum([
  'primary',
  'primaryPreferred',
  'secondary',
  'secondaryPreferred',
  'nearest'
]);

export const collapsedSectionsSchema = z.object({
  favorites: z.boolean(),
  pinned: z.boolean(),
  connections: z.boolean()
});

// Chart config schema
export const chartConfigSchema = z.object({
  chartType: z.enum(CHART_TYPE_IDS),
  xAxisField: z.string(),
  yAxisField: z.string().optional(),
  yAxisFields: z.array(z.string()).optional(),
  aggregation: z.enum(['sum', 'count', 'avg', 'min', 'max', 'none']),
  title: z.string().optional(),
  showLegend: z.boolean().optional(),
  showLabels: z.boolean().optional(),
  groupByFields: z.array(z.string()).optional(),
  dateAggregation: z
    .object({
      field: z.string(),
      interval: z.enum(['hour', 'day', 'week', 'month', 'quarter', 'year'])
    })
    .optional(),
  seriesColors: z.array(z.string()).optional(),
  stacked: z.boolean().optional(),
  dualAxis: z.object({ rightAxisIndices: z.array(z.number()) }).optional(),
  dataLimit: z.number().optional(),
  sortBy: z.object({ field: z.string(), direction: z.enum(['asc', 'desc']) }).optional(),
  showTrendLine: z.boolean().optional(),
  presetId: z.string().optional(),
  stackMode: z.enum(['percent']).optional(),
  seriesTypes: z.array(z.enum(['bar', 'line'])).optional(),
  // Not bounded here: the chart holds a stored count to 2 to 200 when it draws.
  bins: z.number().optional(),
  yCategoryField: z.string().optional(),
  heatmapMode: z.enum(['weekday-hour']).optional()
});

// Tree config schema
export const treeConfigSchema = z.object({
  keyColWidth: z.number().optional()
});

// Preview drawer config schema
export const previewDrawerConfigSchema = z.object({
  open: z.boolean(),
  width: z.number()
});

// Table config schema
export const tableConfigSchema = z.object({
  pinnedColumns: z.array(z.string()).optional(),
  columnOrder: z.array(z.string()).optional(),
  columnWidths: z.record(z.string(), z.number()).optional(),
  sortColumn: z.string().nullable().optional(),
  sortDirection: z.enum(['asc', 'desc']).nullable().optional()
});

// Generate data schemas
const primitiveValueConfigSchema = z.object({
  mode: z.enum(['faker', 'literal', 'list', 'range']),
  fakerCategory: z.string().optional(),
  fakerMethod: z.string().optional(),
  literalValue: z.string().optional(),
  valueList: z.array(z.string()).optional(),
  numberRange: z
    .object({ min: z.number(), max: z.number(), decimals: z.number().optional() })
    .optional()
});

export const fieldNodeSchema: z.ZodType<FieldNode> = z.lazy(() =>
  z.object({
    id: z.string(),
    name: z.string(),
    type: z.enum(['string', 'number', 'boolean', 'date', 'objectId', 'object', 'array']),
    enabled: z.boolean(),
    nullProbability: z.number().min(0).max(100),
    unique: z.boolean().optional(),
    valueConfig: primitiveValueConfigSchema.optional(),
    children: z.array(fieldNodeSchema).optional(),
    arrayConfig: z
      .object({
        minLength: z.number().min(0),
        maxLength: z.number().min(0),
        elementType: z.enum(['string', 'number', 'boolean', 'date', 'objectId', 'object', 'array']),
        elementValueConfig: primitiveValueConfigSchema.optional(),
        elementValueConfigByIndex: z.array(primitiveValueConfigSchema).optional(),
        elementChildren: z.array(fieldNodeSchema).optional(),
        nestedArrayConfig: z.any().optional(),
        closeRing: z.boolean().optional()
      })
      .optional()
  })
);

export const documentConfigSchema = z.object({
  fields: z.array(fieldNodeSchema)
});
