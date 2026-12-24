/**
 * The AI half's detail pane: what the assistant asked for, what it was allowed, and what came back.
 * The query gets its own code block above the argument table, because it is the one argument people
 * read in full.
 */

import { codeLookOf } from '@renderer/editor/displayFormat';
import type { LogsAi } from '@renderer/features/modals/system/aiActivityModal/aiActivityModal.types';
import type { LogsCodeBlocks } from '@renderer/features/modals/system/logsModal/logsModal.types';
import { memo } from 'react';
import { CodeBlock } from '../logsModal/logsModalBlocks';
import { AiActivityDetailHeader } from './aiActivityDetailHeader.view';
import {
  ApprovalSection,
  ArgumentsSection,
  ErrorSection,
  OperationSection
} from './aiActivityDetailSections.view';

/** The line width of the query block in characters: what the 420px detail pane shows at 12px. */
const DETAIL_CODE_WIDTH = 48;

export const AiActivityDetail = memo(function AiActivityDetail({
  ai,
  codeBlocks,
  onCopy
}: {
  ai: LogsAi;
  codeBlocks: LogsCodeBlocks;
  onCopy: (code: string) => void;
}) {
  const { selection, actions } = ai;
  const row = selection.row;

  if (!row) {
    return (
      <div
        className="flex-1 flex flex-col items-center justify-center gap-1 text-xs"
        style={{ color: 'var(--color-foreground-tertiary)' }}
      >
        <span>Select an entry to view details</span>
        <span className="text-10">{'↑↓'} to navigate, Esc to deselect</span>
      </div>
    );
  }

  // The by-id read carries what the list omits (`argsFull`); until it lands the row itself has
  // everything else, so the pane paints immediately rather than flashing a spinner.
  const detail = selection.detail?.id === row.id ? selection.detail : undefined;
  const entry = detail ?? row;
  const argsSummary = entry.argsSummary;
  const recorded = selection.code;
  // The query reads in its engine's language, laid out as the editor's Format lays it out. A row
  // whose connection is not known keeps the JavaScript colors and shows as recorded, and so does
  // a query cut at the audit size limit: a prefix does not format.
  const codeLook =
    selection.codeProviderId === undefined ? undefined : codeLookOf(selection.codeProviderId);
  /*
   * `code` is lifted out and rendered as a block below — it is the payload, not an argument, and
   * leaving it in the table would print the whole query into a 420px cell twice over. The rest of
   * the table is unchanged, including the copy-everything button, whose JSON still carries it.
   */
  const argEntries = argsSummary
    ? Object.entries(argsSummary).filter(([key]) => !(key === 'code' && recorded))
    : [];

  return (
    <>
      <AiActivityDetailHeader entry={entry} actions={actions} />

      <div className="flex-1 min-h-0 overflow-y-auto" data-testid="logs-ai-detail">
        <div className="p-4 space-y-3">
          {entry.error && <ErrorSection error={entry.error} outcome={entry.outcome} />}

          {entry.approvalDecision && (
            <ApprovalSection entry={entry} decision={entry.approvalDecision} />
          )}

          {entry.operationId && <OperationSection entry={entry} />}

          {/* The query itself. Above the arguments because it is what the row is ABOUT: every
              other key says where the call pointed, this one says what it did. */}
          {recorded && (
            <>
              <CodeBlock
                title="Query"
                code={recorded.code}
                language={codeLook?.language ?? 'javascript'}
                format={recorded.truncated ? undefined : codeLook?.format}
                formatWidth={DETAIL_CODE_WIDTH}
                onCopy={onCopy}
                maxHeightPx={280}
                collapsed={codeBlocks.collapsedBlocks.has(`${row.id}:code`)}
                onToggleCollapse={() => codeBlocks.toggleCollapsed(`${row.id}:code`)}
              />
              {recorded.truncated && (
                <div className="text-10 -mt-2 italic" style={{ color: 'var(--color-warning)' }}>
                  Recorded up to the audit size limit — the rest of this query was not kept, so it
                  cannot be reopened as a tab.
                </div>
              )}
            </>
          )}

          {argEntries.length > 0 && (
            <ArgumentsSection argEntries={argEntries} argsSummary={argsSummary} onCopy={onCopy} />
          )}

          {/* Full arguments — only recorded under the "Full arguments" consent setting */}
          {detail?.argsFull !== undefined && (
            <CodeBlock
              title="Full Arguments"
              code={JSON.stringify(detail.argsFull, null, 2)}
              language="json"
              onCopy={onCopy}
              maxHeightPx={320}
              collapsed={codeBlocks.collapsedBlocks.has(`${row.id}:argsFull`)}
              onToggleCollapse={() => codeBlocks.toggleCollapsed(`${row.id}:argsFull`)}
            />
          )}

          {/* Two things this must NOT say "no arguments" about: a read still in flight (the
              by-id record is where the full arguments live, so until it lands there is nothing
              to conclude), and a session_init row, which is a connection rather than a call and
              never had arguments to record. */}
          {selection.isDetailLoading && !detail && (
            <div
              className="text-11 italic py-2"
              style={{ color: 'var(--color-foreground-tertiary)' }}
              data-testid="logs-ai-args-loading"
            >
              <span className="animate-pulse">Loading arguments...</span>
            </div>
          )}
          {!selection.isDetailLoading &&
            entry.type === 'tool_call' &&
            argEntries.length === 0 &&
            detail?.argsFull === undefined && (
              <div
                className="text-11 italic py-2"
                style={{ color: 'var(--color-foreground-tertiary)' }}
                data-testid="logs-ai-args-empty"
              >
                No arguments recorded for this call.
              </div>
            )}
        </div>
      </div>
    </>
  );
});
