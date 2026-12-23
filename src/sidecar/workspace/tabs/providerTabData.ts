/**
 * A provider tab's `tabs.data` row: the decoder, the row a new tab writes, and the request and view
 * writes. The decoder needs the payload's version, provider, connection, a request that passes the
 * strict schema and a revision; without one the tab is `unavailable` and its stored source stays
 * readable. View state falls back field by field, as `tabRowDecoder.ts` does. A write changes only
 * its own keys, so a field a newer build added survives.
 */

import {
  PROVIDER_TAB_PAGE_SIZE,
  PROVIDER_TAB_RESULT_LIMIT,
  type ProviderEditorState,
  type ProviderPreviewDrawer,
  type ProviderQueryTab,
  type ProviderRequestSave,
  type ProviderResultView,
  type ProviderTableState,
  type ProviderTabUnavailable
} from '@shared/providers/providerTab';
import { SQL_RESULT_CAP } from '@shared/providers/sql/sqlLimits';
import {
  DEFAULT_SQL_PROVIDER_ID,
  isSqlProviderId,
  type SqlProviderId,
  type SqlRequest
} from '@shared/providers/sql/sqlRequest';
import type { ChartConfig } from '@shared/types';
import z from 'zod';
import { jsonDepth, STORED_TAB_DEPTH, sameJson } from '../../platform/jsonValues';
import { logger } from '../../platform/logger';
import { clickhouseLocatorSchema } from '../../providers/clickhouse/catalog/clickhouseLocator';
import { postgresqlLocatorSchema } from '../../providers/postgresql/contract/postgresqlLocator';
import { sqlRequestSchemaFor } from '../../providers/sql/run/sqlRequestSchema';
import { sqliteLocatorSchema } from '../../providers/sqlite/catalog/sqliteLocator';
import { chartConfigSchema } from '../../schema/schemas';

const PROVIDER_TAB_VERSION = 1;

/** The keys a provider tab keeps in `data`: everything but the row columns and the base fields. */
export type ProviderTabFields = Omit<
  ProviderQueryTab,
  'id' | 'type' | 'title' | 'panelId' | 'windowId' | 'order' | 'active' | 'favoriteId'
>;

export const RELATION_KINDS = ['table', 'view', 'materialized-view', 'foreign-table'] as const;

/**
 * A Browse source by the strict locator schemas: a PostgreSQL relation, a ClickHouse object
 * or a SQLite table or view.
 */
export const relationLocatorSchema = z.union([
  postgresqlLocatorSchema.refine(
    (locator) => (RELATION_KINDS as readonly string[]).includes(locator.kind),
    'must be a table, a view, a materialized view or a foreign table'
  ),
  clickhouseLocatorSchema.refine(
    (locator) => locator.kind !== 'database',
    'must be a table, a view, a materialized view or a dictionary'
  ),
  sqliteLocatorSchema.refine(
    (locator) => locator.kind === 'table' || locator.kind === 'view',
    'must be a table or a view'
  )
]) as unknown as z.ZodType<NonNullable<ProviderTabFields['originResource']>>;

/** The most columns a table state names: a result has at most 1600 (PostgreSQL's limit). */
const TABLE_STATE_COLUMNS = 1600;

/**
 * What the view route takes: strict, and bounded as the MongoDB tab's page size is.
 */
export const tableStateSchema: z.ZodType<ProviderTableState> = z.strictObject({
  columnOrder: z.array(z.string()).max(TABLE_STATE_COLUMNS),
  columnWidths: z
    .record(z.string(), z.number().positive())
    .refine((widths) => Object.keys(widths).length <= TABLE_STATE_COLUMNS, 'too many columns'),
  pinnedColumns: z.array(z.string()).max(TABLE_STATE_COLUMNS),
  pageSize: z.number().int().min(1).max(10000),
  // The columns the state belongs to.
  columnSignature: z
    .string()
    .regex(/^[0-9a-f]{16}$/)
    .optional()
});

export const editorStateSchema: z.ZodType<ProviderEditorState> = z.strictObject({
  selectionStart: z.number().int().nonnegative(),
  selectionEnd: z.number().int().nonnegative(),
  scrollTop: z.number().nonnegative()
});

/** The editor's share of the tab in percent, as `tab.setEditorSplitSize` takes it. */
export const editorSplitSizeSchema = z.number().min(0).max(100);

/** The preview drawer's state, bounded as the MongoDB tab's `tab.setPreviewDrawer` is. */
export const previewDrawerSchema: z.ZodType<ProviderPreviewDrawer> = z.strictObject({
  open: z.boolean(),
  width: z.number().min(100).max(4000)
});

export function defaultTableState(): ProviderTableState {
  return { columnOrder: [], columnWidths: {}, pinnedColumns: [], pageSize: PROVIDER_TAB_PAGE_SIZE };
}

/** Each view field falls back alone: UI-only settings may fall back. */
const viewFieldsSchema = z.object({
  originResource: relationLocatorSchema.optional().catch(undefined),
  origin: z.enum(['user', 'mcp']).optional().catch(undefined),
  // The route's bounds, so a stored cap is one a run can send.
  resultLimit: z
    .number()
    .int()
    .min(SQL_RESULT_CAP.min)
    .max(SQL_RESULT_CAP.max)
    .catch(PROVIDER_TAB_RESULT_LIMIT),
  view: z.enum(['table', 'raw', 'chart']).catch('table'),
  // The chart's configuration; a bad one reads as none.
  chart: chartConfigSchema.optional().catch(undefined),
  table: z
    .object({
      columnOrder: z.array(z.string()).catch([]),
      columnWidths: z.record(z.string(), z.number().positive()).catch({}),
      pinnedColumns: z.array(z.string()).catch([]),
      pageSize: z.number().int().positive().catch(PROVIDER_TAB_PAGE_SIZE),
      // The columns the state belongs to; a bad key reads as none.
      columnSignature: z
        .string()
        .regex(/^[0-9a-f]{16}$/)
        .optional()
        .catch(undefined)
    })
    .catch(defaultTableState()),
  editorState: editorStateSchema.optional().catch(undefined),
  resultFullscreen: z.enum(['tab', 'window']).optional().catch(undefined),
  // The dragged editor height and the preview drawer; a bad one reads as none.
  editorSplitSize: editorSplitSizeSchema.optional().catch(undefined),
  previewDrawer: previewDrawerSchema.optional().catch(undefined),
  // The run in flight; `providerTabRuns.ts` writes it.
  execution: z
    .strictObject({
      operationId: z.string().min(1),
      startedAt: z.string().datetime(),
      requestRevision: z.number().int().positive().optional(),
      script: z.enum(['read', 'write']).optional()
    })
    .optional()
    .catch(undefined)
});

export function objectOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Why the stored payload cannot be read, or null when it can. */
function unavailableReason(data: Record<string, unknown> | null): ProviderTabUnavailable | null {
  if (data?.['version'] !== PROVIDER_TAB_VERSION) return 'version';
  const request = objectOf(data['request']);
  // The engine's own request schema: a SQL engine this build does not know is
  // `provider`, and so is a request of another engine than the tab's.
  const schema = sqlRequestSchemaFor(data['providerId']);
  if (!schema) return 'provider';
  if (request && request['providerId'] !== data['providerId']) return 'provider';
  const connectionId = data['connectionId'];
  if (typeof connectionId !== 'string' || connectionId === '') return 'request';
  if (!schema.safeParse(request).success) return 'request';
  const revision = data['requestRevision'];
  if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 1) return 'request';
  return null;
}

/**
 * An unreadable payload: its SQL text when the stored request holds a string, else the stored
 * payload as JSON, so Copy still gives the source (as `unavailableQueryData`).
 */
function unavailableFields(raw: unknown, reason: ProviderTabUnavailable): ProviderTabFields {
  const data = objectOf(raw);
  const text = objectOf(data?.['request'])?.['text'];
  const connectionId = data?.['connectionId'];
  // The stored engine when it is a SQL engine's; else PostgreSQL's, the first SQL engine.
  const stored = data?.['providerId'];
  const providerId = isSqlProviderId(typeof stored === 'string' ? stored : undefined)
    ? (stored as SqlProviderId)
    : DEFAULT_SQL_PROVIDER_ID;
  return {
    connectionId: typeof connectionId === 'string' ? connectionId : '',
    providerId,
    request: {
      version: 1,
      providerId,
      kind: 'sql',
      database: '',
      schema: null,
      text: typeof text === 'string' ? text : JSON.stringify(raw ?? null, null, 2),
      parameters: []
    },
    requestRevision: 0,
    resultLimit: PROVIDER_TAB_RESULT_LIMIT,
    view: 'table',
    table: defaultTableState(),
    unavailable: reason
  };
}

/** Decode one provider tab row's `data`. The row itself is never rewritten here. */
export function decodeProviderTabData(raw: unknown, tabId: string): ProviderTabFields {
  // A row past the bound is unavailable before any reader recurses into it.
  if (jsonDepth(raw, STORED_TAB_DEPTH) > STORED_TAB_DEPTH) {
    logger.warn({ tabId }, 'A provider tab row nests too deep to read; it shows as unavailable');
    return unavailableFields(
      { request: { text: 'The stored tab nests too deep to show.' } },
      'request'
    );
  }
  const data = objectOf(raw);
  const reason = unavailableReason(data);
  if (reason !== null || data === null) {
    logger.warn({ tabId, reason }, 'A provider tab row cannot be read; it shows as unavailable');
    return unavailableFields(raw, reason ?? 'version');
  }
  const view = viewFieldsSchema.parse(data);
  const dropped = [
    'originResource',
    'origin',
    'resultLimit',
    'view',
    'chart',
    'table',
    'editorState',
    'resultFullscreen',
    'editorSplitSize',
    'previewDrawer',
    'execution'
  ].filter(
    // Key order is no change.
    (key) => key in data && !sameJson(data[key], (view as Record<string, unknown>)[key])
  );
  if (dropped.length > 0) {
    logger.warn(
      { tabId, tabType: 'provider-query', fields: dropped },
      'Tab row held values that do not match its type; those fields fell back to their defaults'
    );
  }
  return {
    connectionId: data['connectionId'] as string,
    providerId: data['providerId'] as SqlProviderId,
    request: (sqlRequestSchemaFor(data['providerId']) as z.ZodType<SqlRequest>).parse(
      data['request']
    ),
    requestRevision: data['requestRevision'] as number,
    ...(view.originResource ? { originResource: view.originResource } : {}),
    ...(view.origin ? { origin: view.origin } : {}),
    resultLimit: view.resultLimit,
    view: view.view,
    table: view.table,
    ...(view.chart ? { chart: view.chart } : {}),
    ...(view.editorState ? { editorState: view.editorState } : {}),
    ...(view.resultFullscreen ? { resultFullscreen: view.resultFullscreen } : {}),
    ...(view.editorSplitSize !== undefined ? { editorSplitSize: view.editorSplitSize } : {}),
    ...(view.previewDrawer ? { previewDrawer: view.previewDrawer } : {}),
    ...(view.execution ? { execution: view.execution } : {})
  };
}

/** The `data` a new or cloned provider tab writes. A run in flight stays with its own tab. */
export function encodeProviderTabData(tab: ProviderTabFields): Record<string, unknown> {
  return {
    version: PROVIDER_TAB_VERSION,
    connectionId: tab.connectionId,
    providerId: tab.providerId,
    request: tab.request,
    requestRevision: tab.requestRevision,
    ...(tab.originResource ? { originResource: tab.originResource } : {}),
    ...(tab.origin ? { origin: tab.origin } : {}),
    resultLimit: tab.resultLimit,
    view: tab.view,
    table: tab.table,
    ...(tab.chart ? { chart: tab.chart } : {}),
    ...(tab.editorState ? { editorState: tab.editorState } : {}),
    ...(tab.resultFullscreen ? { resultFullscreen: tab.resultFullscreen } : {}),
    ...(tab.editorSplitSize !== undefined ? { editorSplitSize: tab.editorSplitSize } : {}),
    ...(tab.previewDrawer ? { previewDrawer: tab.previewDrawer } : {})
  };
}

/** Two requests are the same when every field is; the key order of the stored JSON does not count. */
export function sameRequest(a: SqlRequest, b: SqlRequest): boolean {
  return (
    a.version === b.version &&
    a.providerId === b.providerId &&
    a.kind === b.kind &&
    a.database === b.database &&
    a.schema === b.schema &&
    a.text === b.text &&
    a.parameters.length === b.parameters.length &&
    a.parameters.every(
      (parameter, i) =>
        parameter.typeOid === b.parameters[i]?.typeOid &&
        parameter.text === b.parameters[i]?.text &&
        (parameter.name ?? null) === (b.parameters[i]?.name ?? null)
    )
  );
}

/** What `providerTabs.updateRequest` answers. */
export type { ProviderRequestSave } from '@shared/providers/providerTab';

/**
 * The request revision of the tab's last target change: a result of an
 * older revision is never stored, so a run the change stopped cannot bring back the old target's
 * rows. Kept in the tab's data; no reader outside the server needs it.
 */
export const TARGET_REVISION_KEY = 'targetRevision';

/** Whether a result of `revision` belongs to a target the tab left. */
export function beforeTargetChange(data: Record<string, unknown>, revision: unknown): boolean {
  const target = data[TARGET_REVISION_KEY];
  return typeof target === 'number' && typeof revision === 'number' && revision < target;
}

/**
 * The request save over the stored payload: the next `data` to write, or none, and the
 * answer. `stored` is the decoded tab; `raw` is the row's object, whose other keys stay.
 */
export function planRequestSave(
  raw: Record<string, unknown>,
  stored: ProviderTabFields,
  expectedRequestRevision: number,
  request: SqlRequest,
  /** A move to this connection; the tab's data keeps its connection. */
  connectionId?: string
): {
  data: Record<string, unknown> | null;
  answer: ProviderRequestSave;
  /** The connection, the database or the schema changed: the result goes. */
  targetChanged?: boolean;
  moved?: boolean;
} {
  // A draft keeps its engine: the routes refuse another engine's request first.
  if (request.providerId !== raw['providerId']) {
    throw new Error("A draft's request must be of the draft's engine.");
  }
  const revision = stored.requestRevision;
  const moved = connectionId !== undefined && connectionId !== raw['connectionId'];
  if (sameRequest(stored.request, request) && !moved) {
    return { data: null, answer: { status: 'saved', requestRevision: revision } };
  }
  if (expectedRequestRevision !== revision) {
    return {
      data: null,
      answer: {
        status: 'conflict',
        code: 'REQUEST_CONFLICT',
        requestRevision: revision,
        request: stored.request
      }
    };
  }
  const targetChanged =
    moved ||
    stored.request.database !== request.database ||
    stored.request.schema !== request.schema;
  return {
    data: {
      ...raw,
      request,
      requestRevision: revision + 1,
      ...(moved ? { connectionId } : {}),
      ...(targetChanged ? { [TARGET_REVISION_KEY]: revision + 1 } : {})
    },
    answer: { status: 'saved', requestRevision: revision + 1 },
    ...(targetChanged ? { targetChanged: true } : {}),
    ...(moved ? { moved: true } : {})
  };
}

/** The view state a provider tab takes. */
export interface ProviderViewPatch {
  table?: ProviderTableState;
  editorState?: ProviderEditorState;
  view?: ProviderResultView;
  chart?: ChartConfig;
  resultLimit?: number;
  /** `null` leaves fullscreen. */
  resultFullscreen?: 'tab' | 'window' | null;
  /** A dragged editor height. */
  editorSplitSize?: number;
  previewDrawer?: ProviderPreviewDrawer;
}

export function withViewPatch(
  raw: Record<string, unknown>,
  patch: ProviderViewPatch
): Record<string, unknown> {
  // A table key a newer build stored (a sort, say) stays.
  const stored = raw['table'];
  const table =
    stored !== null && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
  const { resultFullscreen: _fullscreen, ...rest } = raw;
  return {
    ...(patch.resultFullscreen === null ? rest : raw),
    ...(patch.resultFullscreen ? { resultFullscreen: patch.resultFullscreen } : {}),
    ...(patch.table ? { table: { ...table, ...patch.table } } : {}),
    ...(patch.editorState ? { editorState: patch.editorState } : {}),
    ...(patch.view ? { view: patch.view } : {}),
    ...(patch.chart ? { chart: patch.chart } : {}),
    ...(patch.resultLimit !== undefined ? { resultLimit: patch.resultLimit } : {}),
    ...(patch.editorSplitSize !== undefined ? { editorSplitSize: patch.editorSplitSize } : {}),
    ...(patch.previewDrawer ? { previewDrawer: patch.previewDrawer } : {})
  };
}
