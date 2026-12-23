/** The routes that open a tab, and the check that a profile is one of MongoDB. */
import { MONGODB_PROVIDER_ID } from '@shared/providers/providerTypes';
import z from 'zod';
import {
  mongodbOnlyRefusal,
  providerRegistry,
  requireProviderFeature
} from '../providers/providerRegistry';
import {
  chartConfigSchema,
  readPreferenceSchema,
  tableConfigSchema,
  treeConfigSchema
} from '../schema/schemas';
import { getTelemetry, TelemetryEvents } from '../telemetry';
import { procedure } from '../trpc';
import type { WorkspaceModel } from '../workspace/workspaceModel';

interface TabOpenDeps {
  workspaceModel: WorkspaceModel;
  providerOf(connectionId: string): Promise<string | undefined>;
}

/** Refuse another provider's profile id; an unknown id passes, as a deleted connection's. */
export async function assertMongoProfile(
  providerOf: TabOpenDeps['providerOf'],
  connectionId: string
): Promise<void> {
  const providerId = await providerOf(connectionId);
  if (providerId !== undefined && providerId !== MONGODB_PROVIDER_ID) {
    throw mongodbOnlyRefusal(providerRegistry, connectionId, providerId);
  }
}

export function tabOpenProcedures({ workspaceModel, providerOf }: TabOpenDeps) {
  /** A profile whose provider registers the Database Map, or a refusal. */
  async function assertMapProfile(connectionId: string): Promise<void> {
    const providerId = await providerOf(connectionId);
    if (providerId === undefined || providerId === MONGODB_PROVIDER_ID) return;
    requireProviderFeature(providerRegistry, connectionId, providerId, 'databaseMap');
  }

  /** A profile whose provider registers the Cluster Monitor, or a refusal. */
  async function assertMonitorProfile(connectionId: string): Promise<void> {
    const providerId = await providerOf(connectionId);
    if (providerId === undefined || providerId === MONGODB_PROVIDER_ID) return;
    requireProviderFeature(providerRegistry, connectionId, providerId, 'monitoring');
  }

  return {
    addQuery: procedure
      .input(
        z.object({
          id: z.string().uuid().optional(),
          connectionId: z.string(),
          dbName: z.string(),
          code: z.string(),
          panelId: z.string().optional(),
          title: z.string(),
          favoriteId: z.string().optional(),
          viewType: z
            .enum(['tree', 'table', 'raw', 'visual', 'advanced_explain', 'chart'])
            .optional(),
          pinnedColumns: z.array(z.string()).optional(),
          tableConfig: tableConfigSchema.optional(),
          // Restored when a favourite opens: every query favourite stores one.
          treeConfig: treeConfigSchema.optional(),
          readPreference: readPreferenceSchema.optional(),
          chartConfig: chartConfigSchema.optional(),
          pageSize: z.number().int().positive().optional(),
          insertAfterTabId: z.string().optional(),
          // A detached window's palette opened it: the main window marks it fresh.
          autorun: z.literal(true).optional()
        })
      )
      .mutation(async (req) => {
        await assertMongoProfile(providerOf, req.input.connectionId);
        const tab = await workspaceModel.addQueryTab(req.input);
        getTelemetry().track(TelemetryEvents.TAB_CREATED, { tab_type: 'query' });
        return tab;
      }),

    addMarkdown: procedure
      .input(
        z.object({
          id: z.string().uuid().optional(),
          content: z.string(),
          title: z.string(),
          sourceLabel: z.string().optional(),
          panelId: z.string().optional(),
          favoriteId: z.string().optional()
        })
      )
      .mutation(async (req) => {
        const tab = await workspaceModel.addMarkdownTab(req.input);
        getTelemetry().track(TelemetryEvents.TAB_CREATED, { tab_type: 'markdown' });
        return tab;
      }),

    addClusterMonitor: procedure
      .input(
        z.object({
          id: z.string().uuid().optional(),
          connectionId: z.string(),
          title: z.string(),
          pollIntervalMs: z.number().min(1000).max(60000).default(5000),
          panelId: z.string().optional()
        })
      )
      .mutation(async (req) => {
        // By the profile's provider: one that registers the monitor.
        await assertMonitorProfile(req.input.connectionId);
        const providerId = await providerOf(req.input.connectionId);
        // A MongoDB tab carries no provider.
        const tab = await workspaceModel.addClusterMonitorTab(
          providerId !== undefined && providerId !== MONGODB_PROVIDER_ID
            ? { ...req.input, providerId }
            : req.input
        );
        getTelemetry().track(TelemetryEvents.TAB_CREATED, { tab_type: 'cluster-monitor' });
        return tab;
      }),

    addUserManagement: procedure
      .input(
        z.object({
          id: z.string().uuid().optional(),
          connectionId: z.string(),
          title: z.string(),
          panelId: z.string().optional()
        })
      )
      .mutation(async (req) => {
        await assertMongoProfile(providerOf, req.input.connectionId);
        const tab = await workspaceModel.addUserManagementTab(req.input);
        getTelemetry().track(TelemetryEvents.TAB_CREATED, { tab_type: 'user-management' });
        return tab;
      }),

    openDatabaseMap: procedure
      .input(
        z.object({
          id: z.string().uuid().optional(),
          connectionId: z.string(),
          dbName: z.string(),
          title: z.string(),
          panelId: z.string().optional(),
          selectedCollection: z.string().optional(),
          // The scan offer's open, behind the tab the user reads.
          background: z.boolean().optional()
        })
      )
      .mutation(async (req) => {
        // By the profile's provider: one that registers the map.
        await assertMapProfile(req.input.connectionId);
        const opened = await workspaceModel.openDatabaseMapTab(req.input);
        if (!opened.existed) {
          getTelemetry().track(TelemetryEvents.TAB_CREATED, { tab_type: 'database-map' });
        }
        return opened;
      })
  };
}
