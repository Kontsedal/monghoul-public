import type {
  ClusterMonitorTab,
  DatabaseMapTab,
  JSONViewerTab,
  MarkdownTab,
  ProviderQueryTab,
  QueryTab,
  RedisTab,
  ResultFullscreenMode,
  ResultViewType,
  UserManagementTab
} from '@shared/types';
import z from 'zod';
import { logger } from '../../platform/logger';
import {
  previewDrawerConfigSchema,
  readPreferenceSchema,
  tableConfigSchema,
  treeConfigSchema
} from '../../schema/schemas';
import type { ProviderTabFields } from './providerTabData';
import type { RedisTabFields } from './redisTabData';

/**
 * Decodes the `tabs.data` column. Each field has a `.catch()`, so a bad value falls back to its
 * default instead of making the workspace unloadable, and the loss is logged. `z.object` strips
 * undeclared keys; `TabDataParity` makes the typecheck fail for a missing field.
 */

export const RESULT_VIEW_TYPES = [
  'tree',
  'table',
  'raw',
  'visual',
  'advanced_explain',
  'chart'
] as const satisfies readonly ResultViewType[];

const FULLSCREEN_MODES = ['tab', 'window'] as const satisfies readonly ResultFullscreenMode[];

const builderStageSchema = z.object({
  id: z.string(),
  operator: z.string(),
  body: z.string(),
  enabled: z.boolean(),
  collapsed: z.boolean()
});

/** `''` for a missing id: a query tab exists before a connection is picked. */
const requiredId = z.string().catch('');

/** Written only at MCP creation and never updated, so it can be trusted; not in `dataFields`. */
const originSchema = z.enum(['user', 'mcp']).optional().catch(undefined);

const queryDataSchema = z.object({
  connectionId: requiredId,
  dbName: requiredId,
  code: z.string().catch(''),
  // The code's revision. A row written before it reads 0.
  codeRevision: z.number().int().nonnegative().catch(0),
  readPreference: readPreferenceSchema.optional().catch(undefined),
  viewType: z.enum(RESULT_VIEW_TYPES).optional().catch(undefined),
  pinnedColumns: z.array(z.string()).optional().catch(undefined),
  tableConfig: tableConfigSchema.optional().catch(undefined),
  treeConfig: treeConfigSchema.optional().catch(undefined),
  previewDrawer: previewDrawerConfigSchema.optional().catch(undefined),
  editorSplitSize: z.number().optional().catch(undefined),
  resultFullscreen: z.enum(FULLSCREEN_MODES).optional().catch(undefined),
  editorMode: z.enum(['code', 'builder']).optional().catch(undefined),
  builderStages: z.array(builderStageSchema).optional().catch(undefined),
  builderCollectionName: z.string().optional().catch(undefined),
  pageSize: z.number().optional().catch(undefined),
  // A cap of zero or less would return nothing, so it falls back to the default.
  mcpResultLimit: z.number().positive().optional().catch(undefined),
  origin: originSchema
});

const markdownDataSchema = z.object({
  content: z.string().catch(''),
  sourceLabel: z.string().optional().catch(undefined),
  origin: originSchema
});

const jsonViewerDataSchema = z.object({
  content: z.string().catch(''),
  language: z.string().optional().catch(undefined)
});

const clusterMonitorDataSchema = z.object({
  connectionId: requiredId,
  /** 5000 is the interval a monitor tab opens with when nothing is persisted. */
  pollIntervalMs: z.number().catch(5000)
});

const userManagementDataSchema = z.object({
  connectionId: requiredId
});

const databaseMapDataSchema = z.object({
  connectionId: requiredId,
  dbName: requiredId,
  selectedCollection: z.string().optional().catch(undefined),
  origin: originSchema
});

const SCHEMAS = {
  query: queryDataSchema,
  markdown: markdownDataSchema,
  'json-viewer': jsonViewerDataSchema,
  'cluster-monitor': clusterMonitorDataSchema,
  'user-management': userManagementDataSchema,
  'database-map': databaseMapDataSchema
};

export type TabRowType = keyof typeof SCHEMAS;
export type TabDataFor<T extends TabRowType> = z.infer<(typeof SCHEMAS)[T]>;

/** The keys the `.catch()`es changed, for the log line. */
function droppedKeys(raw: Record<string, unknown>, decoded: Record<string, unknown>): string[] {
  return Object.keys(raw).filter((key) => {
    if (!(key in decoded)) return false;
    const before = raw[key];
    const after = decoded[key];
    if (before === after) return false;
    // Nested objects differ by reference, so compare by value.
    return JSON.stringify(before) !== JSON.stringify(after);
  });
}

/** `raw` is `null` for a row older than the column, and in principle anything. */
export function decodeTabData<T extends TabRowType>(
  type: T,
  raw: unknown,
  tabId: string
): TabDataFor<T> {
  const source: Record<string, unknown> =
    raw !== null && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  // The one cast: a generic key widens the parse result to the union.
  const decoded = SCHEMAS[type].parse(source) as TabDataFor<T>;

  const dropped = droppedKeys(source, decoded as Record<string, unknown>);
  if (dropped.length > 0) {
    logger.warn(
      { tabId, tabType: type, fields: dropped },
      'Tab row held values that do not match its type; those fields fell back to their defaults'
    );
  }

  return decoded;
}

/**
 * A newer version's query row: its code if a string, no connection, so nothing runs. Never
 * rewritten.
 */
export function unavailableQueryData(
  raw: unknown
): TabDataFor<'query'> & { payloadUnavailable: true } {
  const code = (raw as { code?: unknown } | null)?.code;
  return {
    connectionId: '',
    dbName: '',
    // Otherwise the stored payload as JSON, so Copy query still works.
    code: typeof code === 'string' ? code : JSON.stringify(raw ?? null, null, 2),
    codeRevision: 0,
    payloadUnavailable: true
  };
}

/** An unknown kind reads as a JSON viewer of its payload. */
export function unknownKindData(raw: unknown): TabDataFor<'json-viewer'> {
  return { content: JSON.stringify(raw ?? null, null, 2), language: 'json' };
}

/** `Tab` keys outside the `data` column. */
type RowLevelKeys =
  | 'providerId'
  | 'payloadUnavailable'
  | 'unavailable'
  | 'id'
  | 'type'
  | 'title'
  | 'panelId'
  | 'windowId'
  | 'order'
  | 'active'
  | 'result'
  | 'favoriteId';

/** Fails to instantiate — and so fails `typecheck` — unless `T` is `never`. */
type NoneMissing<T extends never> = T;

/**
 * Every `Tab` field stored in `data` must be declared above, or `z.object` strips it on read.
 *
 * @public — exported so that `noUnusedLocals` keeps this compile-time check; nothing imports it.
 */
export type TabDataParity = [
  NoneMissing<Exclude<Exclude<keyof QueryTab, RowLevelKeys>, keyof TabDataFor<'query'>>>,
  NoneMissing<Exclude<Exclude<keyof MarkdownTab, RowLevelKeys>, keyof TabDataFor<'markdown'>>>,
  NoneMissing<Exclude<Exclude<keyof JSONViewerTab, RowLevelKeys>, keyof TabDataFor<'json-viewer'>>>,
  NoneMissing<
    Exclude<Exclude<keyof ClusterMonitorTab, RowLevelKeys>, keyof TabDataFor<'cluster-monitor'>>
  >,
  NoneMissing<
    Exclude<Exclude<keyof UserManagementTab, RowLevelKeys>, keyof TabDataFor<'user-management'>>
  >,
  NoneMissing<
    Exclude<Exclude<keyof DatabaseMapTab, RowLevelKeys>, keyof TabDataFor<'database-map'>>
  >,
  // The provider tab's decoder is `providerTabData.ts`.
  NoneMissing<Exclude<Exclude<keyof ProviderQueryTab, RowLevelKeys>, keyof ProviderTabFields>>,
  // The Redis tab's decoder is `redisTabData.ts`.
  NoneMissing<Exclude<Exclude<keyof RedisTab, RowLevelKeys>, keyof RedisTabFields>>
];
