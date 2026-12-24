/**
 * The AI Activity window: the whole MCP audit trail, filtered and paged.
 *
 * The split is master/detail, not an accordion: expanding rows in place destroys column
 * alignment, moves the scroll position under whoever is reading, and makes comparing two calls
 * impossible. A wide window with a fixed detail pane keeps all three.
 */

import type { LogsAi } from '@renderer/features/modals/system/aiActivityModal/aiActivityModal.types';
import { Modal } from '@renderer/workspace/modals/modalSystem';
import { memo, useCallback, useState } from 'react';
import { AiActivityDetail } from './aiActivityDetail.view';
import { AiActivityFilters, AiActivityList } from './aiActivityList.view';

export interface AiActivityModalViewProps {
  ai: LogsAi;
  /** False only for someone who has never connected an assistant — see the empty state. */
  isAvailable: boolean;
}

export const AiActivityModalView = memo(function AiActivityModalView({
  ai,
  isAvailable
}: AiActivityModalViewProps) {
  /**
   * Which code blocks in the detail pane are folded. Pure view state: no controller reads it
   * and nothing persists it.
   */
  const [collapsedBlocks, setCollapsedBlocks] = useState<Set<string>>(new Set());
  const toggleCollapsed = useCallback((key: string) => {
    setCollapsedBlocks((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }, []);
  /** The detail pane's copy button. Nothing reads the result, so it stays a view concern. */
  const handleCopy = useCallback((code: string) => void navigator.clipboard.writeText(code), []);

  return (
    <Modal title="AI Activity" size="xl" fullHeight data-testid="ai-activity-modal-shell">
      {!isAvailable ? (
        /* No rows at all: a user who has never connected an assistant. */
        <div
          className="flex-1 flex items-center justify-center flex-col gap-2 px-6 text-center"
          data-testid="ai-activity-unavailable"
        >
          <p className="text-xs" style={{ color: 'var(--color-foreground-secondary)' }}>
            No AI activity recorded yet.
          </p>
          <p className="text-xs" style={{ color: 'var(--color-foreground-tertiary)' }}>
            Connect an assistant over MCP and every tool call it makes is listed here.
          </p>
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex flex-col" data-testid="ai-activity-modal">
          {/* The Logs modal's frame: the filters in a header strip over a hairline, and the list
          and the detail flush below it. */}
          <div
            className="px-4 py-2.5 border-b space-y-2 shrink-0"
            style={{ borderColor: 'var(--color-border)' }}
          >
            <AiActivityFilters ai={ai} />
          </div>
          {/* Master and detail side by side, at a fixed ratio. The Logs modal's draggable
          splitter is not used: it exists there because the operations half puts a query
          preview in the row, which people widen to read. These rows do not. */}
          {/* Side by side only where both halves fit. The detail pane is a fixed 420px and
          `shrink-0`, so in a narrow window it alone would be wider than the modal. Below `md`
          the two stack and the detail takes the full width. */}
          <div className="flex-1 min-h-0 flex flex-col md:flex-row">
            <div className="flex-1 min-w-0 min-h-0 flex flex-col">
              <AiActivityList ai={ai} />
            </div>
            <div
              className="w-full min-h-0 md:w-[420px] md:shrink-0 flex flex-col border-t md:border-t-0 md:border-l"
              style={{ borderColor: 'var(--color-border)' }}
            >
              <AiActivityDetail
                ai={ai}
                codeBlocks={{ collapsedBlocks, toggleCollapsed }}
                onCopy={handleCopy}
              />
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
});
