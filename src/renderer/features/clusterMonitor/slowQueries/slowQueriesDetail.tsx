// `editor/lazy`, not the `@renderer/editor` barrel: the barrel side-effect imports every
// editor, so one value import of it puts monaco (4339 KB) in this chunk. See `editor/lazy.tsx`.
import { LazyMonacoViewer } from '@renderer/editor/lazy';
import type { MonacoViewerProps } from '@renderer/editor/monacoViewer';
import type { MonitorDetailSpec } from '@renderer/features/clusterMonitor/monitorModel';
import type { ProfilerEntry } from '@renderer/features/clusterMonitor/slowQueries/slowQueries.helpers';
import {
  formatJSON,
  formatStatementTime
} from '@renderer/features/clusterMonitor/slowQueries/slowQueriesFormat';
import { SIZE_DERIVED_LINE_HEIGHT } from '@renderer/theme';
import type { PostgresqlStatement } from '@shared/providers/monitor/monitorWire';
import { useCallback, useMemo, useState } from 'react';
import { DetailChip, ScanRatio } from './slowQueriesCells';

// Expanded-row detail panels for the SlowQueries tables. Presentational: a Monaco JSON viewer and
// detail chips, with no state, effects or context of their own (the useMemo is pure formatting).

/**
 * One shared options object for both panels, at module scope.
 *
 * `@monaco-editor/react` re-applies `updateOptions` whenever the object IDENTITY changes, and
 * this table re-renders on every poll tick. An inline literal would re-apply the whole set each
 * time, for values that never change.
 */
const DETAIL_FONT_SIZE = 11;
const DETAIL_EDITOR_OPTIONS: import('monaco-editor').editor.IStandaloneEditorConstructionOptions = {
  lineNumbers: 'off',
  fontSize: DETAIL_FONT_SIZE,
  folding: true,
  lineDecorationsWidth: 0,
  glyphMargin: false,
  scrollBeyondLastLine: false,
  padding: { top: 4, bottom: 4 },
  minimap: { enabled: false },
  overviewRulerLanes: 0,
  // A long line wraps: a query on one line hid its rest behind a sideways scroll bar.
  wordWrap: 'on',
  scrollbar: { vertical: 'auto', horizontal: 'auto' }
};

/**
 * The height the panel reserves per line.
 *
 * A surface that sets a font size and no line height gets `SIZE_DERIVED_LINE_HEIGHT` times the
 * size from `monacoFontOptions`, so this is that number rather than a guess: the theme's line
 * height overwrites the panel's font size after mount.
 */
const DETAIL_LINE_HEIGHT = Math.round(DETAIL_FONT_SIZE * SIZE_DERIVED_LINE_HEIGHT);

/** The rows a detail editor shows before it scrolls; the side detail's whole column, more. */
const DETAIL_MAX_HEIGHT = 200;
const SIDE_DETAIL_MAX_HEIGHT = 480;

/**
 * A read-only editor as tall as its text, to `maxHeight`. The first height counts the text's
 * lines; Monaco's content height then sizes the box once it has wrapped the text to the box's
 * width, so a long statement is not cut after two rows at any width. The 2 px is the box's
 * border.
 */
export const DetailEditor = ({
  value,
  language,
  maxHeight = DETAIL_MAX_HEIGHT
}: {
  value: string;
  language: NonNullable<MonacoViewerProps['language']>;
  maxHeight?: number;
}) => {
  const [height, setHeight] = useState(() =>
    Math.min(maxHeight, value.split('\n').length * DETAIL_LINE_HEIGHT + 10)
  );
  const fitToContent = useCallback(
    (editor: import('monaco-editor').editor.IStandaloneCodeEditor) => {
      const resize = () => setHeight(Math.min(maxHeight, editor.getContentHeight() + 2));
      resize();
      // Disposed with the editor, which the viewer disposes on unmount.
      editor.onDidContentSizeChange(resize);
    },
    [maxHeight]
  );
  return (
    <div className="rounded overflow-hidden border border-border" style={{ height }}>
      <LazyMonacoViewer
        value={value}
        language={language}
        readOnly
        editorOptions={DETAIL_EDITOR_OPTIONS}
        onEditorMount={fitToContent}
      />
    </div>
  );
};

export const CommandDetail = ({
  commandShape,
  rawCommand,
  description,
  op,
  detail,
  tall = false
}: {
  commandShape: string;
  rawCommand: Record<string, unknown> | null;
  description: string;
  op: {
    opid: string | number;
    type: string;
    namespace: string;
    client: string;
    appName: string;
    numYields: number;
    waitingForLock: boolean;
    fields?: Readonly<Record<string, string | number | null>>;
  };
  /** The engine's words; MongoDB's when absent. */
  detail?: MonitorDetailSpec;
  /** In the side detail's whole column: the editor may grow taller than in a row. */
  tall?: boolean;
}) => {
  const language = detail?.language ?? 'json';
  const formatted = useMemo(() => {
    if (rawCommand) return formatJSON(rawCommand);
    // A SQL statement is shown as the server holds it.
    if (language === 'sql') return commandShape;
    try {
      return JSON.stringify(JSON.parse(commandShape), null, 2);
    } catch {
      return commandShape;
    }
  }, [rawCommand, commandShape, language]);

  return (
    <div className="px-3 py-2 border-b overflow-x-auto bg-background-secondary border-border">
      <div className="flex flex-wrap items-center gap-1.5 mb-2">
        <DetailChip label={detail?.idLabel ?? 'Op ID'} value={String(op.opid)} />
        <DetailChip label={detail?.typeLabel ?? 'Type'} value={op.type} />
        {op.namespace && (
          <DetailChip label={detail?.targetLabel ?? 'Collection'} value={op.namespace} />
        )}
        {op.client && <DetailChip label={detail?.clientLabel ?? 'Client'} value={op.client} />}
        {op.appName && <DetailChip label={detail?.appLabel ?? 'App'} value={op.appName} />}
        {op.numYields > 0 && (
          <span title="Number of times this operation paused to let other operations proceed">
            <DetailChip label="Yields" value={String(op.numYields)} />
          </span>
        )}
        {detail?.fields.map(({ field, label }) => {
          const value = op.fields?.[field];
          return value === null || value === undefined ? null : (
            <DetailChip key={field} label={label} value={String(value)} />
          );
        })}
        {op.waitingForLock && (
          <span
            className="px-1.5 py-0.5 rounded text-10 font-medium text-warning"
            style={{ backgroundColor: 'color-mix(in srgb, var(--color-warning) 15%, transparent)' }}
            title="This operation is blocked, waiting for another operation to release its lock"
          >
            Waiting for lock
          </span>
        )}
      </div>

      {description && <div className="text-10 mb-2 text-foreground-tertiary">{description}</div>}

      {formatted && (
        <DetailEditor
          value={formatted}
          language={language}
          maxHeight={tall ? SIDE_DETAIL_MAX_HEIGHT : DETAIL_MAX_HEIGHT}
        />
      )}
    </div>
  );
};

export const ProfilerCommandDetail = ({ entry }: { entry: ProfilerEntry }) => {
  const formatted = useMemo(() => {
    if (entry.command) return formatJSON(entry.command);
    return entry.commandShape;
  }, [entry.command, entry.commandShape]);

  return (
    <div className="px-3 py-2 border-b overflow-x-auto bg-background-secondary border-border">
      <div className="flex flex-wrap items-center gap-1.5 mb-2">
        <DetailChip label="Operation" value={entry.op} />
        {entry.ns && <DetailChip label="Collection" value={entry.ns} />}
        {entry.client && <DetailChip label="Client" value={entry.client} />}
        {entry.appName && <DetailChip label="App" value={entry.appName} />}
        {entry.user && <DetailChip label="User" value={entry.user} />}
        <span title="Number of index entries checked to answer this query">
          <DetailChip label="Index entries checked" value={String(entry.keysExamined)} />
        </span>
        <span title="Number of documents read from disk to answer this query">
          <DetailChip label="Documents scanned" value={String(entry.docsExamined)} />
        </span>
        <DetailChip label="Returned" value={String(entry.nreturned)} />
        <ScanRatio examined={entry.docsExamined} returned={entry.nreturned} />
        {entry.responseLength > 0 && (
          <DetailChip
            label="Response size"
            value={`${(entry.responseLength / 1024).toFixed(1)}KB`}
          />
        )}
      </div>

      {formatted && <DetailEditor value={formatted} language="json" />}
    </div>
  );
};

/** The expanded row of the Statements mode: its numbers, then its text as SQL. */
export const StatementDetail = ({ statement }: { statement: PostgresqlStatement }) => {
  const text = statement.query ?? '';
  const blocks = statement.sharedBlocksHit + statement.sharedBlocksRead;
  const time = formatStatementTime;
  return (
    <div className="px-3 py-2 border-b overflow-x-auto bg-background-secondary border-border">
      <div className="flex flex-wrap items-center gap-1.5 mb-2">
        {statement.database && <DetailChip label="Database" value={statement.database} />}
        {statement.user && <DetailChip label="User" value={statement.user} />}
        {statement.queryId && <DetailChip label="Query ID" value={statement.queryId} />}
        {!statement.toplevel && (
          <span title="The statement ran inside a function or a procedure, not as a statement of its own">
            <DetailChip label="Level" value="nested" />
          </span>
        )}
        <DetailChip label="Calls" value={statement.calls.toLocaleString()} />
        <DetailChip label="Total" value={time(statement.totalTimeMs)} />
        <DetailChip label="Mean" value={time(statement.meanTimeMs)} />
        <DetailChip label="Min" value={time(statement.minTimeMs)} />
        <DetailChip label="Max" value={time(statement.maxTimeMs)} />
        <DetailChip label="Rows" value={statement.rows.toLocaleString()} />
        {blocks > 0 && (
          <span title="The share of shared blocks found in the buffer cache">
            <DetailChip
              label="Cache hit"
              value={`${((statement.sharedBlocksHit / blocks) * 100).toFixed(1)}%`}
            />
          </span>
        )}
        <DetailChip label="Blocks read" value={statement.sharedBlocksRead.toLocaleString()} />
        {statement.tempBlocksWritten > 0 && (
          <span title="Blocks written to temporary files: the statement needed more than work_mem">
            <DetailChip
              label="Temp blocks written"
              value={statement.tempBlocksWritten.toLocaleString()}
            />
          </span>
        )}
        {statement.blockReadTimeMs + statement.blockWriteTimeMs > 0 && (
          <DetailChip
            label="I/O time"
            value={`${time(statement.blockReadTimeMs)} read, ${time(statement.blockWriteTimeMs)} write`}
          />
        )}
      </div>

      {statement.query === null ? (
        <div className="text-10 text-foreground-tertiary">
          {statement.queryId === null
            ? 'This statement belongs to another role, and the connected role may not read its text. Grant it pg_read_all_stats to read it.'
            : 'The monitor did not read the text of this statement. It reads the texts again in a minute.'}
        </div>
      ) : (
        <DetailEditor value={text} language="sql" />
      )}
    </div>
  );
};
