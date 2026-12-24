import { MONGO_SCHEMA_MAX_DOCUMENTS } from '@shared/providers/mongodb/mongodbLimits';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import { broadcastEvent } from '../platform/eventBus';
import { collapsedSectionsSchema, windowBoundsSchema } from '../schema/schemas';
import {
  getTelemetry,
  preferenceChange,
  TelemetryEvents,
  type TelemetryService
} from '../telemetry';

/** `preference:changed` for one setting. Which defaults are wrong is the question it answers. */
function track(props: { preference: string; value: boolean | number | string }): void {
  getTelemetry().track(TelemetryEvents.PREFERENCE_CHANGED, props);
}

import {
  TREE_FILTER_NAME_MAX,
  TREE_FILTER_NAMES_MAX,
  TreeFilterLimitError
} from '@shared/tree/treeChildFilters';
import { childFiltersSchema } from '../providers/profile/profileInputSchema';
import { sqlExplainRequestSchema } from '../providers/sql/run/sqlResultSchema';
import { procedure, router } from '../trpc';
import {
  FILTERED_DATABASE_NAME_MAX,
  FILTERED_DATABASES_MAX,
  NAVIGATION_EXPANDED_MAX
} from './uiState/providerUiState';
import type { UIStateModel } from './uiState/uiStateModel';
import type { WorkspaceModel } from './workspaceModel';

export function createWorkspaceRouter(deps: {
  workspaceModel: WorkspaceModel;
  uiStateModel: UIStateModel;
}) {
  const { workspaceModel } = deps;
  return router({
    get: procedure.query(() => workspaceModel.getWorkspace()),
    getShell: procedure.query(() => workspaceModel.getWorkspaceShell()),
    updateLayoutSizes: procedure
      .input(z.object({ panelIds: z.array(z.string()), sizes: z.array(z.number()) }))
      .mutation((req) => workspaceModel.updateLayoutSizes(req.input.panelIds, req.input.sizes))
  });
}

export function createPanelRouter(deps: { workspaceModel: WorkspaceModel }) {
  const { workspaceModel } = deps;
  return router({
    splitAndMoveTab: procedure
      .input(
        z.object({
          panelId: z.string(),
          direction: z.enum(['horizontal', 'vertical']),
          tabId: z.string(),
          newPanelId: z.string().uuid().optional(),
          placement: z.enum(['before', 'after']).optional()
        })
      )
      .mutation((req) => {
        return workspaceModel.splitAndMoveTab(
          req.input.panelId,
          req.input.direction,
          req.input.tabId,
          req.input.newPanelId,
          req.input.placement
        );
      }),
    rename: procedure
      .input(z.object({ panelId: z.string(), name: z.string().max(100) }))
      .mutation((req) => workspaceModel.renamePanelName(req.input.panelId, req.input.name))
  });
}

export function createWindowRouter(deps: { workspaceModel: WorkspaceModel }) {
  const { workspaceModel } = deps;
  return router({
    detachTab: procedure.input(z.object({ tabId: z.string() })).mutation(async (req) => {
      const result = await workspaceModel.detachTab(req.input.tabId);
      if (!result) {
        const { TRPCError } = await import('@trpc/server');
        throw new TRPCError({ code: 'NOT_FOUND', message: `Tab ${req.input.tabId} not found` });
      }
      return result;
    }),
    reattachTab: procedure
      .input(z.object({ tabId: z.string(), targetPanelId: z.string().optional() }))
      .mutation(async (req) => {
        const detachedWindows = await workspaceModel.getDetachedWindows();
        const detachedWindow = detachedWindows.find((w) => w.tabId === req.input.tabId);
        await workspaceModel.reattachTab(req.input.tabId, req.input.targetPanelId);
        // Return the window ID so the frontend can close the Tauri window
        return { closedWindowId: detachedWindow?.id ?? null };
      }),
    close: procedure
      .input(z.object({ windowId: z.string() }))
      .mutation((req) => workspaceModel.closeDetachedWindow(req.input.windowId)),
    updateBounds: procedure
      .input(z.object({ windowId: z.string(), bounds: windowBoundsSchema }))
      .mutation((req) => workspaceModel.updateWindowBounds(req.input.windowId, req.input.bounds))
  });
}

export function createUIStateRouter(deps: {
  uiStateModel: UIStateModel;
  telemetry?: TelemetryService;
}) {
  const { uiStateModel, telemetry } = deps;
  return router({
    get: procedure.query(() => uiStateModel.get()),
    updateSidebarWidth: procedure
      .input(z.object({ width: z.number().min(5).max(80) }))
      .mutation((req) => uiStateModel.updateSidebarWidth(req.input.width)),
    setSidebarVisible: procedure
      .input(z.object({ visible: z.boolean() }))
      .mutation((req) => uiStateModel.setSidebarVisible(req.input.visible)),
    updateExpandedTreeItems: procedure
      .input(z.object({ items: z.array(z.string()) }))
      .mutation((req) => uiStateModel.updateExpandedTreeItems(req.input.items)),
    /** A connection's tree options and saved catalog expansion. */
    getProviderState: procedure
      .input(z.strictObject({ connectionId: z.string().min(1) }))
      .query((req) => uiStateModel.getProviderState(req.input.connectionId)),
    /** The connection form's tree options. */
    setProviderTree: procedure
      .input(
        z.strictObject({
          connectionId: z.string().min(1),
          tree: z.strictObject({
            dbFilterMode: z.enum(['ignore', 'allow']),
            filteredDatabases: z
              .array(z.string().min(1).max(FILTERED_DATABASE_NAME_MAX))
              .max(FILTERED_DATABASES_MAX),
            showAllKinds: z.boolean(),
            alwaysShowSchemas: z.boolean(),
            showSystemSchemas: z.boolean(),
            // Absent keeps the stored rules: the connection form has no field for them yet.
            childFilters: childFiltersSchema.optional()
          })
        })
      )
      .mutation((req) => {
        if (!uiStateModel.setProviderTree(req.input.connectionId, req.input.tree)) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: 'No SQL connection has this ID'
          });
        }
        // The palette's index leaves out what the options hide: it reads the index again in every
        // window, not at its five-minute stale time.
        broadcastEvent({
          type: 'providerCatalog:coverage',
          payload: { connectionId: req.input.connectionId }
        });
      }),
    /**
     * The tree's Hide or Show Again of one database, collection, schema, table or view, on a
     * MongoDB, PostgreSQL or ClickHouse connection (`@shared/tree/treeChildFilters`).
     */
    setTreeVisibility: procedure
      .input(
        z.strictObject({
          connectionId: z.string().min(1),
          action: z.enum(['hide', 'show']),
          path: z.array(z.string().min(1).max(TREE_FILTER_NAME_MAX)).max(2),
          name: z.string().min(1).max(TREE_FILTER_NAME_MAX),
          listed: z.array(z.string().max(TREE_FILTER_NAME_MAX)).max(TREE_FILTER_NAMES_MAX)
        })
      )
      .mutation((req) => {
        const { connectionId, ...change } = req.input;
        try {
          if (!uiStateModel.changeTreeVisibility(connectionId, change)) {
            throw new TRPCError({
              code: 'NOT_FOUND',
              message: 'No connection with a tree filter has this ID'
            });
          }
        } catch (error) {
          if (!(error instanceof TreeFilterLimitError)) throw error;
          throw new TRPCError({ code: 'BAD_REQUEST', message: error.message, cause: error });
        }
      }),
    setProviderNavigation: procedure
      .input(
        z.strictObject({
          connectionId: z.string().min(1),
          expanded: z.array(z.string().min(1).max(200)).max(NAVIGATION_EXPANDED_MAX)
        })
      )
      .mutation((req) => {
        if (!uiStateModel.setProviderNavigation(req.input.connectionId, req.input.expanded)) {
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: 'No SQL connection has this ID'
          });
        }
      }),
    /** The Explain menu's choice of a SQL connection, for its next Explain. */
    setProviderExplain: procedure
      .input(z.strictObject({ connectionId: z.string().min(1), explain: sqlExplainRequestSchema }))
      .mutation((req) => {
        if (!uiStateModel.setProviderExplain(req.input.connectionId, req.input.explain)) {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'No SQL connection has this ID' });
        }
      }),
    updateCollapsedSections: procedure
      .input(z.object({ sections: collapsedSectionsSchema }))
      .mutation((req) => uiStateModel.updateCollapsedSections(req.input.sections)),
    updateMainWindowBounds: procedure
      .input(z.object({ bounds: windowBoundsSchema }))
      .mutation((req) => uiStateModel.updateMainWindowBounds(req.input.bounds)),
    getTelemetryEnabled: procedure.query(() => uiStateModel.isTelemetryEnabled()),
    setTelemetryEnabled: procedure
      .input(z.object({ enabled: z.boolean() }))
      .mutation(async (req) => {
        // Send one last event before disabling so we can measure opt-out rate
        if (!req.input.enabled && telemetry) {
          telemetry.track(TelemetryEvents.TELEMETRY_DISABLED);
        }
        await uiStateModel.setTelemetryEnabled(req.input.enabled);
        if (telemetry) {
          await telemetry.setEnabled(req.input.enabled);
        }
      }),
    getAutoUpdateEnabled: procedure.query(() => uiStateModel.isAutoUpdateEnabled()),
    setAutoUpdateEnabled: procedure.input(z.object({ enabled: z.boolean() })).mutation((req) => {
      track(preferenceChange('auto_update_enabled', req.input.enabled));
      return uiStateModel.setAutoUpdateEnabled(req.input.enabled);
    }),
    getTipsEnabled: procedure.query(() => uiStateModel.isTipsEnabled()),
    setTipsEnabled: procedure.input(z.object({ enabled: z.boolean() })).mutation((req) => {
      track(preferenceChange('tips_enabled', req.input.enabled));
      return uiStateModel.setTipsEnabled(req.input.enabled);
    }),
    getDismissedTips: procedure.query(() => uiStateModel.getDismissedTips()),
    dismissTip: procedure
      .input(z.object({ tipId: z.string() }))
      .mutation((req) => uiStateModel.dismissTip(req.input.tipId)),
    getDefaultResultView: procedure.query(() => uiStateModel.getDefaultResultView()),
    setDefaultResultView: procedure
      .input(z.object({ view: z.enum(['table', 'tree']).nullable() }))
      .mutation((req) => {
        track(preferenceChange('default_result_view', req.input.view));
        return uiStateModel.setDefaultResultView(req.input.view);
      }),
    getAutoSchemaAnalysis: procedure.query(() => uiStateModel.isAutoSchemaAnalysis()),
    setAutoSchemaAnalysis: procedure.input(z.object({ enabled: z.boolean() })).mutation((req) => {
      track(preferenceChange('auto_schema_analysis', req.input.enabled));
      return uiStateModel.setAutoSchemaAnalysis(req.input.enabled);
    }),
    getSchemaSampleSize: procedure.query(() => uiStateModel.getSchemaSampleSize()),
    setSchemaSampleSize: procedure
      // Bounded like its neighbour `updateSidebarWidth`, which is `5..80`. Unbounded, a negative
      // or absurd size persisted happily and was only caught at USE time, by
      // `connectionTree.analyzeSchema`'s own `min(1)` — a stored preference that can do nothing
      // but fail. The ceiling is the most an analysis samples, far above the three sizes the
      // drawer offers (50/100/500), so it constrains nobody's real choice.
      .input(z.object({ size: z.number().int().min(1).max(MONGO_SCHEMA_MAX_DOCUMENTS) }))
      .mutation((req) => {
        track(preferenceChange('schema_sample_size', req.input.size));
        return uiStateModel.setSchemaSampleSize(req.input.size);
      }),
    getDateDisplayFormat: procedure.query(() => uiStateModel.getDateDisplayFormat()),
    setDateDisplayFormat: procedure
      .input(z.object({ format: z.enum(['iso', 'local', 'relative', 'unix']) }))
      .mutation((req) => {
        track(preferenceChange('date_display_format', req.input.format));
        return uiStateModel.setDateDisplayFormat(req.input.format);
      }),
    getKeybindingOverrides: procedure.query(() => uiStateModel.getKeybindingOverrides()),
    updateKeybindingOverrides: procedure
      .input(
        z.object({
          set: z.record(z.string(), z.array(z.string()).nullable()),
          remove: z.array(z.string())
        })
      )
      .mutation((req) => uiStateModel.updateKeybindingOverrides(req.input)),
    getFeatureVisibility: procedure.query(() => uiStateModel.getFeatureVisibility()),
    setFeatureVisibility: procedure
      .input(z.object({ visibility: z.record(z.string(), z.boolean()) }))
      .mutation((req) => uiStateModel.setFeatureVisibility(req.input.visibility))
  });
}
