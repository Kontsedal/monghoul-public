import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy
} from '@dnd-kit/sortable';
import { ToolbarButton } from '@renderer/components/toolbarButton';
// `editor/lazy`, not the `@renderer/editor` barrel — see `editor/lazy.tsx`.
import { LazyCodePreviewPanel } from '@renderer/editor/lazy';
import { hintsHold } from '@renderer/editor/mongodb/completion/relationshipCompletions';
import type { AggregationBuilderController } from '@renderer/features/mongodbQuery/aggregationBuilder/aggregationBuilder.types';
import { useContainerWidth } from '@renderer/hooks/useContainerWidth';
import { AlertBox } from '@renderer/primitives/feedback/alertBox';
import { Button } from '@renderer/primitives/form/button';
import { ResizablePanelHandle } from '@renderer/primitives/layout/resizablePanel';
import { memo, useCallback, useState } from 'react';
import { MdArrowBack, MdContentCopy } from 'react-icons/md';
import { Group, Panel } from 'react-resizable-panels';
import { AddStageMenu } from './addStageMenu';
import { BuilderHeader } from './builderHeader';
import { PipelineStageCard } from './stageCard/pipelineStageCard';
import { EmptyPipeline } from './templateList';

export const AggregationBuilderView = memo(function AggregationBuilderView({
  controller
}: {
  controller: AggregationBuilderController;
}) {
  const {
    collectionName,
    stages,
    stageIds,
    onAddStage,
    onAddStageAt,
    onUpdateStage,
    onRemoveStage,
    onDuplicateStage,
    onMoveStage,
    onDragEnd,
    fieldPaths,
    fieldPathsPerStage,
    enumValues,
    indexedFields,
    collectionIndexes,
    dbSchemas,
    relationshipHints,
    previewResults,
    previewLoadingId,
    isPreviewRunning,
    onRunToStage,
    onStopPreview,
    onOpenStageInNewTab,
    showCodePanel,
    onCodePanelToggle,
    codePanelSize,
    onCodePanelResize,
    codePanelCode,
    onCopyCode,
    matchingStageIds,
    isWriteProtected,
    serverVersion,
    unreadableCode,
    onEditAsCode,
    onApplyTemplate
  } = controller;

  // DnD sensors are DOM-bound — stay in view
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  // Two measurements, because they answer two questions. The header spans the whole builder;
  // the rows get only what the code panel leaves them. Measuring the builder for both kept wide
  // rows in a 280px column whenever the panel was open.
  const { isSmall: isCompact, containerRef: builderRef } = useContainerWidth(550);
  const { isSmall: isListCompact, containerRef: listRef } = useContainerWidth(550);

  /**
   * The stage whose editor takes the focus when it mounts: the first stage, added from the empty
   * pipeline. The menu cannot give the focus back to its trigger, because the stage list replaces
   * the empty state and the trigger goes with it. The editor clears it once it has the focus, so a
   * later remount of that editor does not take it again.
   */
  const [focusStageId, setFocusStageId] = useState<string | null>(null);
  const clearFocusStage = useCallback(() => setFocusStageId(null), []);

  return (
    <div
      ref={builderRef}
      className="flex flex-col h-full overflow-hidden"
      data-testid="agg-builder"
    >
      <BuilderHeader controller={controller} isCompact={isCompact} />

      <div
        className="flex-1 overflow-hidden"
        style={{ backgroundColor: 'var(--color-background)' }}
      >
        {showCodePanel && isCompact ? (
          // Too narrow for two columns: the code takes the whole builder, with a way back.
          <CodePanel code={codePanelCode} onCopyCode={onCopyCode} onBack={onCodePanelToggle} />
        ) : (
          <Group
            orientation="horizontal"
            className="h-full"
            // Only a drag is the user's width; the panel opening is not saved.
            onLayoutChanged={(layout, meta) => {
              const size = layout['agg-code'];
              if (meta.isUserInteraction && size !== undefined) onCodePanelResize(size);
            }}
          >
            <Panel id="agg-stages" minSize="40%">
              <div
                ref={listRef}
                className="h-full min-w-0 overflow-y-auto"
                style={{ scrollbarGutter: 'stable' }}
              >
                {/* The full width, left-aligned, so wide windows are not left with gutters. */}
                <div className="p-3">
                  {unreadableCode !== null && (
                    <UnreadableCodeNotice code={unreadableCode} onEditAsCode={onEditAsCode} />
                  )}
                  {stages.length === 0 ? (
                    <EmptyPipeline
                      collectionName={collectionName}
                      serverVersion={serverVersion}
                      onApplyTemplate={onApplyTemplate}
                      addStage={
                        <AddStageMenu
                          onAdd={(operator) => setFocusStageId(onAddStage(operator))}
                          returnFocus={false}
                          isWriteProtected={isWriteProtected}
                          serverVersion={serverVersion}
                          variant="primary"
                          data-testid="agg-add-stage-btn"
                        />
                      }
                    />
                  ) : (
                    /* The outline: one surface, one row per stage, divided by hairlines. */
                    <div
                      className="border rounded-lg overflow-hidden"
                      style={{ borderColor: 'var(--color-border)' }}
                      data-testid="agg-stage-outline"
                    >
                      <DndContext
                        sensors={sensors}
                        collisionDetection={closestCenter}
                        onDragEnd={onDragEnd}
                      >
                        <SortableContext items={stageIds} strategy={verticalListSortingStrategy}>
                          {stages.map((stage, index) => (
                            <div key={stage.id} data-testid={`agg-stage-${index}`}>
                              <PipelineStageCard
                                stage={stage}
                                index={index}
                                totalStages={stages.length}
                                onUpdate={onUpdateStage}
                                onRemove={onRemoveStage}
                                onDuplicate={onDuplicateStage}
                                onMove={onMoveStage}
                                onAddStageAt={onAddStageAt}
                                onEditAsCode={onEditAsCode}
                                onRunToStage={onRunToStage}
                                onStopPreview={onStopPreview}
                                onOpenInNewTab={onOpenStageInNewTab}
                                isRunning={isPreviewRunning}
                                fieldPaths={fieldPathsPerStage[index] ?? fieldPaths}
                                enumValues={enumValues}
                                indexedFields={indexedFields}
                                indexes={collectionIndexes}
                                dbSchemas={dbSchemas}
                                collectionName={collectionName}
                                relationshipHints={
                                  hintsHold(
                                    stages
                                      .slice(0, index)
                                      .filter((s) => s.enabled)
                                      .map((s) => s.operator),
                                    []
                                  )
                                    ? relationshipHints
                                    : undefined
                                }
                                previewResult={previewResults[stage.id]}
                                isPreviewLoading={previewLoadingId === stage.id}
                                isWriteProtected={isWriteProtected}
                                serverVersion={serverVersion}
                                isCompact={isListCompact}
                                // A match is marked, and the rest stay as they are. Dimming
                                // the others would put them under the contrast floor.
                                isFilterMatch={matchingStageIds?.has(stage.id) === true}
                                autoFocusEditor={stage.id === focusStageId}
                                onEditorAutoFocus={clearFocusStage}
                              />
                            </div>
                          ))}
                        </SortableContext>
                      </DndContext>
                      <div className="border-t" style={{ borderColor: 'var(--color-border)' }}>
                        <AddStageMenu
                          onAdd={onAddStage}
                          isWriteProtected={isWriteProtected}
                          serverVersion={serverVersion}
                          variant="row"
                          data-testid="agg-add-stage-btn"
                        />
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </Panel>

            {showCodePanel && (
              <>
                <ResizablePanelHandle direction="horizontal" />
                <Panel id="agg-code" defaultSize={`${codePanelSize}%`} minSize="18%" maxSize="60%">
                  <CodePanel code={codePanelCode} onCopyCode={onCopyCode} />
                </Panel>
              </>
            )}
          </Group>
        )}
      </div>
    </div>
  );
});

/**
 * The tab's code is not a pipeline the builder can hold, so the first edit replaces it. The notice
 * shows that code before the edit writes, and the controller drops the notice when the edit writes.
 * It is a notice and not a refusal of the switch, because the builder is how a user starts a
 * pipeline from such code. A plain `find()` chain, which every collection tab opens with, reads as
 * its stages and shows no notice (`findAsPipeline.ts`).
 */
function UnreadableCodeNotice({ code, onEditAsCode }: { code: string; onEditAsCode: () => void }) {
  return (
    <div className="mb-3">
      <AlertBox
        variant="warning"
        title="The builder cannot read this tab's code."
        data-testid="agg-unreadable-code"
      >
        Your first edit here replaces it with the pipeline below.
        <pre className="mt-1.5 max-h-24 overflow-auto px-2 py-1.5 rounded font-mono text-11 whitespace-pre bg-background text-foreground border border-border">
          {code.trim()}
        </pre>
        <div className="mt-2">
          <Button variant="secondary" size="xs" onClick={() => onEditAsCode()}>
            Back to Code Editor
          </Button>
        </div>
      </AlertBox>
    </div>
  );
}

/**
 * The generated pipeline, read-only, with Copy. Beside the stages it is a resizable column; in a
 * builder too narrow for two columns it is the whole builder, and `onBack` returns to the stages.
 */
function CodePanel({
  code,
  onCopyCode,
  onBack
}: {
  code: string;
  onCopyCode: () => void;
  onBack?: () => void;
}) {
  return (
    <div className="h-full overflow-hidden flex flex-col" data-testid="agg-code-panel">
      <div
        className="pl-3 pr-1.5 h-8 text-11 font-medium border-b shrink-0 flex items-center gap-1.5"
        style={{
          color: 'var(--color-foreground-secondary)',
          borderColor: 'var(--color-border)',
          backgroundColor: 'var(--color-background-secondary)'
        }}
      >
        {onBack && (
          <ToolbarButton
            onClick={onBack}
            title="Back to the stages"
            aria-label="Back to the stages"
            data-testid="agg-code-back"
          >
            <MdArrowBack size={14} aria-hidden="true" />
          </ToolbarButton>
        )}
        <span className="flex-1 min-w-0 truncate">Generated code</span>
        <ToolbarButton
          onClick={onCopyCode}
          title="Copy the generated code to the clipboard"
          data-testid="agg-code-copy"
        >
          <MdContentCopy size={13} aria-hidden="true" />
          <span className="text-10 font-medium">Copy</span>
        </ToolbarButton>
      </div>
      <div className="flex-1 overflow-hidden">
        <LazyCodePreviewPanel code={code} />
      </div>
    </div>
  );
}
