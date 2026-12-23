/**
 * The banner's one piece of logic: picking THIS tab's row out of an app-wide queue.
 *
 * It is a real mount over a real `createAppRoot`, because that is where the selection can go
 * wrong in a way nothing else notices — a banner on every open tab, or on none. The expiry note
 * arrives on the event bus (`mcpApprovalSettled`), which is the same path the sidecar's push
 * takes.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  approvals: [] as Array<Record<string, unknown>>,
  resolveCalls: [] as unknown[]
}));

vi.mock('@renderer/platform/client', () => ({
  trpcClient: {
    workspace: { getShell: { query: async () => null } },
    snippets: { getAll: { query: async () => [] } },
    themes: {
      getAll: { query: async () => [] },
      getActive: { query: async () => null },
      getActiveThemeId: { query: async () => null }
    },
    mcp: {
      getSettings: { query: async () => ({ enabled: true, activeSessions: 0 }) },
      listPendingApprovals: { query: async () => state.approvals },
      getActivity: { query: async () => [] },
      resolveApproval: {
        mutate: async (input: unknown) => {
          state.resolveCalls.push(input);
          return { applied: true, status: 'rejected' };
        }
      }
    },
    uiState: {
      getFeatureVisibility: { query: async () => ({}) },
      getKeybindingOverrides: { query: async () => ({}) },
      getAutoUpdateEnabled: { query: async () => true },
      getDateDisplayFormat: { query: async () => 'iso' },
      getTipsEnabled: { query: async () => true },
      getDismissedTips: { query: async () => [] },
      get: {
        query: async () => ({
          sidebarWidth: 20,
          sidebarVisible: true,
          expandedTreeItems: [],
          collapsedSections: { favorites: false, pinned: false, connections: false }
        })
      }
    }
  }
}));

import { deleteEditorCode, setEditorCode } from '@renderer/editor/codeStore';
import { ReviewBanner } from '@renderer/features/mongodbQuery/reviewBanner';
import { testHarness } from '@tests/helpers/client/testing';

const anApproval = (id: string, tabId: string, code?: string) => ({
  id,
  kind: 'query',
  toolName: 'query_execute',
  risk: 'destructive',
  sessionId: 's-1',
  summary: `Run ${id}`,
  argsPreview: code === undefined ? {} : { code },
  tabId,
  requestedAt: 1000,
  holdUntil: Date.now() + 60_000,
  expiresAt: Date.now() + 600_000,
  status: 'pending'
});

async function renderBanner(tabId: string) {
  const harness = testHarness();
  render(<ReviewBanner tabId={tabId} />, { wrapper: harness.wrapper });
  await act(async () => {
    await harness.root.waitForIdle();
  });
  return harness;
}

beforeEach(() => {
  state.approvals = [];
  state.resolveCalls = [];
  // The buffer store is a module singleton and outlives a test. Left behind, one case's typing
  // makes the next one's untouched tab look edited.
  for (const tabId of ['t1', 't2', 't9']) deleteEditorCode(tabId);
});

describe('reviewBanner bridge — selecting this tab’s row', () => {
  it('renders the approval whose tabId matches, and points at THAT row', async () => {
    state.approvals = [anApproval('ap-1', 't1'), anApproval('ap-2', 't2')];
    const harness = await renderBanner('t2');

    expect(screen.getByTestId('review-banner')).toBeInTheDocument();
    expect(screen.getByTestId('review-banner-sentence')).toBeInTheDocument();

    /*
     * The banner DECIDES nothing under the main-window root this harness builds — the AI panel
     * owns that, and the strip hands the user to it. So the thing to pin is that it hands them to
     * the right ROW: `openDrawer(id)` sets the focus the panel scrolls to, and picking the first
     * row of the queue instead of this tab's would land them on someone else's request.
     *
     * The deciding shape is a detached window's, which this harness cannot build (`testHarness()`
     * always makes a main root). Its cases live in `reviewBanner.view.client.test.tsx`, against a
     * controller handed in directly.
     */
    fireEvent.click(screen.getByTestId('review-banner-review'));
    await act(async () => {});

    const api = (
      harness.root.api as unknown as {
        ensureMcpActivity: () => { focusApprovalId: { value: unknown } };
      }
    ).ensureMcpActivity();
    expect(api.focusApprovalId.value).toBe('ap-2');
    // And nothing was decided from here.
    expect(state.resolveCalls).toEqual([]);
  });

  it('renders nothing on a tab with no approval of its own', async () => {
    // The queue is app-wide; without the `tabId` filter every open query tab would wear a
    // banner offering to run someone else's query.
    state.approvals = [anApproval('ap-1', 't1')];
    await renderBanner('t9');

    expect(screen.queryByTestId('review-banner')).not.toBeInTheDocument();
  });

  it('renders nothing when the queue is empty', async () => {
    await renderBanner('t1');
    expect(screen.queryByTestId('review-banner')).not.toBeInTheDocument();
  });
});

/**
 * The live-buffer read. The controller cannot do this half: the bridge holds no `ctx`, and the
 * buffer is a plain module store rather than a signal, so it is a `useSyncExternalStore` pair.
 * What this pins is that a keystroke actually re-renders the banner. A correct comparison that
 * never re-runs says nothing.
 */
describe('reviewBanner bridge — “you edited this”', () => {
  it('stays quiet until the buffer differs, then confirms', async () => {
    state.approvals = [anApproval('ap-1', 't1', 'db.users.find()')];
    await renderBanner('t1');

    expect(screen.getByTestId('review-banner')).toHaveAttribute('data-edited', 'false');

    // What `onCodeChange` does on every keystroke.
    act(() => setEditorCode('t1', 'db.users.deleteMany({})'));

    expect(screen.getByTestId('review-banner')).toHaveAttribute('data-edited', 'true');
    expect(screen.getByTestId('review-banner-sentence')).toHaveTextContent('You edited this query');
  });

  it('goes back to quiet when the edit is undone', async () => {
    state.approvals = [anApproval('ap-1', 't1', 'db.users.find()')];
    await renderBanner('t1');

    act(() => setEditorCode('t1', 'db.users.find({})'));
    expect(screen.getByTestId('review-banner')).toHaveAttribute('data-edited', 'true');

    act(() => setEditorCode('t1', 'db.users.find()'));
    expect(screen.getByTestId('review-banner')).toHaveAttribute('data-edited', 'false');
  });

  it('ignores a keystroke in another tab', async () => {
    state.approvals = [anApproval('ap-1', 't1', 'db.users.find()')];
    await renderBanner('t1');

    act(() => setEditorCode('t2', 'something else entirely'));

    expect(screen.getByTestId('review-banner')).toHaveAttribute('data-edited', 'false');
  });
});

describe('reviewBanner bridge — the note of a review that ended', () => {
  it('appears for this tab when its approval times out, and dismisses', async () => {
    const harness = await renderBanner('t1');
    expect(screen.queryByTestId('review-banner-ended')).not.toBeInTheDocument();

    act(() =>
      harness.events.mcpApprovalSettled.emit({
        approvalId: 'ap-1',
        outcome: 'expired',
        tabId: 't1'
      })
    );

    expect(screen.getByTestId('review-banner-ended')).toHaveAttribute('data-ended', 'expired');

    fireEvent.click(screen.getByLabelText('Dismiss'));
    expect(screen.queryByTestId('review-banner-ended')).not.toBeInTheDocument();
  });

  it('stays quiet for another tab’s expiry, and for an approval', async () => {
    const harness = await renderBanner('t1');

    act(() =>
      harness.events.mcpApprovalSettled.emit({
        approvalId: 'ap-2',
        outcome: 'expired',
        tabId: 't2'
      })
    );
    expect(screen.queryByTestId('review-banner-ended')).not.toBeInTheDocument();

    // An approval needs no note: it runs the query in front of the user.
    act(() =>
      harness.events.mcpApprovalSettled.emit({
        approvalId: 'ap-1',
        outcome: 'approved',
        tabId: 't1'
      })
    );
    expect(screen.queryByTestId('review-banner-ended')).not.toBeInTheDocument();
  });

  /** The rejected state on the tab: the user's decline, or Monghoul's. */
  it('says a declined review ran nothing, by who declined it', async () => {
    const harness = await renderBanner('t1');
    act(() =>
      harness.events.mcpApprovalSettled.emit({
        approvalId: 'ap-1',
        outcome: 'rejected',
        tabId: 't1',
        decidedBy: 'user'
      })
    );
    expect(screen.getByTestId('review-banner-ended')).toHaveTextContent(
      'You declined this request. Nothing was run.'
    );
    act(() =>
      harness.events.mcpApprovalSettled.emit({
        approvalId: 'ap-1',
        outcome: 'rejected',
        tabId: 't1',
        decidedBy: 'system'
      })
    );
    expect(screen.getByTestId('review-banner-ended')).toHaveTextContent(
      'This request was cancelled. Nothing was run.'
    );
  });
});
