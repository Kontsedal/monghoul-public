import type { DbSchema } from '@renderer/editor/mongodb/types';
import type { SortEnd } from '@renderer/platform/viewTypes';
import type { RelationshipHint } from '@shared/databaseMap/databaseMap';
import type { PipelineStage } from './codegen/pipelineCodegen';
/**
 * The per-stage preview result. Defined here rather than in `stagePreview.tsx` because the
 * controller and its stage-actions module are logic and may not import a view file. The component
 * re-exports it.
 */
export interface PreviewResult {
  success: boolean;
  data?: unknown[];
  error?: string;
  executionTimeMs?: number;
  /**
   * The target stage's body when the preview ran. `isPreviewStale` compares it with the body the
   * stage has now, so a card can say its documents are out of date.
   */
  forBody?: string;
  /**
   * True when the output cap's `$limit` was appended and the preview filled it. The count is then
   * a floor, not a total: the stage returned at least this many documents.
   */
  capped?: boolean;
  /**
   * On a failure: the earlier stage the error message names (`findNamedEarlierStage`), so the
   * box can say which stage to look at when it is not the one that was run.
   */
  namedStage?: { index: number; operator: string };
}

export type AggregationBuilderController = {
  // Collection
  collectionName: string;
  /** The Database Map's relationships of this database, for the `$lookup` stages. */
  relationshipHints: readonly RelationshipHint[];
  onCollectionChange: (name: string) => void;
  collectionOptions: Array<{ value: string; label: string }>;

  // Pipeline stages
  stages: PipelineStage[];
  stageIds: string[];
  enabledCount: number;
  /** Appends a stage and returns its id. */
  onAddStage: (operator: string) => string;
  onAddStageAt: (operator: string, index: number) => void;
  onUpdateStage: (id: string, updates: Partial<PipelineStage>) => void;
  onRemoveStage: (id: string) => void;
  onDuplicateStage: (id: string) => void;
  onMoveStage: (id: string, direction: 'up' | 'down') => void;
  onDragEnd: (event: SortEnd) => void;

  // Bulk actions
  onCollapseAll: () => void;
  onExpandAll: () => void;
  onEnableAll: () => void;
  onDisableAll: () => void;
  onClearAll: () => void;

  // Undo/redo
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;

  // Schema/fields
  fieldPaths: string[];
  fieldPathsPerStage: string[][];
  enumValues: Map<string, string[]>;
  indexedFields: Set<string> | undefined;
  collectionIndexes: Array<{ name: string; keys: Record<string, number> }> | undefined;
  dbSchemas: DbSchema[];

  // Preview
  previewResults: Record<string, PreviewResult>;
  previewLoadingId: string | null;
  isPreviewRunning: boolean;
  onRunToStage: (index: number) => void;
  /** Stops the running preview, from its row. */
  onStopPreview: () => void;
  /** Opens the pipeline down to a stage in a new query tab. */
  onOpenStageInNewTab: (index: number) => void;
  autoPreview: boolean;
  onAutoPreviewToggle: () => void;
  sampleLimit: boolean;
  onSampleLimitToggle: () => void;

  // Code panel
  showCodePanel: boolean;
  onCodePanelToggle: () => void;
  /** The code panel's width in percent, kept across builders. */
  codePanelSize: number;
  /** A drag of the code panel's edge ended at `size` percent. */
  onCodePanelResize: (size: number) => void;
  /** The generated code, formatted for display. Copy copies the same text. */
  codePanelCode: string;
  onCopyCode: () => void;
  /**
   * The tab's code when the builder could not read it as a pipeline, until the first edit
   * replaces it. The view names it in a notice.
   */
  unreadableCode: string | null;

  // Stage search
  stageSearch: string;
  onStageSearchChange: (value: string) => void;
  matchingStageIds: Set<string> | null;

  // Write protection
  isWriteProtected: boolean;
  hasDestructiveStages: boolean;
  serverVersion: string | undefined;

  // Actions
  /**
   * Switch this tab to the code editor, through the one mode-switch route. With a stage id, the
   * code editor opens at that stage.
   */
  onEditAsCode: (stageId?: string) => void;
  onApplyTemplate: (stages: Array<{ operator: string; body: string }>) => void;
};
