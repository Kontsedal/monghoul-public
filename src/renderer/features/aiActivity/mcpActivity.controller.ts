/**
 * The MCP approval queue and activity feed behind the corner cards, the drawer and the review
 * banner. Attached once to both roots and never disposed, so a decision outlives the surface that
 * offered it. Writes live in `mcpActivity.approvals.ts`.
 */
import {
  type CtrlApi,
  computed,
  createQuery,
  defineController,
  signal
} from '@kontsedal/olas-core';
import {
  type MCPActivityFilter,
  type MCPActivityListRow,
  type MCPPendingApproval,
  mcpActivityListQuery,
  mcpPendingApprovalsQuery,
  mcpSettingsQuery
} from '@renderer/data/queries/mcp';
import { getShellQuery } from '@renderer/data/queries/workspace';
import { activateTab } from '@renderer/data/writes/tabs';
import type { DrawerId } from '@renderer/platform/viewTypes';
import { readTopModal } from '@renderer/workspace/modals/modalStack';
import type { MCPClientSession } from '@shared/mcp/mcpSessions';
import { copyReviewToNewQuery } from './copyReview';
import { createMcpApprovals } from './mcpActivity.approvals';
import type { ApprovalCardData } from './mcpActivity.types';
import { hintsNameCode } from './proposedCode';
import { publishReviewedRequests, publishReviewedTabs } from './reviewedTabs';

/** The docked drawer this controller drives; the Footer's pill opens it. */
export const MCP_ACTIVITY_DRAWER_ID: DrawerId = 'mcp-activity';

/** Cards before the corner collapses into "+n more waiting". */
export const MAX_CARDS = 3;

/** A module constant, so the subscription key stays stable. */
const FEED_FILTER: MCPActivityFilter = { limit: 50 };

/** Stable empties, so a still-loading read never churns a `computed`'s identity. */
const NO_APPROVALS: readonly MCPPendingApproval[] = [];
const NO_ACTIVITY: readonly MCPActivityListRow[] = [];
/** A stable empty array, for the same reason `NO_ACTIVITY` is one: a fresh `[]` per read is a
 *  new identity every tick, and every consumer of it re-renders. */
const NO_CLIENTS: readonly MCPClientSession[] = [];

export const mcpActivityController = defineController((ctx) => {
  /** Shared with the footer pill and the MCP modal; olas dedupes them to one poll. */
  const settingsSub = createQuery(ctx, mcpSettingsQuery, { key: () => [] as [] });

  /** Off until settings load, so no approval UI flashes. */
  const mcpOn = computed(() => settingsSub.data.value?.enabled ?? false);

  // Gated live on MCP: while it is off the queue reads empty, so no surface offers to approve
  // against a server that is not running.
  const approvalsSub = createQuery(ctx, mcpPendingApprovalsQuery, {
    key: () => [] as [],
    enabled: () => mcpOn.value
  });

  const drawerOpen = computed(() => ctx.deps.drawer.isOpen(MCP_ACTIVITY_DRAWER_ID));

  /** A new approval opens the docked drawer, on the arrival event only. */
  ctx.on(ctx.deps.events.mcpApprovalRequested, () => {
    ctx.deps.drawer.open(MCP_ACTIVITY_DRAWER_ID);
    // Opening a drawer helps nobody who is not looking at the window. The dock bounce is the
    // same interruption aimed at the same moment, and the OS drops it when the app is focused,
    // so the two do not double up on a user who is already here. See `PlatformService`.
    void ctx.deps.platform.requestAttention(true);
  });

  // The drawer gates the feed, a 50-row read on a 5s poll.
  const feedSub = createQuery(ctx, mcpActivityListQuery, {
    key: (): [MCPActivityFilter] => [FEED_FILTER],
    enabled: () => drawerOpen.value
  });

  /** Oldest first, `id` as the tiebreak, so the queue never reorders between renders. */
  const pending = computed<readonly MCPPendingApproval[]>(() => {
    const rows = approvalsSub.data.value;
    if (!rows || rows.length === 0) return NO_APPROVALS;
    return [...rows].sort((a, b) => a.requestedAt - b.requestedAt || a.id.localeCompare(b.id));
  });

  /**
   * Tabs in a detached window, from the shell's `windows`; absence from `tabMeta` also means
   * closed.
   */
  const detachedTabIds = createQuery(ctx, getShellQuery, { key: () => [] as [] });
  const detachedTabs = computed<ReadonlySet<string>>(
    () =>
      new Set(
        (detachedTabIds.data.value?.windows ?? [])
          .filter((w) => w.type === 'detached')
          .map((w) => w.tabId)
      )
  );

  /** Whether this window holds the tab's live editor. */
  function ownsEditorFor(tabId: string): boolean {
    if (!detachedTabs.value.has(tabId)) return true;
    return ctx.deps.detachedTabId === tabId;
  }

  // The decision block: the resolve mutation, the overlay, the clock, the expired-tab notes.
  const {
    resolving,
    nowTick,
    reviewEndNotes,
    approve,
    approveAndTrust,
    reject,
    rejectAll,
    dismissReviewNote
  } = createMcpApprovals(ctx, { pending, ownsEditorFor });

  /** Tabs under review, so their Run and target are locked (`reviewedTabs.ts`). */
  ctx.effect(() => {
    publishReviewedTabs(
      new Set(
        pending.value.flatMap((approval) =>
          approval.kind === 'query' && approval.tabId ? [approval.tabId] : []
        )
      )
    );
    // What each review was asked with, so a Redis console can tell an edit.
    publishReviewedRequests(
      new Map(
        pending.value.flatMap((approval) =>
          approval.kind === 'query' && approval.tabId && approval.reviewDigest !== undefined
            ? [
                [
                  approval.tabId,
                  {
                    reviewDigest: approval.reviewDigest,
                    configRevision: approval.configRevision ?? 1
                  }
                ] as const
              ]
            : []
        )
      )
    );
  });
  ctx.onDispose(() => {
    publishReviewedTabs(new Set());
    publishReviewedRequests(new Map());
  });

  // Counts decided rows too, so the Footer badge clears when the decision lands.
  const pendingCount = computed(() => pending.value.length);

  /** Stop asking for OS attention once nothing waits, on the transition only. */
  let wasPending = false;
  ctx.effect(() => {
    const isPending = pendingCount.value > 0;
    if (wasPending && !isPending) void ctx.deps.platform.requestAttention(false);
    wasPending = isPending;
  });
  /** Drives the Footer badge's colour and the card's Approve button variant. */
  const hasDestructivePending = computed(() =>
    pending.value.some((approval) => approval.risk === 'destructive')
  );

  /** The whole queue with countdowns, one derivation for both surfaces. */
  const queue = computed<ApprovalCardData[]>(() => {
    const now = nowTick.value;
    return pending.value.map((approval) => ({
      approval,
      /**
       * The TTL is the one clock; clamped, since `now` is this machine's and the stamps the
       * sidecar's.
       */
      expirySecondsLeft: Math.max(
        0,
        Math.min(
          Math.ceil((approval.expiresAt - now) / 1000),
          Math.ceil((approval.expiresAt - approval.requestedAt) / 1000)
        )
      ),
      approveBlockedReason:
        approval.kind === 'query' && approval.tabId && !ownsEditorFor(approval.tabId)
          ? 'This query is open in a detached window. Approve it there, so the code you can see is the code that runs.'
          : null,
      hintsInCode: hintsNameCode(approval)
    }));
  });

  /**
   * A card leaves the corner once decided; the drawer keeps its row so the reader's place holds.
   */
  const undecidedQueue = computed<ApprovalCardData[]>(() =>
    queue.value.filter((card) => !resolving.value[card.approval.id])
  );

  const cards = computed<ApprovalCardData[]>(() => undecidedQueue.value.slice(0, MAX_CARDS));

  const overflowCount = computed(() => Math.max(0, undecidedQueue.value.length - MAX_CARDS));

  /** The corner stands down while the drawer lists the same queue. */
  const cardsSuppressed = drawerOpen;

  /** A modal covers the corner, so a chip above the backdrop opens the drawer. */
  const coveredByModal = computed(() => readTopModal().value !== null);

  /** A one-shot instruction for the drawer, cleared once it moved focus. */
  const focusApprovalId = signal<string | null>(null);

  const feed = computed<readonly MCPActivityListRow[]>(() => feedSub.data.value ?? NO_ACTIVITY);

  /** Live clients by their self-reported names, from the same snapshot as the count. */
  const sessionClients = computed<readonly MCPClientSession[]>(
    () => settingsSub.data.value?.activeClients ?? NO_CLIENTS
  );

  /** `activePort` is the bound port; `settings.port` is a preference and may be `null`. */
  const serverStatus = computed(() => ({
    on: mcpOn.value,
    port: settingsSub.data.value?.activePort ?? null,
    /** On, but the server could not bind: nothing can connect. */
    failed: settingsSub.data.value?.server?.state === 'failed'
  }));

  return {
    /** Whether MCP is enabled — every surface hides itself when this is false. */
    mcpOn,

    pending,
    /** The queue has not answered yet; `mcp.focusApprovals` must not decline then. */
    isQueueLoading: computed(() => approvalsSub.isLoading.value && pending.value.length === 0),
    pendingCount,
    hasDestructivePending,
    queue,
    /** At most `MAX_CARDS`, decisions in flight removed, each with its live countdown. */
    cards,
    /** How many waiting approvals the card stack is not showing. */
    overflowCount,
    cardsSuppressed,
    /** A modal is covering the corner — show the chip instead of the cards. */
    coveredByModal,
    /** Decisions in flight, by approval id; drawer rows disable their buttons from it. */
    resolving,
    /**
     * In a detached window the review banner carries the decision; in the main one it points at the
     * panel.
     */
    isDetachedWindow: ctx.deps.detachedTabId !== null && ctx.deps.detachedTabId !== undefined,
    approve,
    /** Approve, and stop asking about this tool for the rest of the client's session. */
    approveAndTrust,
    reject,
    /** Decline the whole queue at once. Confirms first — one click answers up to 25 requests. */
    rejectAll,

    feed,
    isFeedLoading: feedSub.isLoading,
    sessionClients,
    /** `{ on, port }` for the drawer's status line. */
    serverStatus,

    reviewEndNotes,
    dismissReviewNote,
    /** A new user tab with the reviewed query, when the review ran nothing. */
    copyToNewQuery: (tabId: string) => copyReviewToNewQuery(ctx.deps, tabId),

    /** `focusApprovalId` makes the drawer focus one row; the drawer clears it. */
    openDrawer: (approvalId?: string) => {
      if (approvalId !== undefined) focusApprovalId.set(approvalId);
      ctx.deps.drawer.open(MCP_ACTIVITY_DRAWER_ID);
    },
    closeDrawer: () => ctx.deps.drawer.close(MCP_ACTIVITY_DRAWER_ID),
    /** Bring the review's tab to the front, since the decision is about its code. */
    openTab: (tabId: string) => void activateTab(ctx.deps.trpc, { id: tabId }),
    /** Jump to a destructive method name in the live buffer; a miss is reported. */
    revealInTab: (tabId: string, needle: string) => {
      if (ctx.deps.editorBuffer.revealMatch(tabId, needle)) return;
      ctx.deps.toast.info(`Couldn’t jump to ${needle} — it is not in the editor on screen.`);
    },
    /** The row the drawer should land on, or `null`. Read by the drawer, cleared by it. */
    focusApprovalId,
    clearApprovalFocus: () => focusApprovalId.set(null)
  };
});

export type MCPActivityApi = CtrlApi<typeof mcpActivityController>;
