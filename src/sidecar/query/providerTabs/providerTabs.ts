/**
 * The `providerTabs` routes. A SQL draft is created, saved and restored here, its source is
 * analyzed, and its statement runs. Every route asks the profile's SQL adapter, never a provider
 * ID. The run routes are in `providerTabsRun.ts` and `providerTabsScript.ts`, a result's source
 * tables in `providerTabsSources.ts`, the parameter types in `providerTabsDescribe.ts`, and the
 * checks they share in `providerTabsShared.ts`. The generic tab routes (`tab.clone`, `tab.remove`,
 * `tab.activate`, `tab.stopOperation`) serve this kind as well.
 */

import type { ProviderRequestSave } from '@shared/providers/providerTab';
import { formatOnOpen } from '@shared/providers/sql/formatSql';
import { SQL_RESULT_CAP, SQL_SOURCE_BYTES } from '@shared/providers/sql/sqlLimits';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import { requireProviderFeature } from '../../providers/providerRegistry';
import { ProviderCapabilityError, WRITE_BUSY_TEXT } from '../../providers/providerUnavailable';
import type { SqlProviderAdapter } from '../../providers/sql/run/sqlProviders';
import { sqlRequestSchema } from '../../providers/sql/run/sqlRequestSchema';
import { chartConfigSchema } from '../../schema/schemas';
import { getTelemetry, TelemetryEvents } from '../../telemetry';
import { procedure, router } from '../../trpc';
import {
  editorSplitSizeSchema,
  editorStateSchema,
  previewDrawerSchema,
  relationLocatorSchema,
  tableStateSchema
} from '../../workspace/tabs/providerTabData';
import { providerTabDescribeProcedures } from './providerTabsDescribe';
import { providerTabProfileProcedures } from './providerTabsProfile';
import { providerTabRunProcedures } from './providerTabsRun';
import { providerTabScriptProcedures } from './providerTabsScript';
import { providerTabSessionProcedures, SESSION_MOVE_TEXT } from './providerTabsSession';
import {
  catalogError,
  notFound,
  type ProviderTabsDeps,
  providerTabGuards
} from './providerTabsShared';
import { providerTabSourceProcedures } from './providerTabsSources';

/** The title of a draft that names none. */
export const DEFAULT_PROVIDER_TAB_TITLE = 'SQL query';

const createFields = {
  connectionId: z.string().min(1),
  panelId: z.string().min(1).optional(),
  // As long as a tab title needs to be, and no longer.
  title: z.string().min(1).max(500).optional(),
  // A favorite opened as a draft: its link and its saved view.
  favoriteId: z.string().min(1).optional(),
  view: z.enum(['table', 'raw', 'chart']).optional(),
  table: tableStateSchema.optional(),
  chart: chartConfigSchema.optional(),
  // A draft the user opens formats its text first, as MongoDB's `addQueryTab`. Opt-in:
  // a clone keeps its text, and an assistant's draft (MCP) is not formatted.
  format: z.boolean().optional()
};

/**
 * A detached window's palette opened the draft, and the main window runs it once: a Browse, or a
 * saved query's request with its `favoriteId`. Free SQL text takes no `autorun`.
 */
const autorun = z.literal(true).optional();

/** The text a refused `autorun` gives. */
export const AUTORUN_NEEDS_A_SOURCE_TEXT = 'Only a Browse or a saved query runs on open.';

const createInput = z.union([
  z
    .strictObject({ ...createFields, request: sqlRequestSchema, autorun })
    .refine((input) => input.autorun === undefined || input.favoriteId !== undefined, {
      message: AUTORUN_NEEDS_A_SOURCE_TEXT
    }),
  z.strictObject({ ...createFields, browse: relationLocatorSchema, autorun })
]);

const updateRequestInput = z.strictObject({
  tabId: z.string().min(1),
  expectedRequestRevision: z.number().int().positive(),
  request: sqlRequestSchema,
  // A move to another connection of the same engine.
  connectionId: z.string().min(1).optional()
});

const updateViewInput = z.strictObject({
  tabId: z.string().min(1),
  patch: z
    .strictObject({
      table: tableStateSchema.optional(),
      editorState: editorStateSchema.optional(),
      // The result view and the cap the client shows; the chart.
      view: z.enum(['table', 'raw', 'chart']).optional(),
      chart: chartConfigSchema.optional(),
      resultLimit: z.number().int().min(SQL_RESULT_CAP.min).max(SQL_RESULT_CAP.max).optional(),
      // Fullscreen, or `null` to leave it.
      resultFullscreen: z.enum(['tab', 'window']).nullable().optional(),
      // The dragged editor height and the preview drawer, as a MongoDB tab's.
      editorSplitSize: editorSplitSizeSchema.optional(),
      previewDrawer: previewDrawerSchema.optional()
    })
    .refine(
      (patch) =>
        patch.table ||
        patch.editorState ||
        patch.view !== undefined ||
        patch.chart !== undefined ||
        patch.resultLimit !== undefined ||
        patch.resultFullscreen !== undefined ||
        patch.editorSplitSize !== undefined ||
        patch.previewDrawer !== undefined,
      'must name a view field'
    )
});

const offset = z.number().int().nonnegative();

/** The source with the editor's selection and caret, each inside the text. */
const analyzeSqlInput = z
  .strictObject({
    text: z
      .string()
      .refine(
        (value) => Buffer.byteLength(value, 'utf8') <= SQL_SOURCE_BYTES,
        `must be at most ${SQL_SOURCE_BYTES} bytes of UTF-8`
      ),
    requestRevision: z.number().int().positive(),
    selectionStart: offset,
    selectionEnd: offset,
    cursorOffset: offset,
    // The engine whose analysis reads the text; the draft's engine, always.
    providerId: z.string().min(1)
  })
  .refine(
    (input) =>
      Math.max(input.selectionStart, input.selectionEnd, input.cursorOffset) <= input.text.length,
    'the offsets must be inside the text'
  );

/** The refusal of a save that would give a draft another engine's request. */
export const DRAFT_KEEPS_ITS_ENGINE = "The request is not of the draft's database type.";

/** A request must be of the profile's engine. */
function requestOf(adapter: SqlProviderAdapter, request: SqlRequest): SqlRequest {
  if (request.providerId !== adapter.providerId) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: `The request is not a ${adapter.displayName} request`
    });
  }
  return adapter.requestSchema.parse(request);
}

export function createProviderTabsRouter(deps: ProviderTabsDeps) {
  const guards = providerTabGuards(deps);
  const { registry, sql, requireSqlProfile, writableTab, parsed } = guards;

  /** Browse's SELECT from one describe of the relation. */
  async function browseRequest(
    adapter: SqlProviderAdapter,
    connectionId: string,
    locator: z.infer<typeof relationLocatorSchema>,
    signal: AbortSignal | undefined
  ): Promise<SqlRequest> {
    requireProviderFeature(registry, connectionId, adapter.providerId, 'catalog');
    if (!adapter.browse) {
      throw new ProviderCapabilityError(connectionId, adapter.providerId, 'catalog');
    }
    try {
      return await adapter.browse(connectionId, locator, signal);
    } catch (error) {
      catalogError(error);
    }
  }

  return router({
    ...providerTabRunProcedures(deps, guards),
    ...providerTabScriptProcedures(deps, guards),
    ...providerTabSourceProcedures(guards),
    // A run's profile from the server's query log (ClickHouse).
    ...providerTabProfileProcedures(guards),
    // A tab's open transaction.
    ...providerTabSessionProcedures(guards),
    // The types of the draft's query parameters.
    ...providerTabDescribeProcedures(guards),

    /** A new draft. A Browse describes its relation; nothing runs. */
    create: procedure.input(createInput).mutation(async ({ input, signal }) => {
      const adapter = await requireSqlProfile(input.connectionId);
      const browse = 'browse' in input ? input.browse : undefined;
      const built = browse
        ? await browseRequest(adapter, input.connectionId, browse, signal)
        : requestOf(adapter, (input as { request: SqlRequest }).request);
      const request = input.format
        ? {
            ...built,
            // Browse's columns go on few lines; other drafts take the full layout.
            text: await formatOnOpen(built.text, adapter.providerId, {
              compact: browse !== undefined
            })
          }
        : built;
      return deps.workspaceModel.addProviderTab({
        connectionId: input.connectionId,
        title: input.title ?? browse?.name ?? DEFAULT_PROVIDER_TAB_TITLE,
        request,
        ...(browse ? { originResource: browse } : {}),
        ...(input.panelId ? { panelId: input.panelId } : {}),
        ...(input.favoriteId ? { favoriteId: input.favoriteId } : {}),
        ...(input.view ? { view: input.view } : {}),
        ...(input.table ? { table: input.table } : {}),
        ...(input.chart ? { chart: input.chart } : {}),
        ...(input.autorun ? { autorun: true as const } : {})
      });
    }),

    /**
     * The request save with its revision: `saved`, or `conflict` with the stored request.
     * A changed connection, database or schema clears the result and stops the tab's read in the
     * same save; a connection must be a profile of the tab's engine that this build runs.
     */
    updateRequest: procedure
      .input(updateRequestInput)
      .mutation(async ({ input }): Promise<ProviderRequestSave> => {
        const { tab, adapter } = await writableTab(input.tabId, { profileGone: 'allow' });
        // A move would stop the write; it waits until the write ends. A text edit saves.
        const moves = () =>
          (input.connectionId !== undefined && input.connectionId !== tab.connectionId) ||
          input.request.database !== tab.request.database ||
          input.request.schema !== tab.request.schema;
        if (deps.writeRunning?.(tab.id) && moves()) {
          throw new TRPCError({ code: 'CONFLICT', message: WRITE_BUSY_TEXT });
        }
        // The tab's open transaction is pinned to its connection and database: a move waits
        // until it ends. Each statement sets the schema, so that may change.
        const session = (adapter as SqlProviderAdapter | undefined)?.run?.session;
        // A BEGIN on the wire counts: its transaction would stay on the old target.
        if (
          session?.active(tab.id) &&
          ((input.connectionId !== undefined && input.connectionId !== tab.connectionId) ||
            input.request.database !== tab.request?.database)
        ) {
          throw new TRPCError({ code: 'CONFLICT', message: SESSION_MOVE_TEXT });
        }
        // A draft keeps its engine, also when its profile is gone: a request of another engine
        // would leave the tab unreadable.
        if (input.request.providerId !== tab.providerId) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: DRAFT_KEEPS_ITS_ENGINE });
        }
        if (adapter) requestOf(adapter, input.request);
        if (input.connectionId !== undefined && input.connectionId !== tab.connectionId) {
          // A move goes to a profile of the draft's engine only.
          const target = await deps.providerOf(input.connectionId);
          if (target !== undefined && target !== tab.providerId) {
            throw new TRPCError({ code: 'BAD_REQUEST', message: DRAFT_KEEPS_ITS_ENGINE });
          }
          const adapter = await requireSqlProfile(input.connectionId);
          requestOf(adapter, input.request);
        }
        const { runToStop, ...answer } = await deps.workspaceModel
          .saveProviderRequest(
            input.tabId,
            input.expectedRequestRevision,
            input.request,
            input.connectionId
          )
          .catch(notFound);
        // The run of the old target stops; its result is never stored (`beforeTargetChange`).
        if (runToStop !== undefined) deps.stopRun?.(runToStop);
        return answer;
      }),

    /**
     * The view state: the table state and the editor state, with no revision.
     */
    updateView: procedure.input(updateViewInput).mutation(async ({ input }) => {
      const { patch } = input;
      await writableTab(input.tabId, { profileGone: 'allow' });
      await deps.workspaceModel.saveProviderView(input.tabId, patch).catch(notFound);
      if (patch.chart) {
        getTelemetry().track(TelemetryEvents.CHART_CREATED, { chart_type: patch.chart.chartType });
      }
    }),

    /**
     * The engine's analysis of the source: its statements, its parse errors and the
     * statement a run takes. It reads no profile, opens no connection and writes nothing. It is
     * a mutation so that the text goes in the request body: a query puts its input in the URL,
     * and the sidecar refuses a URL over about 16 KiB.
     */
    analyzeSql: procedure.input(analyzeSqlInput).mutation(async ({ input }) => {
      const { providerId, ...source } = input;
      const analysis = sql.of(providerId)?.analysis;
      if (!analysis) {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: `This build has no SQL analysis for ${providerId}`
        });
      }
      return parsed(() => analysis.analyze(source));
    })
  });
}
