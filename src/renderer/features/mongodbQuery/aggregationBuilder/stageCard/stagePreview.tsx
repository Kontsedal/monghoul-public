// The result tree's own type label.

import type { PreviewResult } from '@renderer/features/mongodbQuery/aggregationBuilder/aggregationBuilder.types';
import { parseStageError } from '@renderer/features/mongodbQuery/aggregationBuilder/stageError';
import { formatChord } from '@renderer/keybindings/chord';
import { Button } from '@renderer/primitives/form/button';
import {
  formatDisplayValue,
  getDocumentPreview,
  getTypeName,
  isExpandable,
  TypeBadge
} from '@renderer/results/values/extendedJSONDisplay';
import { memo, useCallback, useMemo, useState } from 'react';
import {
  MdCheck,
  MdChevronRight,
  MdContentCopy,
  MdDescription,
  MdErrorOutline,
  MdExpandMore,
  MdOpenInNew,
  MdOutlineCancel,
  MdTimer
} from 'react-icons/md';

export type { PreviewResult };

interface StagePreviewProps {
  result?: PreviewResult;
  isLoading: boolean;
  /** The stage's body changed after this preview ran (`isPreviewStale`). */
  stale?: boolean;
  /**
   * Opens the pipeline down to this stage in a new query tab. It is offered with the
   * documents: the new tab shows every one, where the preview shows ten.
   */
  onOpenInNewTab?: () => void;
}

/** The stage editor's own run chord (`stageEditor.tsx`). */
const RUN_HINT = formatChord('mod+Enter');

/**
 * Says the preview under it no longer matches the stage's body. The documents stay on screen, so
 * the card does not blank while the user types, but they are not presented as current.
 */
const StaleNote = () => (
  <span
    className="text-10 font-medium whitespace-nowrap"
    style={{ color: 'var(--color-warning)' }}
    title={`You changed this stage after the preview ran. ${RUN_HINT} runs it again.`}
    data-testid="stage-preview-stale"
  >
    Out of date · {RUN_HINT}
  </span>
);

/**
 * Says a new run of this preview is on its way. The last answer stays on screen under it, with
 * the documents the user opened still open; it is not presented as current.
 */
const RunningNote = () => (
  <span
    className="inline-flex items-center gap-1 text-10 font-medium whitespace-nowrap"
    style={{ color: 'var(--color-foreground-secondary)' }}
    data-testid="stage-preview-running"
  >
    <span
      className="animate-spin w-2.5 h-2.5 border-2 border-current border-t-transparent rounded-full motion-reduce:animate-none"
      aria-hidden="true"
    />
    Running again
  </span>
);

/** A leaf value as plain text, for the title behind a value the row cuts short. */
const valueTitle = (value: unknown): string => {
  if (value === null) return 'null';
  if (typeof value !== 'object') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return '';
  }
};

/**
 * One preview row's outer element: a `<button>` when it expands, a `<div>` when it does not.
 *
 * A `div role="button" tabIndex={-1}` would be announced as a control that no keyboard reaches,
 * and a row with nothing to expand is not a control at all.
 */
const PreviewRow = ({
  expandable,
  expanded,
  onToggle,
  className,
  style,
  testId,
  children
}: {
  expandable: boolean;
  expanded: boolean;
  onToggle: () => void;
  className: string;
  style: React.CSSProperties;
  testId?: string;
  children: React.ReactNode;
}) =>
  expandable ? (
    <button
      type="button"
      aria-expanded={expanded}
      className={className}
      style={style}
      data-testid={testId}
      onClick={onToggle}
    >
      {children}
    </button>
  ) : (
    <div className={className} style={style}>
      {children}
    </div>
  );

const TreeNode = memo(
  ({
    keyName,
    value,
    depth,
    isArrayItem
  }: {
    keyName: string;
    value: unknown;
    depth: number;
    isArrayItem?: boolean;
  }) => {
    const [expanded, setExpanded] = useState(false);
    const expandable = isExpandable(value);
    const typeName = getTypeName(value);

    const entries = useMemo(() => {
      if (!expandable || !expanded) return [];
      if (Array.isArray(value)) {
        return value.map((item, i) => ({ key: String(i), value: item }));
      }
      return Object.entries(value as Record<string, unknown>).map(([k, v]) => ({
        key: k,
        value: v
      }));
    }, [expandable, expanded, value]);

    const toggle = useCallback(() => setExpanded((prev) => !prev), []);

    const paddingLeft = depth * 16 + 4;

    return (
      <>
        {/* A real <button> when the row expands, a plain <div> when it does not. The hover is a
            class, because an inline background would beat the `hover:` rule. */}
        <PreviewRow
          expandable={expandable}
          expanded={expanded}
          onToggle={toggle}
          // The top two levels only, named by the key they show. A preview is a tree, so naming
          // every depth would mint an id per nested field of every document. Depth 0 is a grouped
          // result's own fields; depth 1 is the fields of an expanded document, which is where a
          // `$lookup`'s joined array shows up.
          testId={depth <= 1 ? `stage-preview-row-${keyName}` : undefined}
          className="flex items-center gap-1 group w-full text-left hover:bg-[color-mix(in_srgb,var(--color-foreground)_4%,transparent)]"
          style={{
            paddingLeft,
            paddingRight: 8,
            height: 24,
            fontSize: 'var(--text-12px)',
            fontFamily: 'var(--font-mono, monospace)',
            cursor: expandable ? 'pointer' : 'default',
            userSelect: 'none'
          }}
        >
          <span style={{ width: 14, flexShrink: 0, display: 'flex', alignItems: 'center' }}>
            {expandable &&
              (expanded ? (
                <MdExpandMore size={14} style={{ color: 'var(--color-foreground-tertiary)' }} />
              ) : (
                <MdChevronRight size={14} style={{ color: 'var(--color-foreground-tertiary)' }} />
              ))}
          </span>

          <span
            style={{
              color: isArrayItem
                ? 'var(--color-foreground-tertiary)'
                : 'var(--color-foreground-secondary)',
              flexShrink: 0
            }}
          >
            {keyName}
          </span>
          <span style={{ color: 'var(--color-foreground-tertiary)', flexShrink: 0 }}>: </span>

          {expandable ? (
            <span
              style={{ color: 'var(--color-foreground-tertiary)', fontSize: 'var(--text-11px)' }}
            >
              {Array.isArray(value)
                ? `[${value.length}]`
                : `{${Object.keys(value as object).length}}`}
            </span>
          ) : (
            // A `title`, so a value the row cuts short can still be read in full.
            <span className="truncate" title={valueTitle(value)}>
              {formatDisplayValue(value)}
            </span>
          )}

          <span style={{ marginLeft: 'auto', flexShrink: 0 }}>
            <TypeBadge type={typeName} compact />
          </span>
        </PreviewRow>

        {expanded &&
          entries.map((entry) => (
            <TreeNode
              key={entry.key}
              keyName={entry.key}
              value={entry.value}
              depth={depth + 1}
              isArrayItem={Array.isArray(value)}
            />
          ))}
      </>
    );
  }
);

TreeNode.displayName = 'TreeNode';

/** Top-level document row, collapsed by default. */
const DocumentNode = memo(({ doc, index }: { doc: Record<string, unknown>; index: number }) => {
  const [expanded, setExpanded] = useState(false);
  const toggle = useCallback(() => setExpanded((prev) => !prev), []);

  const entries = useMemo(() => {
    if (!expanded) return [];
    return Object.entries(doc).map(([k, v]) => ({ key: k, value: v }));
  }, [expanded, doc]);

  const fieldCount = Object.keys(doc).length;
  const preview = useMemo(() => getDocumentPreview(doc, 80), [doc]);

  return (
    <>
      <button
        type="button"
        aria-expanded={expanded}
        // A DOCUMENT row, by its position in the preview. `PreviewRow` below names the FIELD rows
        // inside one, so `stage-preview-doc-0` then `stage-preview-row-customer` opens the first
        // document and then the thing a `$lookup` put in it.
        data-testid={`stage-preview-doc-${index}`}
        className="flex items-center gap-1 w-full text-left hover:bg-[color-mix(in_srgb,var(--color-foreground)_4%,transparent)]"
        style={{
          paddingLeft: 4,
          paddingRight: 8,
          height: 26,
          fontSize: 'var(--text-12px)',
          fontFamily: 'var(--font-mono, monospace)',
          cursor: 'pointer',
          userSelect: 'none',
          borderBottom: '1px solid color-mix(in srgb, var(--color-border) 50%, transparent)'
        }}
        onClick={toggle}
      >
        <span style={{ width: 14, flexShrink: 0, display: 'flex', alignItems: 'center' }}>
          {expanded ? (
            <MdExpandMore size={14} style={{ color: 'var(--color-foreground-tertiary)' }} />
          ) : (
            <MdChevronRight size={14} style={{ color: 'var(--color-foreground-tertiary)' }} />
          )}
        </span>

        <span
          style={{ color: 'var(--color-foreground-secondary)', fontWeight: 500, flexShrink: 0 }}
        >
          [{index}]
        </span>
        {!expanded && preview ? (
          <span
            className="truncate"
            style={{
              color: 'var(--color-foreground-tertiary)',
              fontSize: 'var(--text-11px)',
              marginLeft: 6
            }}
            title={preview}
          >
            {preview}
          </span>
        ) : (
          <span
            style={{
              color: 'var(--color-foreground-tertiary)',
              fontSize: 'var(--text-11px)',
              marginLeft: 6,
              flexShrink: 0
            }}
          >
            {`{${fieldCount} fields}`}
          </span>
        )}

        <span style={{ marginLeft: 'auto', flexShrink: 0 }}>
          <TypeBadge type="Object" compact />
        </span>
      </button>

      {expanded &&
        entries.map((entry) => (
          <TreeNode key={entry.key} keyName={entry.key} value={entry.value} depth={1} />
        ))}
    </>
  );
});

DocumentNode.displayName = 'DocumentNode';

/**
 * A failed stage preview.
 *
 * The root cause is the headline, the advice for the cases we recognise sits under it
 * (`stageError.ts` owns both), the whole original is one click away, and the box takes the
 * warning tone rather than the error one when the user cancelled the preview themselves from the
 * footer. Putting the raw message on one clipped line instead shows the wrapper and hides the
 * cause, given the shape MongoDB actually sends: `PlanExecutor error during aggregation :: caused
 * by :: <the part you need>`.
 */
const StageError = memo(
  ({
    raw,
    stale,
    running,
    namedStage
  }: {
    raw?: string;
    stale?: boolean;
    running?: boolean;
    namedStage?: PreviewResult['namedStage'];
  }) => {
    const [showFull, setShowFull] = useState(false);
    const [copied, setCopied] = useState(false);
    const parsed = useMemo(() => parseStageError(raw), [raw]);

    const cancelled = parsed.kind === 'cancelled';
    const tone = cancelled ? 'var(--color-warning)' : 'var(--color-error)';
    // A preview you stopped yourself is not a fault, so it does not wear the fault glyph either.
    const Icon = cancelled ? MdOutlineCancel : MdErrorOutline;
    const full = (raw ?? '').trim();

    const handleCopy = useCallback(() => {
      void navigator.clipboard?.writeText(full).then(
        () => {
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        },
        () => {}
      );
    }, [full]);

    return (
      <div className="border-t" style={{ borderColor: 'var(--color-border)' }}>
        <div
          className="flex items-center gap-2 px-3 py-1"
          style={{
            backgroundColor: `color-mix(in srgb, ${tone} 8%, var(--color-background-secondary))`
          }}
        >
          <Icon size={12} style={{ color: tone, flexShrink: 0 }} />
          <span className="text-10 font-medium" style={{ color: tone }}>
            {parsed.label}
          </span>
          {parsed.errorType && (
            <span
              className="text-10 font-mono px-1 rounded"
              style={{
                color: tone,
                backgroundColor: `color-mix(in srgb, ${tone} 14%, transparent)`
              }}
            >
              {parsed.errorType}
            </span>
          )}
          {running ? <RunningNote /> : stale && <StaleNote />}
          <div className="flex-1" />
          <button
            type="button"
            onClick={handleCopy}
            title="Copy the full message"
            className="flex items-center gap-1 px-1 py-0.5 rounded text-10 hover:bg-hover"
            style={{ color: copied ? 'var(--color-success)' : 'var(--color-foreground-tertiary)' }}
          >
            {copied ? <MdCheck size={11} /> : <MdContentCopy size={11} />}
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>

        {/* The cause, then what to do about it. */}
        <div className="px-3 py-2" style={{ backgroundColor: 'var(--color-background)' }}>
          <p
            className="text-11 font-mono leading-relaxed m-0 whitespace-pre-wrap break-words overflow-y-auto"
            style={{ color: 'var(--color-foreground)', maxHeight: 140 }}
          >
            {parsed.headline}
          </p>

          {/* The preview ran down to this stage, and the message names one above it. */}
          {namedStage && (
            <p
              className="text-11 leading-snug mt-1.5 mb-0"
              style={{ color: 'var(--color-foreground)' }}
              data-testid="stage-error-named-stage"
            >
              The message names <code className="font-mono">{namedStage.operator}</code>, which is
              stage {namedStage.index + 1}.
            </p>
          )}

          {parsed.hint && (
            <p
              className="text-10 leading-snug mt-1.5 mb-0"
              style={{ color: 'var(--color-foreground-secondary)' }}
            >
              {parsed.hint}
            </p>
          )}

          {parsed.context.length > 0 && (
            <>
              <button
                type="button"
                onClick={() => setShowFull((prev) => !prev)}
                aria-expanded={showFull}
                className="flex items-center gap-1 text-10 mt-1.5 hover:underline"
                style={{ color: 'var(--color-foreground-tertiary)' }}
              >
                {/* The same disclosure marker `InlineError` uses for its stack trace, for the same
                  reason: dim 10px text on its own does not read as something you can click. */}
                <span
                  aria-hidden="true"
                  className="inline-block text-9 transition-transform"
                  style={{ transform: showFull ? 'rotate(90deg)' : undefined }}
                >
                  &#9654;
                </span>
                {showFull ? 'Hide full message' : 'Full message'}
              </button>
              {showFull && (
                <pre
                  className="text-10 font-mono leading-relaxed m-0 mt-1 p-2 rounded whitespace-pre-wrap break-words overflow-y-auto"
                  style={{
                    color: 'var(--color-foreground-tertiary)',
                    backgroundColor: 'var(--color-background-secondary)',
                    maxHeight: 140
                  }}
                >
                  {full}
                </pre>
              )}
            </>
          )}
        </div>
      </div>
    );
  }
);

StageError.displayName = 'StageError';

export const StagePreview = memo(
  ({ result, isLoading, stale, onOpenInNewTab }: StagePreviewProps) => {
    const [expanded, setExpanded] = useState(true);

    // Memoized on `result` rather than read straight off it, because it is a dependency below and
    // both of its empty arms are fresh `[]` literals: keyed on `docs`, the memo underneath recomputed
    // on every render of an empty or failed preview, which is most of them.
    const docs = useMemo(() => (result?.success ? result.data || [] : []), [result]);
    const count = docs.length;

    // No `count` guard and no `count` dependency — it is `docs.length`, and slicing an empty array
    // already gives an empty one.
    const previewData = useMemo(() => docs.slice(0, 10) as Record<string, unknown>[], [docs]);

    if (!result && !isLoading) return null;

    // A rerun keeps the last answer on screen, so the documents the user opened stay open.
    if (!result) {
      return (
        <div
          className="border-t px-3 py-2"
          style={{
            borderColor: 'var(--color-border)',
            backgroundColor: 'var(--color-background-secondary)'
          }}
        >
          <div
            className="flex items-center gap-2 text-xs"
            style={{ color: 'var(--color-foreground-tertiary)' }}
          >
            <div className="animate-spin w-3 h-3 border-2 border-current border-t-transparent rounded-full" />
            Running pipeline...
          </div>
        </div>
      );
    }

    if (!result.success) {
      return (
        <StageError
          raw={result.error}
          stale={stale}
          running={isLoading}
          namedStage={result.namedStage}
        />
      );
    }

    if (count === 0) {
      return (
        <div className="border-t" style={{ borderColor: 'var(--color-border)' }}>
          {/* A valid answer, not a warning. */}
          <div
            className="px-3 py-2 text-11"
            style={{
              color: 'var(--color-foreground-secondary)',
              backgroundColor: 'var(--color-background-secondary)'
            }}
          >
            No documents returned
            {(isLoading || stale) && <> {isLoading ? <RunningNote /> : <StaleNote />}</>}
          </div>
        </div>
      );
    }

    return (
      <div className="border-t" style={{ borderColor: 'var(--color-border)' }}>
        {/* Neutral, because every preview that ran is a success and a green bar on each one
          says nothing. The count states whether the output cap cut it. */}
        {/* A container, so the action drops its words on a narrow card, and the facts
            in the fold button wrap rather than run under the action. */}
        <div className="@container flex items-center bg-background-secondary">
          <button
            type="button"
            onClick={() => setExpanded(!expanded)}
            aria-expanded={expanded}
            className="flex flex-wrap items-center gap-x-3 gap-y-0.5 flex-1 min-w-0 px-3 py-1 text-left transition-colors hover:bg-hover"
          >
            <div
              className="flex items-center gap-1 text-10 font-medium"
              style={{ color: 'var(--color-foreground)' }}
            >
              <MdDescription
                size={11}
                aria-hidden="true"
                style={{ color: 'var(--color-foreground-tertiary)' }}
              />
              {count} {count === 1 ? 'doc' : 'docs'}
              {result.capped && (
                <span
                  className="font-normal"
                  style={{ color: 'var(--color-foreground-secondary)' }}
                  title={`The preview stopped at ${count} documents. This stage returns at least that many.`}
                >
                  · output capped at {count}
                </span>
              )}
            </div>
            {result.executionTimeMs !== undefined && (
              <div
                className="flex items-center gap-1 text-10"
                style={{ color: 'var(--color-foreground-tertiary)' }}
              >
                <MdTimer size={11} />
                {result.executionTimeMs}ms
              </div>
            )}
            {isLoading ? <RunningNote /> : stale && <StaleNote />}
            <div className="flex-1" />
            <MdExpandMore
              size={14}
              style={{
                color: 'var(--color-foreground-tertiary)',
                transform: expanded ? 'rotate(0deg)' : 'rotate(-90deg)',
                transition: 'transform 0.2s'
              }}
            />
          </button>
          {onOpenInNewTab && (
            <Button
              variant="ghost"
              size="xs"
              className="shrink-0 mr-1"
              onClick={onOpenInNewTab}
              title="Open the pipeline down to this stage in a new query tab"
              aria-label="Open in new tab"
              data-testid="stage-preview-open-tab"
            >
              <MdOpenInNew size={11} aria-hidden="true" />
              <span className="@max-[360px]:hidden">Open in new tab</span>
            </Button>
          )}
        </div>

        {expanded && (
          <div
            style={{
              maxHeight: 300,
              overflowY: 'auto',
              backgroundColor: 'var(--color-background)'
            }}
          >
            {previewData.map((doc, i) => (
              <DocumentNode key={i} doc={doc} index={i} />
            ))}
          </div>
        )}
        {expanded && count > 10 && (
          <div
            className="px-3 py-1.5 text-10 border-t"
            style={{
              color: 'var(--color-foreground-tertiary)',
              borderColor: 'var(--color-border)',
              backgroundColor: 'var(--color-background-secondary)'
            }}
          >
            Showing 10 of {count} documents
          </div>
        )}
      </div>
    );
  }
);

StagePreview.displayName = 'StagePreview';
