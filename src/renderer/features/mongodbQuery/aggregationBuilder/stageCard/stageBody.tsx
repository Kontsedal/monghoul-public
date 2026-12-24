import { SilentRecoveryBoundary } from '@renderer/components/errorBoundary';
// `editor/lazy`, not the `@renderer/editor` barrel — see `editor/lazy.tsx`. `DbSchema` is
// type-only and erased, so it stays on the types module.
import { LazyStageEditor } from '@renderer/editor/lazy';
import type { DbSchema } from '@renderer/editor/mongodb/types';
import { isPreviewStale } from '@renderer/features/mongodbQuery/aggregationBuilder/aggregationBuilder.preview';
import type { PipelineStage } from '@renderer/features/mongodbQuery/aggregationBuilder/codegen/pipelineCodegen';
import type { RelationshipHint } from '@shared/databaseMap/databaseMap';
import { MdErrorOutline } from 'react-icons/md';
import { LookupHelper } from './lookupHelper';
import { type PreviewResult, StagePreview } from './stagePreview';

/** The stages whose body is one scalar, which get a one-line editor. */
const SCALAR_STAGES = new Set(['$limit', '$skip', '$count']);

/**
 * An open stage row's body: the Lookup Helper on a `$lookup`, the editor, a syntax error, and the
 * preview. It shows only while the row is open, so Collapse all folds the previews too.
 */
export function StageBody({
  stage,
  onBodyChange,
  onRunPreview,
  fieldPaths,
  enumValues,
  indexedFields,
  indexes,
  dbSchemas,
  collectionName,
  relationshipHints,
  validationError,
  previewResult,
  isPreviewLoading,
  onOpenInNewTab,
  autoFocus,
  onAutoFocus
}: {
  stage: PipelineStage;
  onBodyChange: (body: string) => void;
  onRunPreview: () => void;
  fieldPaths: string[];
  enumValues: Map<string, string[]>;
  indexedFields?: Set<string>;
  indexes?: { name: string; keys: Record<string, number> }[];
  dbSchemas: DbSchema[];
  collectionName?: string;
  relationshipHints?: readonly RelationshipHint[];
  validationError: string | null;
  previewResult?: PreviewResult;
  isPreviewLoading: boolean;
  /** Opens the pipeline down to this stage in a new query tab. */
  onOpenInNewTab?: () => void;
  /** The editor takes the focus when it mounts. */
  autoFocus?: boolean;
  onAutoFocus?: () => void;
}) {
  return (
    <div className="border-t" style={{ borderColor: 'var(--color-border)' }}>
      {stage.operator === '$lookup' && (
        // Indented to the editor's column, so the form and the code it writes line up.
        <div className="pl-6">
          <LookupHelper
            body={stage.body}
            onChange={onBodyChange}
            dbSchemas={dbSchemas}
            fieldPaths={fieldPaths}
            source={collectionName ?? null}
            relationshipHints={relationshipHints}
          />
        </div>
      )}
      {/* Flush with the row, and indented to the operator's column. */}
      <div className="pl-8 pr-2 py-1">
        <SilentRecoveryBoundary>
          <LazyStageEditor
            key={stage.operator}
            value={stage.body}
            onChange={onBodyChange}
            /**
             * A FLOOR, not a height — the editor grows with its content up to 300px
             * (`stageEditor.tsx`'s `onDidContentSizeChange`). 56 is two lines plus the padding,
             * which is what most `$match`es are.
             */
            height={SCALAR_STAGES.has(stage.operator) ? 36 : 56}
            stageOperator={stage.operator}
            fieldPaths={fieldPaths}
            enumValues={enumValues}
            indexedFields={indexedFields}
            indexes={indexes}
            collectionNames={dbSchemas.map((s) => s.collectionName)}
            collectionName={collectionName ?? null}
            relationshipHints={relationshipHints}
            onRunPreview={onRunPreview}
            autoFocus={autoFocus}
            onAutoFocus={onAutoFocus}
          />
        </SilentRecoveryBoundary>
      </div>

      {validationError && (
        <div
          className="flex items-start gap-1.5 pl-8 pr-3 py-1 border-t"
          style={{
            borderColor: 'var(--color-border)',
            backgroundColor: 'var(--color-background-secondary)'
          }}
        >
          <MdErrorOutline
            size={12}
            aria-hidden="true"
            style={{ color: 'var(--color-error)', flexShrink: 0, marginTop: 2 }}
          />
          <span
            className="text-11 leading-snug break-words"
            style={{ color: 'var(--color-error)' }}
          >
            {validationError}
          </span>
        </div>
      )}

      <StagePreview
        result={previewResult}
        isLoading={isPreviewLoading}
        stale={isPreviewStale(previewResult, stage)}
        onOpenInNewTab={onOpenInNewTab}
      />
    </div>
  );
}
