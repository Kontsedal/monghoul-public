import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { HoverPopover } from '@renderer/components/hoverPopover';
import type { DbSchema } from '@renderer/editor/mongodb/types';
import {
  facetSummary,
  readFacetBranches
} from '@renderer/features/mongodbQuery/aggregationBuilder/codegen/facetBranches';
import { readLookupBody } from '@renderer/features/mongodbQuery/aggregationBuilder/codegen/lookupFields';
import type { PipelineStage } from '@renderer/features/mongodbQuery/aggregationBuilder/codegen/pipelineCodegen';
import type { StageBodyProblem } from '@renderer/features/mongodbQuery/aggregationBuilder/stageCard/stageBodyCheck';
import {
  getStageDefinition,
  meetsMinVersion,
  STAGE_DEFINITIONS
} from '@renderer/features/mongodbQuery/aggregationBuilder/stageDefinitions';
import { Badge } from '@renderer/primitives/display/badge';
import { Select } from '@renderer/primitives/form/select';
import { cn } from '@renderer/utils/cn';
import type { RelationshipHint } from '@shared/databaseMap/databaseMap';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MdDragIndicator, MdLock, MdWarning } from 'react-icons/md';
import { StageBody } from './stageBody';
import type { PreviewResult } from './stagePreview';
import { StageRowActions } from './stageRowActions';
import { StageStateSlot } from './stageStateSlot';

interface PipelineStageCardProps {
  stage: PipelineStage;
  index: number;
  totalStages: number;
  onUpdate: (id: string, updates: Partial<PipelineStage>) => void;
  onRemove: (id: string) => void;
  onDuplicate: (id: string) => void;
  onMove: (id: string, direction: 'up' | 'down') => void;
  onAddStageAt?: (operator: string, index: number) => void;
  /** Leaves the builder for the code editor, at this stage. Offered on stages too nested for a row. */
  onEditAsCode?: (stageId: string) => void;
  onRunToStage: (index: number) => void;
  /** Stops this stage's preview while it runs. */
  onStopPreview?: () => void;
  /** Opens the pipeline down to this stage in a new query tab. */
  onOpenInNewTab?: (index: number) => void;
  isRunning: boolean;
  fieldPaths: string[];
  enumValues: Map<string, string[]>;
  indexedFields?: Set<string>;
  indexes?: { name: string; keys: Record<string, number> }[];
  dbSchemas: DbSchema[];
  /** The collection the pipeline runs on, and the map's relationships that hold at this stage. */
  collectionName?: string;
  relationshipHints?: readonly RelationshipHint[];
  previewResult?: PreviewResult;
  isPreviewLoading: boolean;
  isWriteProtected?: boolean;
  serverVersion?: string;
  isCompact?: boolean;
  /** The stage filter matched this stage. */
  isFilterMatch?: boolean;
  /** The body editor takes the focus when it mounts. For a stage added from the empty pipeline. */
  autoFocusEditor?: boolean;
  /** Called once the body editor took the focus because of `autoFocusEditor`. */
  onEditorAutoFocus?: () => void;
}

/**
 * The operator list, gated by the server's version the way the stage picker is, so an
 * unsupported stage does not show up only when it runs. The stage's own operator stays choosable,
 * so a pipeline loaded from elsewhere still shows it.
 */
function operatorOptions(serverVersion: string | undefined, current: string) {
  return STAGE_DEFINITIONS.map((s) => {
    const unsupported =
      !!s.minVersion && !!serverVersion && !meetsMinVersion(serverVersion, s.minVersion);
    return {
      value: s.operator,
      label: s.label,
      description: unsupported ? `Needs MongoDB ${s.minVersion}` : s.description,
      disabled: unsupported && s.operator !== current
    };
  });
}

const noopAddStageAt = () => {};

/**
 * One stage, as a row of the builder's outline: its number, operator and body on one line, its
 * state in words, and its controls. Opening the row shows the editor and the preview under it.
 * A collapsed row is 32px, so a fifteen-stage pipeline fits on one screen.
 */
export const PipelineStageCard = memo(
  ({
    stage,
    index,
    totalStages,
    onUpdate,
    onRemove,
    onDuplicate,
    onMove,
    onAddStageAt = noopAddStageAt,
    onEditAsCode,
    onRunToStage,
    onStopPreview,
    onOpenInNewTab,
    isRunning,
    fieldPaths,
    enumValues,
    indexedFields,
    indexes,
    dbSchemas,
    collectionName,
    relationshipHints,
    previewResult,
    isPreviewLoading,
    isWriteProtected,
    serverVersion,
    isCompact,
    isFilterMatch,
    autoFocusEditor,
    onEditorAutoFocus
  }: PipelineStageCardProps) => {
    const [bodyProblem, setBodyProblem] = useState<StageBodyProblem | null>(null);
    const bodyRef = useRef(stage.body);
    bodyRef.current = stage.body; // Keep in sync with parent (undo/redo, load)
    const validationTimeoutRef = useRef<ReturnType<typeof setTimeout>>(undefined);

    /**
     * The stage body as one line, for the collapsed row. Empty (and the bare `{}` template a
     * new stage starts on) falls back to the operator's description — there is nothing to show
     * yet, and `{}` is not information.
     */
    const bodySummary = useMemo(() => {
      const flat = stage.body.replace(/\s+/g, ' ').trim();
      return flat === '' || flat === '{}' || flat === '{ }' ? null : flat;
    }, [stage.body]);

    const definition = getStageDefinition(stage.operator);
    const stageOptions = useMemo(
      () => operatorOptions(serverVersion, stage.operator),
      [serverVersion, stage.operator]
    );
    /** A `$facet` row names its branches: its body on one line is a wall of brackets. */
    const facet = useMemo(
      () => (stage.operator === '$facet' ? readFacetBranches(stage.body) : null),
      [stage.operator, stage.body]
    );
    /** Nested enough that the code editor is the better place to work on it. */
    const isNested =
      stage.operator === '$facet' ||
      (stage.operator === '$lookup' && readLookupBody(stage.body).otherKeys.includes('pipeline'));

    // Debounced check: the syntax, an empty body, and the kind of value the operator takes. The
    // check module carries the parser, so it loads on the first check and not with the tab.
    useEffect(() => {
      let current = true;
      if (validationTimeoutRef.current) clearTimeout(validationTimeoutRef.current);
      validationTimeoutRef.current = setTimeout(() => {
        void import('@renderer/features/mongodbQuery/aggregationBuilder/stageCard/stageBodyCheck')
          .then(({ checkStageBody }) => {
            if (current) setBodyProblem(checkStageBody(stage.operator, stage.body));
          })
          // A chunk that failed to load leaves the row unchecked; the run still reports errors.
          .catch(() => {});
      }, 600);
      return () => {
        current = false;
        if (validationTimeoutRef.current) clearTimeout(validationTimeoutRef.current);
      };
    }, [stage.operator, stage.body]);

    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
      id: stage.id
    });

    const handleOperatorChange = useCallback(
      (operator: string) => {
        const def = getStageDefinition(operator);
        const oldDef = getStageDefinition(stage.operator);
        const currentBody = bodyRef.current;
        const isDefault = currentBody.trim() === (oldDef?.template || '{}').trim();
        onUpdate(stage.id, {
          operator,
          body: isDefault ? def?.template || '{}' : currentBody
        });
      },
      [stage.id, stage.operator, onUpdate]
    );

    const handleBodyChange = useCallback(
      (body: string) => {
        bodyRef.current = body;
        onUpdate(stage.id, { body });
      },
      [stage.id, onUpdate]
    );

    const handleRunPreview = useCallback(() => {
      if (!isRunning && stage.enabled) {
        onRunToStage(index);
      }
    }, [isRunning, stage.enabled, onRunToStage, index]);

    const summary =
      (stage.collapsed && facet && facet.length > 0 && facetSummary(facet)) ||
      (stage.collapsed && bodySummary) ||
      definition?.description;

    return (
      <div
        ref={setNodeRef}
        style={{
          transform: CSS.Transform.toString(transform),
          transition,
          opacity: isDragging ? 0.5 : 1,
          zIndex: isDragging ? 100 : ('auto' as const),
          position: 'relative',
          backgroundColor: 'var(--color-background)'
        }}
        className={cn(
          index > 0 && 'border-t border-[var(--color-border)]',
          // A filter match is marked inside the row's own edge; the rest stay as they are.
          isFilterMatch && 'outline outline-2 -outline-offset-2 outline-[var(--color-primary)]'
        )}
        data-filter-match={isFilterMatch || undefined}
        {...attributes}
      >
        <div
          /* `flex-wrap` as the backstop, and the operator selector gets a floor, so the one thing
             naming the row stays readable in a 280px panel. */
          className={cn(
            'stage-header flex flex-wrap items-center gap-1.5 min-h-8 pl-0.5 pr-1 py-1 select-none transition-colors',
            // No hover wash on a collapsed row: the row is not a control, only its buttons are, and
            // on `--color-hover` the state slot's warning and error words fall to 4.28-4.36:1.
            !stage.collapsed && 'bg-background-secondary'
          )}
        >
          {/* Drag Handle — a real <button> rather than a `div role="button"`, which is also what
              dnd-kit's keyboard sensor wants something focusable for. */}
          <button
            type="button"
            {...listeners}
            aria-label="Drag to reorder"
            className="cursor-grab active:cursor-grabbing p-0.5 rounded transition-colors text-foreground-tertiary hover:text-foreground-secondary"
          >
            <MdDragIndicator size={16} aria-hidden="true" />
          </button>

          <span
            className="w-4 shrink-0 text-right text-11 font-mono font-semibold tabular-nums"
            style={{ color: 'var(--color-foreground-secondary)' }}
          >
            {index + 1}
          </span>

          {/* The operator heads the row, so it reads as a title and shows a field's edge only
              under the pointer. `min-w-24`, so the summary yields before the operator does. */}
          <div className="min-w-24">
            <Select
              aria-label="Stage operator"
              options={stageOptions}
              value={stage.operator}
              onChange={handleOperatorChange}
              selectSize="xs"
              variant="ghost"
              triggerClassName="text-12 font-mono font-semibold"
              disableFocusRing
            />
          </div>

          {/* Collapsed, the body on one line; open, the operator's description, since the body is
              right below. Whatever is on screen is what the tooltip carries. */}
          {!isCompact ? (
            <span
              className={cn(
                'stage-description text-11 truncate flex-1 min-w-0',
                stage.collapsed && bodySummary && !facet?.length && 'font-mono'
              )}
              style={{
                color: stage.enabled
                  ? 'var(--color-foreground-secondary)'
                  : 'var(--color-foreground-tertiary)'
              }}
              title={summary}
            >
              {summary}
            </span>
          ) : (
            <div className="flex-1" />
          )}

          {definition?.destructive && (
            <div className="flex items-center gap-1 shrink-0">
              {isWriteProtected && (
                <Badge
                  variant="warning"
                  icon={<MdLock size={10} aria-hidden="true" />}
                  title="Write-protected connection"
                >
                  {!isCompact && 'Protected'}
                </Badge>
              )}
              <HoverPopover
                delay={300}
                minWidth={220}
                content={
                  <div
                    className="text-11 leading-relaxed whitespace-pre-line"
                    style={{ color: 'var(--color-foreground-tertiary)' }}
                  >
                    {
                      'This stage writes data to a collection. $out replaces the entire target collection. $merge inserts or updates documents.\n\nWrites only occur when you execute the full pipeline — stage previews are safe unless the preview includes this stage.'
                    }
                  </div>
                }
              >
                <MdWarning
                  size={14}
                  aria-label="Writes to a collection"
                  style={{ color: 'var(--color-warning)', cursor: 'help' }}
                />
              </HoverPopover>
            </div>
          )}

          <StageStateSlot
            stage={stage}
            previewResult={previewResult}
            isPreviewLoading={isPreviewLoading}
            bodyProblem={bodyProblem}
          />

          <StageRowActions
            stage={stage}
            index={index}
            totalStages={totalStages}
            isRunning={isRunning}
            isCompact={isCompact}
            isWriteProtected={isWriteProtected}
            serverVersion={serverVersion}
            onRun={handleRunPreview}
            onStop={isPreviewLoading ? onStopPreview : undefined}
            onToggleEnabled={() => onUpdate(stage.id, { enabled: !stage.enabled })}
            onToggleCollapsed={() => onUpdate(stage.id, { collapsed: !stage.collapsed })}
            onDuplicate={onDuplicate}
            onRemove={onRemove}
            onMove={onMove}
            onAddStageAt={onAddStageAt}
            onEditAsCode={isNested && onEditAsCode ? () => onEditAsCode(stage.id) : undefined}
          />
        </div>

        {!stage.collapsed && (
          <StageBody
            stage={stage}
            onBodyChange={handleBodyChange}
            onRunPreview={handleRunPreview}
            fieldPaths={fieldPaths}
            enumValues={enumValues}
            indexedFields={indexedFields}
            indexes={indexes}
            dbSchemas={dbSchemas}
            collectionName={collectionName}
            relationshipHints={relationshipHints}
            validationError={bodyProblem?.message ?? null}
            previewResult={previewResult}
            isPreviewLoading={isPreviewLoading}
            onOpenInNewTab={onOpenInNewTab ? () => onOpenInNewTab(index) : undefined}
            autoFocus={autoFocusEditor}
            onAutoFocus={onEditorAutoFocus}
          />
        )}
      </div>
    );
  }
);

PipelineStageCard.displayName = 'PipelineStageCard';
