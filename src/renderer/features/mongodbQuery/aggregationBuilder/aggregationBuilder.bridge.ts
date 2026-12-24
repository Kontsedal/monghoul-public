/**
 * Unwraps `aggregationBuilderController`'s signals into the plain-value
 * `AggregationBuilderController`, pushes QueryTab's props in, and owns what is React's.
 *
 * - The input pushes are layout effects, because they feed render-time computeds. `dbSchemas` is
 *   pushed as the identity-stable prop QueryTab hands down. `onChange` changes identity while
 *   mounted, so a passive effect re-pushes it.
 * - The undo and redo keys (`Cmd/Ctrl+Z`, `Cmd/Ctrl+Shift+Z`, `Ctrl+Y`, with the `focusInTextField`
 *   guard) live here: a controller must not touch `window`.
 *
 * The one-shot `seed()` fires from a passive effect, after every layout push, so it peeks the first
 * render's values.
 *
 * `AggregationBuilderView` is memoised and gets one controller object, so every value must be in
 * the `useMemo` array; `aggregationBuilder.bridge.client.test.tsx` fails when one is dropped. Eight move
 * alone: `showCodePanel`, `autoPreview`, `sampleLimit`, `codePanelSize`, `codePanelCode`,
 * `unreadableCode`, `stageSearch` and `serverVersion`. A stale `serverVersion` would leave
 * `AddStageMenu`'s version gating on the old server.
 */

import { useValue } from '@kontsedal/olas-react';
import type { DbSchema } from '@renderer/editor/mongodb/types';
import type { AggregationBuilderApi } from '@renderer/features/mongodbQuery/aggregationBuilder/aggregationBuilder.controller';
import type { AggregationBuilderController } from '@renderer/features/mongodbQuery/aggregationBuilder/aggregationBuilder.types';
import type { PipelineStage } from '@renderer/features/mongodbQuery/aggregationBuilder/codegen/pipelineCodegen';
import { focusInTextField } from '@renderer/utils/focusInTextField';
import type { RelationshipHint } from '@shared/databaseMap/databaseMap';
import type { BuilderStage } from '@shared/types';
import { useEffect, useLayoutEffect, useMemo } from 'react';

export interface AggregationBuilderBridgeProps {
  code: string;
  connectionId: string;
  dbName: string;
  dbSchemas: DbSchema[];
  defaultCollection?: string;
  onChange: (code: string) => void;
  initialBuilderStages?: BuilderStage[];
  initialBuilderCollectionName?: string;
  relationshipHints?: readonly RelationshipHint[];
}

const NO_HINTS: readonly RelationshipHint[] = [];

export function useAggregationBuilderBridge(
  api: AggregationBuilderApi,
  props: AggregationBuilderBridgeProps
): AggregationBuilderController {
  const {
    code,
    connectionId,
    dbName,
    dbSchemas,
    defaultCollection,
    onChange,
    initialBuilderStages,
    initialBuilderCollectionName,
    relationshipHints = NO_HINTS
  } = props;

  // Layout effects, because the inputs feed render-time computeds.
  useLayoutEffect(() => {
    api.setCode(code);
  }, [api, code]);
  useLayoutEffect(() => {
    api.setDbSchemas(dbSchemas);
  }, [api, dbSchemas]);
  useLayoutEffect(() => {
    api.setDefaultCollection(defaultCollection);
  }, [api, defaultCollection]);
  useLayoutEffect(() => {
    api.setConnectionId(connectionId);
  }, [api, connectionId]);
  useLayoutEffect(() => {
    api.setDbName(dbName);
  }, [api, dbName]);
  useLayoutEffect(() => {
    api.setInitialBuilderStages(initialBuilderStages);
  }, [api, initialBuilderStages]);
  useLayoutEffect(() => {
    api.setInitialBuilderCollectionName(initialBuilderCollectionName);
  }, [api, initialBuilderCollectionName]);

  // Passive effect: `onChange` re-pushes on identity change.
  useEffect(() => {
    api.setOnChange(onChange);
  }, [api, onChange]);

  // Passive, so all layout input pushes have run first.
  useEffect(() => {
    void api.seed();
  }, [api]);

  // A DOM listener that steps aside for a focused text field.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      // Lower-cased, because with Shift held the browser reports `'Z'`, and Ctrl+Shift+Z is the
      // redo chord the tooltip names. Ctrl+Y is the other redo chord.
      const key = e.key.toLowerCase();
      if (key !== 'z' && key !== 'y') return;
      // A stage editor, the collection field, the stage filter and the Lookup Helper each keep
      // their own undo, so Ctrl+Z there must not undo a pipeline change.
      if (focusInTextField(e.target)) return;
      e.preventDefault();
      if (key === 'y' || e.shiftKey) api.redo();
      else api.undo();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [api]);

  const collectionName = useValue(api.collectionName);
  const collectionOptions = useValue(api.collectionOptions);
  const stages = useValue(api.stages);
  const stageIds = useValue(api.stageIds);
  const enabledCount = useValue(api.enabledCount);
  const canUndo = useValue(api.canUndo);
  const canRedo = useValue(api.canRedo);
  const fieldPaths = useValue(api.fieldPaths);
  const fieldPathsPerStage = useValue(api.fieldPathsPerStage);
  const enumValues = useValue(api.enumValues);
  const indexedFields = useValue(api.indexedFields);
  const collectionIndexes = useValue(api.collectionIndexes);
  const dbSchemasValue = useValue(api.dbSchemas);
  const previewResults = useValue(api.previewResults);
  const previewLoadingId = useValue(api.previewLoadingId);
  const isPreviewRunning = useValue(api.isPreviewRunning);
  const autoPreview = useValue(api.autoPreview);
  const sampleLimit = useValue(api.sampleLimit);
  const showCodePanel = useValue(api.showCodePanel);
  const codePanelSize = useValue(api.codePanelSize);
  const codePanelCode = useValue(api.codePanelCode);
  const unreadableCode = useValue(api.unreadableCode);
  const stageSearch = useValue(api.stageSearch);
  const matchingStageIds = useValue(api.matchingStageIds);
  const isWriteProtected = useValue(api.isWriteProtected);
  const hasDestructiveStages = useValue(api.hasDestructiveStages);
  const serverVersion = useValue(api.serverVersion);

  return useMemo<AggregationBuilderController>(
    () => ({
      collectionName,
      onCollectionChange: (name: string) => api.onCollectionChange(name),
      collectionOptions,

      stages,
      stageIds,
      enabledCount,
      onAddStage: (operator: string) => api.onAddStage(operator),
      onAddStageAt: (operator: string, index: number) => api.onAddStageAt(operator, index),
      onUpdateStage: (id: string, updates: Partial<PipelineStage>) =>
        api.onUpdateStage(id, updates),
      onRemoveStage: (id: string) => api.onRemoveStage(id),
      onDuplicateStage: (id: string) => api.onDuplicateStage(id),
      onMoveStage: (id: string, direction: 'up' | 'down') => api.onMoveStage(id, direction),
      onDragEnd: (event) => api.onDragEnd(event),

      onCollapseAll: () => api.onCollapseAll(),
      onExpandAll: () => api.onExpandAll(),
      onEnableAll: () => api.onEnableAll(),
      onDisableAll: () => api.onDisableAll(),
      onClearAll: () => api.onClearAll(),

      canUndo,
      canRedo,
      onUndo: () => api.undo(),
      onRedo: () => api.redo(),

      fieldPaths,
      fieldPathsPerStage,
      enumValues,
      indexedFields,
      collectionIndexes,
      dbSchemas: dbSchemasValue,
      relationshipHints,

      previewResults,
      previewLoadingId,
      isPreviewRunning,
      onRunToStage: (index: number) => {
        void api.runToStage(index);
      },
      onStopPreview: () => api.stopPreview(),
      onOpenStageInNewTab: (index: number) => {
        void api.openStageInNewTab(index);
      },
      autoPreview,
      onAutoPreviewToggle: () => api.onAutoPreviewToggle(),
      sampleLimit,
      onSampleLimitToggle: () => api.onSampleLimitToggle(),

      showCodePanel,
      onCodePanelToggle: () => api.onCodePanelToggle(),
      codePanelSize,
      onCodePanelResize: (size: number) => api.onCodePanelResize(size),
      codePanelCode,
      onCopyCode: () => api.onCopyCode(),
      unreadableCode,

      stageSearch,
      onStageSearchChange: (value: string) => api.onStageSearchChange(value),
      matchingStageIds,

      isWriteProtected,
      hasDestructiveStages,
      serverVersion,

      onEditAsCode: (stageId?: string) => api.onEditAsCode(stageId),
      onApplyTemplate: (templateStages) => api.onApplyTemplate(templateStages)
    }),
    [
      api,
      collectionName,
      collectionOptions,
      stages,
      stageIds,
      enabledCount,
      canUndo,
      canRedo,
      fieldPaths,
      fieldPathsPerStage,
      enumValues,
      indexedFields,
      collectionIndexes,
      dbSchemasValue,
      relationshipHints,
      previewResults,
      previewLoadingId,
      isPreviewRunning,
      autoPreview,
      sampleLimit,
      showCodePanel,
      codePanelSize,
      codePanelCode,
      unreadableCode,
      stageSearch,
      matchingStageIds,
      isWriteProtected,
      hasDestructiveStages,
      serverVersion
    ]
  );
}
