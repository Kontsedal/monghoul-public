/**
 * The MCP Activity drawer's view. The `Drawer` shell reads `DrawerContext` itself and renders
 * `null` while shut, so every case opens `'mcp-activity'` through a real `DrawerProvider` — the
 * same wrapper `appMenuDrawer.view.client.test.tsx` uses.
 */

import { DrawerProvider, useDrawer } from '@renderer/contexts/drawerContext';
import type { MCPActivityListRow, MCPPendingApproval } from '@renderer/data/queries/mcp';
import type { ApprovalCardData } from '@renderer/features/aiActivity/mcpActivity.types';
import type { McpActivityDrawerController } from '@renderer/features/aiActivity/mcpActivity.view.types';
import { McpActivityDrawerView } from '@renderer/features/aiActivity/mcpActivityDrawer.view';
import type { MCPClientSession } from '@shared/mcp/mcpSessions';
import { fireEvent, render, screen } from '@testing-library/react';
import { type ReactNode, useEffect } from 'react';
import { describe, expect, it, vi } from 'vitest';

function OpenDrawer(): null {
  const { openDrawer } = useDrawer();
  useEffect(() => {
    openDrawer('mcp-activity');
  }, [openDrawer]);
  return null;
}

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <DrawerProvider>
      <OpenDrawer />
      {children}
    </DrawerProvider>
  );
}

const card = (id: string, over: Partial<MCPPendingApproval> = {}): ApprovalCardData => ({
  approval: {
    id,
    kind: 'tool',
    toolName: 'mongodb_database_copy',
    risk: 'write',
    sessionId: 's-1',
    summary: `Clone ${id}`,
    argsPreview: { sourceDb: 'shop' },
    requestedAt: 1000,
    holdUntil: 56_000,
    expiresAt: 601_000,
    status: 'pending',
    ...over
  } as MCPPendingApproval,
  expirySecondsLeft: 545,
  approveBlockedReason: null,
  hintsInCode: true
});

const row = (over: Partial<MCPActivityListRow> = {}): MCPActivityListRow =>
  ({
    id: 'act-1',
    type: 'tool_call',
    toolName: 'profile_list',
    outcome: 'success',
    durationMs: 12,
    createdAt: Date.now(),
    ...over
  }) as MCPActivityListRow;

function makeController(
  over: Partial<McpActivityDrawerController> = {}
): McpActivityDrawerController {
  return {
    serverOn: true,
    port: 7071,
    sessionClients: [],
    pending: [],
    resolving: {},
    onApprove: vi.fn(),
    onApproveAndTrust: vi.fn(),
    onRejectAll: vi.fn(),
    focusApprovalId: null,
    onFocusHandled: vi.fn(),
    onReject: vi.fn(),
    feed: [],
    isFeedLoading: false,
    isQueueLoading: false,
    onOpenSettings: vi.fn(),
    onOpenLogs: vi.fn(),
    onOpenActivity: vi.fn(),
    onOpenTab: vi.fn(),
    onRevealHint: vi.fn(),
    ...over
  };
}

function renderDrawer(over: Partial<McpActivityDrawerController> = {}) {
  const controller = makeController(over);
  render(<McpActivityDrawerView controller={controller} />, { wrapper: Wrapper });
  return controller;
}

describe('McpActivityDrawerView — the server status', () => {
  it('names the port the server actually bound to', () => {
    renderDrawer();
    expect(screen.getByTestId('mcp-drawer-status')).toHaveTextContent('Server on · port 7071');
  });

  it('says on without a port when the read has not landed', () => {
    renderDrawer({ port: null });
    expect(screen.getByTestId('mcp-drawer-status')).toHaveTextContent('Server on');
  });

  it('says the server is not running, never on, when it could not start', () => {
    const controller = renderDrawer({ serverFailed: true, port: null, feed: [row()] });

    expect(screen.getByTestId('mcp-drawer-status')).toHaveTextContent('Server not running');
    expect(screen.getByTestId('mcp-drawer-status')).not.toHaveTextContent('Server on');
    expect(screen.getByText(/AI access could not start/)).toBeInTheDocument();
    expect(screen.queryByTestId('mcp-drawer-feed')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    expect(controller.onOpenSettings).toHaveBeenCalledOnce();
  });

  it('offers only the settings when the server is off', () => {
    // Off means there is nothing to queue and nothing to feed — the one useful action is the
    // switch that turns it back on.
    const controller = renderDrawer({ serverOn: false, feed: [row()], pending: [card('ap-1')] });

    expect(screen.getByTestId('mcp-drawer-status')).toHaveTextContent('Server off');
    expect(screen.getByText('AI access is off.')).toBeInTheDocument();
    expect(screen.queryByTestId('mcp-drawer-feed')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Open settings' }));
    expect(controller.onOpenSettings).toHaveBeenCalledOnce();
  });
});

describe('McpActivityDrawerView — the header', () => {
  const client = (over: Partial<MCPClientSession> = {}): MCPClientSession => ({
    sessionId: 's-1',
    connectedAt: 0,
    lastActivity: 0,
    ...over
  });

  it('shows the connected-client chip only when someone is connected', () => {
    renderDrawer({ sessionClients: [] });
    expect(screen.queryByText(/assistant/)).not.toBeInTheDocument();
  });

  /** The whole point of capturing `clientInfo`: one client is NAMED, not counted. */
  it('names the client when exactly one is connected', () => {
    renderDrawer({ sessionClients: [client({ clientName: 'Claude Code' })] });
    expect(screen.getByText('Claude Code connected')).toBeInTheDocument();
  });

  /** A client that sent no `clientInfo` still has to read as something. */
  it('falls back to a count for a client that named itself nothing', () => {
    renderDrawer({ sessionClients: [client()] });
    expect(screen.getByText('1 assistant connected')).toBeInTheDocument();
  });

  it('hands the gear to the AI Access settings modal', () => {
    const controller = renderDrawer({
      sessionClients: [
        client({ sessionId: 's-1', clientName: 'Claude Code' }),
        client({ sessionId: 's-2', clientName: 'Cursor' })
      ]
    });
    // Past one they are counted, and the tooltip is where the names go — three of them do not
    // fit a chip.
    expect(screen.getByText('2 assistants connected')).toBeInTheDocument();
    expect(screen.getByTitle(/Claude Code, Cursor/)).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('AI Access settings'));
    expect(controller.onOpenSettings).toHaveBeenCalledOnce();
  });
});

describe('McpActivityDrawerView — the queue', () => {
  it('heads the queue with its count and renders every waiting row', () => {
    // Every row: the heading's number and the list have to agree. This is the only approval
    // surface, so a queue it renders short is a decision nobody is offered.
    const controller = renderDrawer({
      pending: [card('ap-1'), card('ap-2'), card('ap-3'), card('ap-4')]
    });

    expect(screen.getByText('Waiting for you (4)')).toBeInTheDocument();
    expect(screen.getAllByTestId('mcp-approval-card')).toHaveLength(4);

    // The second argument is the card's write-protection tick, `false` for an ordinary request.
    fireEvent.click(screen.getAllByTestId('mcp-approval-approve')[2] as HTMLElement);
    expect(controller.onApprove).toHaveBeenCalledWith('ap-3', false);
  });

  /**
   * A query approval is about CODE, and the code is on a tab. The drawer is docked beside the
   * workspace rather than over it, so the tab can be brought forward and read while the card is
   * still on screen.
   */
  it('wires a query row to the tab it is asking about', () => {
    const controller = renderDrawer({
      pending: [card('ap-1', { kind: 'query', toolName: 'query_execute', tabId: 't-9' })]
    });

    fireEvent.click(screen.getByTestId('mcp-approval-open-tab'));
    expect(controller.onOpenTab).toHaveBeenCalledWith('t-9');
  });

  it('offers no tab action for a tool call, which has no tab', () => {
    renderDrawer({ pending: [card('ap-1')] });

    expect(screen.queryByTestId('mcp-approval-open-tab')).toBeNull();
  });

  /**
   * The safe default, said ONCE: a reassurance repeated on five cards down a 280px column stops
   * being read as one. The cards each count their own deadline, which is the part that differs
   * between them.
   */
  it('promises the safe default once, above the queue, and agrees with itself on number', () => {
    renderDrawer({ pending: [card('ap-1')] });
    expect(screen.getByTestId('mcp-drawer-queue-safe-default')).toHaveTextContent(
      'Nothing runs if you ignore it.'
    );
  });

  it('pluralises it past one', () => {
    renderDrawer({ pending: [card('ap-1'), card('ap-2')] });
    expect(screen.getByTestId('mcp-drawer-queue-safe-default')).toHaveTextContent(
      'Nothing runs if you ignore them.'
    );
  });

  it('shows no queue block when nothing is waiting', () => {
    renderDrawer();
    expect(screen.queryByText(/Waiting for you/)).not.toBeInTheDocument();
  });
});

/**
 * Details opens THIS panel on THAT row. Without it the button lands the user at the top of a queue
 * that can be twenty-five long, with the row they asked about somewhere in the middle.
 */
describe('McpActivityDrawerView — landing on the row Details named', () => {
  it('focuses the named row and clears the cue', () => {
    const controller = renderDrawer({
      pending: [card('ap-1'), card('ap-2'), card('ap-3')],
      focusApprovalId: 'ap-2'
    });

    expect(document.querySelector('[data-approval-card="ap-2"]')).toHaveFocus();
    // One-shot: a cue left set would take focus back on the next poll.
    expect(controller.onFocusHandled).toHaveBeenCalledOnce();
  });

  it('clears the cue when the row was decided on the way here', () => {
    // Not `toHaveBeenCalledOnce`: the real `onFocusHandled` clears the signal, which is what
    // stops the effect; a `vi.fn()` does not, so the count here is an artifact of the stub.
    // What matters is that a cue naming nothing is dropped rather than held for the next row.
    const controller = renderDrawer({ pending: [card('ap-1')], focusApprovalId: 'ap-gone' });

    expect(controller.onFocusHandled).toHaveBeenCalled();
    expect(document.querySelector('[data-approval-card="ap-1"]')).not.toHaveFocus();
  });

  it('moves nothing with no cue', () => {
    const controller = renderDrawer({ pending: [card('ap-1')] });

    expect(controller.onFocusHandled).not.toHaveBeenCalled();
    expect(document.querySelector('[data-approval-card="ap-1"]')).not.toHaveFocus();
  });
});

describe('McpActivityDrawerView — the feed', () => {
  it('says what an empty trail means', () => {
    renderDrawer();
    expect(screen.getByTestId('mcp-drawer-feed-empty')).toHaveTextContent(
      'No activity yet. Tool calls show up here as they happen.'
    );
  });

  it('renders a row per entry, with the outcome as a distinct glyph', () => {
    // Shape, not colour: red-against-amber is exactly the pair dichromacy collapses, so a failed
    // call and a declined one would render identically (WCAG 1.4.1, in the surface whose whole job
    // is reporting outcomes).
    renderDrawer({
      feed: [
        row({ id: 'a', outcome: 'success' }),
        row({ id: 'b', outcome: 'error', toolName: 'mongodb_database_copy' }),
        row({ id: 'c', outcome: 'denied_scope' }),
        row({ id: 'd', outcome: 'rejected', approvalDecision: 'rejected' }),
        row({ id: 'e', outcome: 'pending' }),
        row({ id: 'f', type: 'session_init', toolName: undefined, outcome: 'success' })
      ]
    });

    expect(screen.getAllByTestId('mcp-drawer-feed-row')).toHaveLength(6);
    expect(screen.getByTestId('mcp-feed-icon-error')).toBeInTheDocument();
    expect(screen.getByTestId('mcp-feed-icon-denied_scope')).toBeInTheDocument();
    expect(screen.getByTestId('mcp-feed-icon-rejected')).toBeInTheDocument();
    expect(screen.getByTestId('mcp-feed-icon-waiting')).toBeInTheDocument();
    expect(screen.getByText('Assistant connected')).toBeInTheDocument();
  });

  /**
   * One stored `pending` outcome, two states a reader experiences as opposites: nothing has
   * happened and it is your turn, versus you already answered and the operation is running. The
   * queue row is gone by then, so without the distinction the only thing on screen about an
   * approved `mongodb_database_copy` would say the app was waiting for a user who had already
   * clicked. The approval decision on the row is what tells them apart.
   */
  it('tells an approved-and-running call apart from one still waiting for you', () => {
    renderDrawer({
      feed: [
        row({ id: 'waiting', outcome: 'pending', toolName: 'mongodb_database_copy' }),
        row({
          id: 'running',
          outcome: 'pending',
          toolName: 'mongodb_database_copy',
          approvalDecision: 'approved'
        })
      ]
    });

    expect(screen.getByTestId('mcp-feed-icon-waiting')).toBeInTheDocument();
    expect(screen.getByTestId('mcp-feed-outcome-waiting')).toHaveTextContent('waiting');
    expect(screen.getByTestId('mcp-feed-icon-running')).toBeInTheDocument();
    expect(screen.getByTestId('mcp-feed-outcome-running')).toHaveTextContent('running');
  });

  /**
   * The feed is a SUMMARY: the arguments, the untruncated error and the links to the operation log
   * and the tab are all in the AI Activity window's detail pane. A row that cannot be opened is a
   * dead end, and opening that window on its first page would not land on the row you clicked.
   */
  it('opens the AI Activity window on the row you clicked', () => {
    const controller = renderDrawer({ feed: [row({ id: 'act-42' })] });

    fireEvent.click(screen.getByTestId('mcp-drawer-feed-open'));

    expect(controller.onOpenActivity).toHaveBeenCalledWith('act-42');
    // Not the unfocused open: that is the footer's, and it lands on page one.
    expect(controller.onOpenLogs).not.toHaveBeenCalled();
  });

  /**
   * The sentence comes from the sidecar, built by the same presenter registry that writes the
   * approval card, so a row and the card that gated it cannot describe one call differently. The
   * raw tool name stays in `title`, because it is what a bug report greps for.
   */
  it('says what the call did, not which tool did it', () => {
    renderDrawer({
      feed: [row({ toolName: 'query_execute', title: 'Run a query on demo / shop' })]
    });

    const what = screen.getByTestId('mcp-feed-what');
    expect(what).toHaveTextContent('Run a query on demo / shop');
    expect(what).toHaveAttribute('title', 'query_execute');
    expect(screen.queryByText('query_execute')).toBeNull();
  });

  it('falls back to the raw name for a tool nobody has written copy for', () => {
    renderDrawer({ feed: [row({ toolName: 'some_new_tool', title: undefined })] });

    expect(screen.getByTestId('mcp-feed-what')).toHaveTextContent('some_new_tool');
  });

  /**
   * Whether a tool COULD have been destructive stops mattering the moment it ran; what happened is
   * the fact. Risk still shows where it changes a decision: the approval card, the permission rows
   * and the filters.
   */
  it('shows no risk badge on a completed call', () => {
    renderDrawer({
      feed: [row({ riskClass: 'destructive' }), row({ id: 'b', riskClass: 'write' })]
    });

    expect(screen.queryByText('Permanent')).toBeNull();
    expect(screen.queryByText('Reversible')).toBeNull();
  });

  /**
   * A connection event's duration is the MCP handshake, a number about the transport and not about
   * anything the assistant did. Shown as `18900ms` beside a query's `12ms`, it invites a comparison
   * that means nothing.
   */
  it('shows a duration for a tool call and not for a connection', () => {
    renderDrawer({
      feed: [
        row({ id: 'a', durationMs: 12 }),
        row({ id: 'b', type: 'session_init', toolName: undefined, durationMs: 18_900 })
      ]
    });

    expect(screen.getAllByTestId('mcp-feed-duration')).toHaveLength(1);
    expect(screen.getByTestId('mcp-feed-duration')).toHaveTextContent('12ms');
  });

  /**
   * A `rejected` row IS the decision, so printing "declined" and "rejected" beside each other would
   * say one fact twice. On an approved-then-failed call the word that matters is "failed".
   */
  it('names the outcome once, and not for a plain success', () => {
    renderDrawer({
      feed: [
        row({ id: 'a', outcome: 'rejected', approvalDecision: 'rejected' }),
        row({ id: 'b', outcome: 'success', approvalDecision: 'approved' })
      ]
    });

    expect(screen.getByText('declined')).toBeInTheDocument();
    expect(screen.queryByText('rejected')).toBeNull();
    expect(screen.queryByText('approved')).toBeNull();
    expect(screen.queryByText('success')).toBeNull();
  });

  it('hands the pinned footer to the Logs modal', () => {
    const controller = renderDrawer({ feed: [row()] });

    fireEvent.click(screen.getByTestId('mcp-drawer-logs'));
    expect(controller.onOpenLogs).toHaveBeenCalledOnce();
  });
});

describe('McpActivityDrawerView — the queue and the feed share the panel', () => {
  /**
   * `MAX_PENDING` is 25 server-side and a card is about 120px, so a queue with no bound of its own
   * would push the feed to zero height and run the stack off the bottom of the drawer, taking the
   * pinned footer with it. Both regions scroll within their own share instead.
   */
  it('keeps the feed and the pinned footer reachable under a long queue', () => {
    renderDrawer({
      pending: Array.from({ length: 8 }, (_, i) => card(`ap-${i}`)),
      feed: [row()]
    });

    // The block is bounded and its CARD LIST scrolls; the heading sits outside the scroller so
    // the count cannot scroll away from the rows it counts.
    expect(screen.getByTestId('mcp-drawer-queue').className).toContain('max-h-[45%]');
    expect(screen.getByTestId('mcp-drawer-queue-scroll').className).toContain('overflow-y-auto');
    expect(screen.getByText('Waiting for you (8)')).toBeInTheDocument();
    expect(screen.getAllByTestId('mcp-approval-card')).toHaveLength(8);

    const feed = screen.getByTestId('mcp-drawer-feed');
    expect(feed.className).toContain('min-h-0');
    expect(feed.className).toContain('overflow-y-auto');
    expect(screen.getByTestId('mcp-drawer-logs')).toBeInTheDocument();
  });

  /**
   * A decision on the wire keeps its row: the drawer is a reading surface, and a row leaving a list
   * under the click that answered it loses the reader their place. The buttons go inert instead,
   * which is what `resolving` is for. The heading counts the rows it heads.
   */
  it('keeps a row whose decision is in flight, with its buttons disabled', () => {
    renderDrawer({
      pending: [card('ap-1'), card('ap-2')],
      resolving: { 'ap-2': 'approved' }
    });

    expect(screen.getByText('Waiting for you (2)')).toBeInTheDocument();
    const approves = screen.getAllByTestId('mcp-approval-approve');
    expect(approves).toHaveLength(2);
    expect(approves[0]).not.toBeDisabled();
    expect(approves[1]).toBeDisabled();
  });
});

/**
 * The user's side of the broker's 25-request cap. Past it the sidecar starts telling clients the
 * queue is full, and without this the only way out is answering every card one at a time.
 */
describe('declining the whole queue', () => {
  it('offers it from two waiting requests up', () => {
    const controller = renderDrawer({ pending: [card('ap-1'), card('ap-2')] });

    fireEvent.click(screen.getByTestId('mcp-drawer-reject-all'));
    expect(controller.onRejectAll).toHaveBeenCalled();
  });

  /** Declining "all" of one request is just declining it, and the card already does that. */
  it('stays away for a single request', () => {
    renderDrawer({ pending: [card('ap-1')] });

    expect(screen.queryByTestId('mcp-drawer-reject-all')).toBeNull();
  });

  it('stays away for an empty queue', () => {
    renderDrawer({ pending: [] });

    expect(screen.queryByTestId('mcp-drawer-reject-all')).toBeNull();
  });
});
