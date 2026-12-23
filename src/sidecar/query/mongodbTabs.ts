import { AUTO_RUN_SKIPPED_TEXT } from '@shared/providers/providerTab';
import { MONGODB_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { ClusterMonitorTab } from '@shared/types';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import type { ApprovalBroker } from '../mcp/approval/approvalContract';
import { type AttemptScope, withAttemptScope } from '../operations/attemptScope';
import type { OperationLogsModel } from '../operations/operationLogsModel';
import type { OperationsModel } from '../operations/operationsModel';
import { broadcastEvent } from '../platform/eventBus';
import type { ConnectionService } from '../providers/mongodb/catalog/connectionService';
import type { ConnectionPool } from '../providers/mongodb/client/connectionPool';
import type { MongoFeatures } from '../providers/mongodb/mongodbFeatures';
import { mongoRunInput } from '../providers/mongodb/script/mongoQueryExecutor';
import { needsPassword } from '../providers/profile/sessionPasswords';
import type { QueryRunCoordinator } from '../providers/run/queryRunCoordinator';
import { readPreferenceSchema } from '../schema/schemas';
import type { FavoriteQueriesModel } from '../sidebar/favoriteQueriesModel';
import { getTelemetry, TelemetryEvents } from '../telemetry';
import { procedure, requireConnection, router } from '../trpc';
import type { WorkspaceModel } from '../workspace/workspaceModel';
import { assertMongoProfile, tabOpenProcedures } from './mongodbTabsOpen';
import { tabViewProcedures } from './mongodbTabsView';
import { confirmsWrite, createPreviewProcedures, UNDER_REVIEW_TEXT } from './previewProcedures';
import { runErrorToTRPC, throwUnshownRefusal } from './runErrors';

export interface TabsDeps {
  workspaceModel: WorkspaceModel;
  connectionService: ConnectionService;
  /** The MongoDB features and the provider lookup the preview entries resolve through. */
  features: MongoFeatures;
  providerOf(connectionId: string): Promise<string | undefined>;
  operationsModel: OperationsModel;
  operationLogsModel: OperationLogsModel;
  queryRunCoordinator: QueryRunCoordinator;
  /** The runtime's broker: a tab under an assistant's review cannot be run directly. */
  approvalBroker: Pick<ApprovalBroker, 'findByTabId'>;
  favoriteQueriesModel: FavoriteQueriesModel;
  /** The runtime's query pool, which the warm connect opens. */
  connectionPool: Pick<ConnectionPool, 'has' | 'getOrCreate'>;
}

/**
 * Warm a query tab's MongoDB connection on an explicit `tab.activate`, quietly, so the first query
 * skips the connect cost. Not on restore, not when pooled, not without the session password.
 */
const TAB_WARM_SCOPE: AttemptScope = Object.freeze({
  parentOperationId: null,
  origin: 'user',
  source: 'editor'
});

async function warmTabConnection(deps: TabsDeps, tabId: string): Promise<void> {
  try {
    const tab = await deps.workspaceModel.getTab(tabId);
    if (tab?.type !== 'query' || !tab.connectionId) return;

    const pool = deps.connectionPool;
    if (pool.has(tab.connectionId)) return;

    const connection = await deps.connectionService.getById(tab.connectionId);
    if (!connection) return;
    if (needsPassword(connection)) return;

    // The open is the user's, from the editor: the user opened the tab.
    await withAttemptScope(TAB_WARM_SCOPE, () => pool.getOrCreate(connection));
  } catch {
    // Deliberately swallowed — see the note above on why this has no one to report to.
  }
}

export function createTabsRouter(deps: TabsDeps) {
  const {
    workspaceModel,
    connectionService,
    features,
    providerOf,
    operationsModel,
    operationLogsModel,
    queryRunCoordinator,
    approvalBroker,
    favoriteQueriesModel
  } = deps;

  /** A non-MongoDB Cluster Monitor tab carries its provider, so the renderer polls that engine. */
  async function withMonitorProvider<T>(tab: T): Promise<T> {
    if (!tab || (tab as { type?: unknown }).type !== 'cluster-monitor') return tab;
    const { connectionId } = tab as unknown as ClusterMonitorTab;
    const providerId = await providerOf(connectionId);
    if (providerId === undefined || providerId === MONGODB_PROVIDER_ID) return tab;
    return { ...tab, providerId };
  }

  return router({
    get: procedure
      .input(z.object({ id: z.string() }))
      .query(async (req) => withMonitorProvider(await workspaceModel.getTab(req.input.id))),

    ...tabOpenProcedures(deps),

    setPollInterval: procedure
      .input(z.object({ id: z.string(), pollIntervalMs: z.number().min(1000).max(60000) }))
      .mutation((req) => workspaceModel.updatePollInterval(req.input.id, req.input.pollIntervalMs)),

    remove: procedure.input(z.object({ id: z.string() })).mutation(async (req) => {
      // Read before the remove, since the renderer holds only an id.
      const tab = await workspaceModel.getTab(req.input.id);
      const result = await workspaceModel.removeTab(req.input.id);
      if (tab) getTelemetry().track(TelemetryEvents.TAB_CLOSED, { tab_type: tab.type });
      return result;
    }),

    restoreTab: procedure
      .input(z.object({ tabId: z.string().optional(), panelId: z.string().optional() }))
      .mutation(async (req) => {
        return workspaceModel.restoreTab({
          tabId: req.input.tabId,
          panelId: req.input.panelId
        });
      }),

    listClosedTabs: procedure.query(() =>
      workspaceModel.searchTabs({ status: 'closed', limit: 100 })
    ),

    search: procedure
      .input(
        z.object({
          query: z.string().optional(),
          status: z.enum(['active', 'closed', 'all']).optional(),
          type: z.string().optional(),
          connectionId: z.string().optional(),
          dbName: z.string().optional(),
          hasChart: z.boolean().optional(),
          limit: z.number().min(1).max(500).optional()
        })
      )
      .query((req) => workspaceModel.searchTabs(req.input)),

    clone: procedure.input(z.object({ id: z.string() })).mutation(async (req) => {
      // A monitor's clone names its provider, as its source does.
      return workspaceModel.cloneTab(req.input.id, withMonitorProvider);
    }),

    activate: procedure.input(z.object({ id: z.string() })).mutation(async (req) => {
      await workspaceModel.activateTab(req.input.id);
      // Not awaited: a tab switch must not wait on a network connect. See `warmTabConnection`.
      void warmTabConnection(deps, req.input.id);
    }),

    reorder: procedure
      .input(z.object({ panelId: z.string().optional(), tabIds: z.array(z.string()) }))
      .mutation((req) => workspaceModel.reorderTabs(req.input.panelId, req.input.tabIds)),

    /** A stale base revision writes nothing and answers the stored text. */
    setCode: procedure
      .input(
        z.object({
          id: z.string(),
          code: z.string(),
          expectedRevision: z.number().int().nonnegative().optional()
        })
      )
      .mutation((req) =>
        workspaceModel.updateTabCode(req.input.id, req.input.code, req.input.expectedRevision)
      ),

    setContent: procedure
      .input(z.object({ id: z.string(), content: z.string() }))
      .mutation((req) => workspaceModel.updateTabContent(req.input.id, req.input.content)),

    updateTarget: procedure
      .input(z.object({ id: z.string(), connectionId: z.string(), dbName: z.string() }))
      .mutation(async (req) => {
        await assertMongoProfile(providerOf, req.input.connectionId);
        return workspaceModel.updateTabTarget(
          req.input.id,
          req.input.connectionId,
          req.input.dbName
        );
      }),

    setReadPreference: procedure
      .input(
        z.object({
          id: z.string(),
          readPreference: readPreferenceSchema.optional()
        })
      )
      .mutation((req) =>
        workspaceModel.updateTabReadPreference(req.input.id, req.input.readPreference)
      ),

    updateTitle: procedure
      .input(z.object({ id: z.string(), title: z.string() }))
      .mutation(async (req) => {
        // Get tab first to check if it has a favorite ID
        const tab = await workspaceModel.getTab(req.input.id);

        await workspaceModel.updateTabTitle(req.input.id, req.input.title);

        // A linked tab renames its favorite.
        if (tab && 'favoriteId' in tab && tab.favoriteId) {
          await favoriteQueriesModel.update(tab.favoriteId, { name: req.input.title });
          // Broadcast event to invalidate favorite queries cache in the renderer
          broadcastEvent({ type: 'favoriteQueries:invalidate' });
        }
      }),

    ...tabViewProcedures(deps),

    moveToPanel: procedure
      .input(
        z.object({
          tabId: z.string(),
          targetPanelId: z.string(),
          /** Omitted appends — which is what a drop onto the panel body (rather than its strip) means. */
          insertIndex: z.number().int().min(0).optional()
        })
      )
      .mutation((req) =>
        workspaceModel.moveTabToPanel(
          req.input.tabId,
          req.input.targetPanelId,
          req.input.insertIndex
        )
      ),

    execute: procedure
      .input(
        z.object({
          id: z.string(),
          operationId: z.string(),
          resultLimit: z.number().min(1).optional(),
          /**
           * The digest of what the protected-write confirm showed (`@shared/writeConfirmation`).
           */
          confirmedWrite: z
            .object({ digest: z.string().length(64) })
            .strict()
            .optional(),
          /** A tab's run on open: every target protected, no network, no bypass. */
          origin: z.enum(['autoRun']).optional(),
          /** The selection's place and text; the saved code must hold it there. */
          selection: z
            .object({
              startUtf16: z.number().int().min(0),
              endUtf16: z.number().int().min(0),
              text: z.string().min(1)
            })
            .strict()
            .optional()
        })
      )
      .mutation(async (req) => {
        const tab = await workspaceModel.getQueryTab(req.input.id);
        if (!tab)
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: `Query tab ${req.input.id} not found`
          });
        // A query under review runs only through its claim.
        if (approvalBroker.findByTabId(tab.id)?.status === 'pending') {
          throw new TRPCError({ code: 'FORBIDDEN', message: UNDER_REVIEW_TEXT });
        }
        const connection = await requireConnection(connectionService, tab.connectionId);
        const autoRun = req.input.origin === 'autoRun';
        // The connection's setting is checked here too, as the SQL route checks its own: a window that read an old profile cannot run a tab on open.
        if (autoRun && connection.autoRunOnOpen === false) {
          throw new TRPCError({ code: 'PRECONDITION_FAILED', message: AUTO_RUN_SKIPPED_TEXT });
        }
        const { selection } = req.input;
        if (selection && autoRun) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'An auto-run runs the whole query' });
        }
        // A selection runs only while the saved code holds the text the user saw there.
        if (
          selection &&
          tab.code.slice(selection.startUtf16, selection.endUtf16) !== selection.text
        ) {
          throw new TRPCError({ code: 'CONFLICT', message: 'The query changed; run it again' });
        }
        const text = selection?.text ?? tab.code;
        const bypassWriteProtection =
          !autoRun && (await confirmsWrite(req.input.confirmedWrite, connection, tab.dbName, text));
        const executed = await queryRunCoordinator
          .run(
            mongoRunInput({
              operationId: req.input.operationId,
              tabId: tab.id,
              connection,
              database: tab.dbName,
              text,
              ...(selection
                ? { selection: { startUtf16: selection.startUtf16, endUtf16: selection.endUtf16 } }
                : {}),
              ...(tab.readPreference === undefined ? {} : { readPreference: tab.readPreference }),
              // The caller's value, else the cap the assistant asked for.
              ...((req.input.resultLimit ?? tab.mcpResultLimit)
                ? { resultLimit: req.input.resultLimit ?? tab.mcpResultLimit }
                : {}),
              owner: { kind: 'user' },
              authorization: { kind: 'user' },
              policy: {
                // A human pressed Run, so the sandbox is the user's; auto-run withdraws network
                // globals and protects everything.
                sandboxOrigin: autoRun ? 'autoRun' : 'user',
                logOrigin: tab.origin === 'mcp' ? 'mcp' : 'user',
                // Decided here, from what the confirm names.
                bypassWriteProtection
              }
            })
          )
          .catch(runErrorToTRPC);

        throwUnshownRefusal(executed);
        return { success: true };
      }),

    stopOperation: procedure
      .input(z.object({ operationId: z.string() }))
      .mutation((req) => ({ stopped: queryRunCoordinator.stop(req.input.operationId) })),

    // The preview, Explain and generated writes.
    ...createPreviewProcedures({
      features,
      providerOf,
      connectionService,
      operationsModel,
      operationLogsModel,
      approvalBroker
    })
  });
}
