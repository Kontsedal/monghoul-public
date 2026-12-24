/** The routes that save how a tab shows its result: the view, its settings, and the builder. */
import z from 'zod';
import {
  chartConfigSchema,
  previewDrawerConfigSchema,
  tableConfigSchema,
  treeConfigSchema
} from '../schema/schemas';
import { getTelemetry, TelemetryEvents } from '../telemetry';
import { procedure } from '../trpc';
import type { WorkspaceModel } from '../workspace/workspaceModel';

export function tabViewProcedures({ workspaceModel }: { workspaceModel: WorkspaceModel }) {
  return {
    saveChartConfig: procedure
      .input(z.object({ tabId: z.string(), chartConfig: chartConfigSchema }))
      .mutation(async (req) => {
        const saved = await workspaceModel.saveChartConfig(req.input.tabId, req.input.chartConfig);
        // Here, not in the wizard, so only persisted charts count. The type only, never fields.
        getTelemetry().track(TelemetryEvents.CHART_CREATED, {
          chart_type: req.input.chartConfig.chartType
        });
        return saved;
      }),

    setViewType: procedure
      .input(
        z.object({
          id: z.string(),
          viewType: z.enum(['tree', 'table', 'raw', 'visual', 'advanced_explain', 'chart'])
        })
      )
      .mutation((req) => {
        return workspaceModel.setViewType(req.input.id, req.input.viewType);
      }),

    setPinnedColumns: procedure
      .input(z.object({ id: z.string(), pinnedColumns: z.array(z.string()) }))
      .mutation((req) => workspaceModel.setPinnedColumns(req.input.id, req.input.pinnedColumns)),

    setTableConfig: procedure
      .input(z.object({ id: z.string(), tableConfig: tableConfigSchema }))
      .mutation((req) => workspaceModel.setTableConfig(req.input.id, req.input.tableConfig)),

    setTreeConfig: procedure
      .input(z.object({ id: z.string(), treeConfig: treeConfigSchema }))
      .mutation((req) => workspaceModel.setTreeConfig(req.input.id, req.input.treeConfig)),

    setPreviewDrawer: procedure
      .input(z.object({ id: z.string(), previewDrawer: previewDrawerConfigSchema }))
      .mutation((req) => workspaceModel.setPreviewDrawer(req.input.id, req.input.previewDrawer)),

    setPageSize: procedure
      .input(z.object({ id: z.string(), pageSize: z.number().int().min(1).max(10000) }))
      .mutation((req) => workspaceModel.setPageSize(req.input.id, req.input.pageSize)),

    setEditorSplitSize: procedure
      .input(z.object({ id: z.string(), editorSplitSize: z.number().min(0).max(100) }))
      .mutation((req) =>
        workspaceModel.setEditorSplitSize(req.input.id, req.input.editorSplitSize)
      ),

    setResultFullscreen: procedure
      .input(
        z.object({
          id: z.string(),
          resultFullscreen: z.enum(['tab', 'window']).nullable()
        })
      )
      .mutation((req) =>
        workspaceModel.setResultFullscreen(req.input.id, req.input.resultFullscreen)
      ),

    setEditorMode: procedure
      .input(z.object({ id: z.string(), editorMode: z.enum(['code', 'builder']) }))
      .mutation((req) => {
        // Only the switch into the builder.
        if (req.input.editorMode === 'builder') {
          getTelemetry().track(TelemetryEvents.AGG_BUILDER_OPENED);
        }
        return workspaceModel.setEditorMode(req.input.id, req.input.editorMode);
      }),

    setBuilderState: procedure
      .input(
        z.object({
          id: z.string(),
          builderStages: z.array(
            z.object({
              id: z.string(),
              operator: z.string(),
              body: z.string(),
              enabled: z.boolean(),
              collapsed: z.boolean()
            })
          ),
          builderCollectionName: z.string()
        })
      )
      .mutation((req) =>
        workspaceModel.setBuilderState(
          req.input.id,
          req.input.builderStages,
          req.input.builderCollectionName
        )
      )
  };
}
