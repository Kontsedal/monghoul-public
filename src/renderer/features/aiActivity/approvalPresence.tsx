/**
 * The two things a docked drawer cannot do for a waiting approval (a new approval opens the drawer,
 * which pushes the layout so the tab stays visible):
 *
 * - The announcer: a live region must exist before its content changes, so it is always mounted. It
 *   speaks one sentence per arrival, never the queue or the countdown.
 * - The chip: a modal's backdrop (`--z-modal`) covers the drawer. The chip is the one approval
 *   surface allowed above it, and it opens the drawer rather than offering a decision behind a
 *   focus-trapped dialog.
 *
 * Rendered through a portal, because the workspace's `overflow: hidden` panels would clip a fixed
 * element.
 */

import { useRoot, useValue } from '@kontsedal/olas-react';
import type { MCPActivityApi } from '@renderer/features/aiActivity/mcpActivity.controller';
import { useAppEvents } from '@renderer/hooks/useAppEvents';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { MdSmartToy } from 'react-icons/md';

/** What the screen reader is told when an approval arrives. `key` re-announces a repeat. */
interface ApprovalAnnouncement {
  key: number;
  text: string;
}

/**
 * The mount. CONSTRUCTS `mcpActivityController` — this is rendered unconditionally by
 * `app.view.tsx`, so the controller exists (and its auto-open listener is armed) before anyone
 * opens the drawer. `McpActivityDrawer` attaches to the same instance.
 */
export function McpApprovalPresence(): React.JSX.Element {
  const app = useRoot<{ ensureMcpActivity: () => MCPActivityApi }>();
  const [api] = useState(() => app.ensureMcpActivity());
  return <ApprovalPresenceBound api={api} />;
}

/**
 * Split out so the hooks below are never called conditionally — and EXPORTED so its test can hand
 * it an api directly, rather than standing up an olas root to reach one controller.
 */
export function ApprovalPresenceBound({ api }: { api: MCPActivityApi }): React.ReactPortal {
  const mcpOn = useValue(api.mcpOn);
  const pendingCount = useValue(api.pendingCount);
  const coveredByModal = useValue(api.coveredByModal);

  const events = useAppEvents();
  const [announcement, setAnnouncement] = useState<ApprovalAnnouncement | null>(null);

  useEffect(
    () =>
      events.mcpApprovalRequested.on(({ risk, summary }) => {
        const label = risk === 'destructive' ? 'Permanent' : 'Reversible';
        // The counter is what makes a REPEATED sentence announce again: an unchanged text node is
        // not a live-region change, and two identical requests are two requests.
        setAnnouncement((prev) => ({
          key: (prev?.key ?? 0) + 1,
          text: `${label} request from an AI assistant: ${summary}`
        }));
      }),
    [events]
  );

  const chipVisible = mcpOn && coveredByModal && pendingCount > 0;

  return createPortal(
    <>
      <div className="sr-only" aria-live="polite" data-testid="mcp-approval-announcer">
        {announcement && <span key={announcement.key}>{announcement.text}</span>}
      </div>

      {chipVisible && (
        <button
          type="button"
          onClick={() => api.openDrawer()}
          data-testid="mcp-approval-chip"
          className="fixed top-12 right-3 z-modal-top flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-11 transition-colors hover:bg-hover bg-background-secondary border-[var(--color-border-control)] text-foreground"
        >
          <MdSmartToy size={13} />
          {pendingCount === 1 ? '1 AI request waiting' : `${pendingCount} AI requests waiting`}
        </button>
      )}
    </>,
    document.body
  );
}
