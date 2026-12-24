/**
 * The MCP approval controller: the queue the corner cards, the drawer and a query tab's review
 * banner all read, and the one place a decision is written.
 *
 * Three things to know before changing anything here:
 *
 * 1. **The queue is driven through the cache, not the fetcher.** `replace(...)` puts server
 *    truth in synchronously, so a case can state the world in one line. The fetchers still answer
 *    from the same holders, because the 15s poll and every `enabled` re-acquire call them.
 * 2. **`deps.now` counts its calls**, which is how the countdown's arming is asserted: a timer
 *    that runs while nothing is pending is invisible in every other observable.
 * 3. **`hold: true` parks the resolve mutation**, the only way to observe the optimistic overlay
 *    in the window between the click and the reply.
 */

import { createEmitter, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  type MCPActivityListRow,
  type MCPPendingApproval,
  type MCPSettings,
  mcpPendingApprovalsQuery,
  mcpSettingsQuery
} from '@renderer/data/queries/mcp';
import { tabGetQuery } from '@renderer/data/queries/tab';
import {
  MAX_CARDS,
  mcpActivityController
} from '@renderer/features/aiActivity/mcpActivity.controller';
import { readReviewedTabs } from '@renderer/features/aiActivity/reviewedTabs';
import { publishTopModal } from '@renderer/workspace/modals/modalStack';
import type { CommandPort } from '@renderer/workspace/providers/commandPort';
import { sqlReviewDigest } from '@shared/providers/sql/sqlReviewDigest';
import type { Tab } from '@shared/types';
import { writeConfirmationDigest } from '@shared/writeConfirmation';
import { fakeCommands } from '@tests/helpers/client/fakeCommands';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

const approval = (over: Partial<MCPPendingApproval> = {}): MCPPendingApproval => ({
  id: 'ap-1',
  kind: 'tool',
  toolName: 'mongodb_database_copy',
  risk: 'write',
  sessionId: 's-1',
  summary: 'Clone database shop',
  argsPreview: {},
  requestedAt: 1000,
  // 55s after `requestedAt`, as the broker's hold window is.
  holdUntil: 56_000,
  expiresAt: 601_000,
  status: 'pending',
  ...over
});

const queryApproval = (over: Partial<MCPPendingApproval> = {}): MCPPendingApproval =>
  approval({
    id: 'ap-q',
    kind: 'query',
    toolName: 'query_execute',
    risk: 'destructive',
    tabId: 't1',
    connectionId: 'c1',
    dbName: 'shop',
    operationId: 'op-review',
    configRevision: 1,
    ...over
  });

const activityRow = (id: string): MCPActivityListRow =>
  ({
    id,
    type: 'tool_call',
    toolName: 'profile_list',
    outcome: 'success',
    createdAt: 5000
  }) as MCPActivityListRow;

const settings = (over: Partial<MCPSettings> = {}): MCPSettings =>
  ({ enabled: true, activeSessions: 0, ...over }) as MCPSettings;

interface SetupOptions {
  /** The tab this window was detached for — `undefined` is the main window. */
  detachedTabId?: string;
  /** Tab ids currently open in a detached window, as `workspace.getShell` reports them. */
  detachedTabs?: string[];
  /** Parks every `resolveApproval` until `release()` — the in-flight window. */
  hold?: boolean;
  /** Thrown by `resolveApproval` instead of answering. */
  fail?: unknown;
  /** What `resolveApproval` answers. `applied: false` is "it settled before your click". */
  applied?: boolean;
  /** What the confirm dialog answers. Defaults to yes. */
  confirm?: boolean;
}

/** Every `query` / `mutate` the controller made, in order. */
type Call = { path: string; input: unknown };

function setup(opts: SetupOptions = {}) {
  const calls: Call[] = [];
  const toasts: string[] = [];
  const infoToasts: string[] = [];
  const reveals: Array<{ tabId: string; needle: string }> = [];
  let revealAnswer = true;
  const drawerOpen = signal(false);
  const attention: boolean[] = [];
  const editorCode = new Map<string, string>();
  let settingsHolder: MCPSettings | undefined;
  let approvalsHolder: MCPPendingApproval[] = [];
  let activityHolder: MCPActivityListRow[] = [];
  /** The SQL draft `tab.get` answers. */
  let draftHolder: unknown;
  let clock = 0;
  let nowCalls = 0;
  const held: Array<() => void> = [];
  /** Closed by `holdCodeWrites`: the save lane's `tab.setCode` waits on it. */
  let codeGate: Promise<void> | null = null;

  const record =
    (path: string, answer: (input: unknown) => unknown = () => undefined) =>
    async (input: unknown) => {
      calls.push({ path, input });
      return answer(input);
    };

  const deps = {
    commands: fakeCommands(() => deps),
    trpc: {
      mcp: {
        getSettings: { query: async () => settingsHolder },
        listPendingApprovals: {
          query: async () => {
            calls.push({ path: 'mcp.listPendingApprovals', input: undefined });
            return approvalsHolder;
          }
        },
        getActivity: {
          query: async (input: unknown) => {
            calls.push({ path: 'mcp.getActivity', input });
            return activityHolder;
          }
        },
        rejectAllApprovals: {
          mutate: async () => {
            calls.push({ path: 'mcp.rejectAllApprovals', input: undefined });
            if (opts.fail !== undefined) throw opts.fail;
            return approvalsHolder.length;
          }
        },
        resolveApproval: {
          mutate: async (input: unknown) => {
            calls.push({ path: 'mcp.resolveApproval', input });
            if (opts.fail !== undefined) throw opts.fail;
            if (opts.hold) await new Promise<void>((resolve) => held.push(resolve));
            return { applied: opts.applied ?? true, status: 'approved' };
          }
        }
      },
      providerApprovals: {
        approveAndExecute: {
          mutate: async (input: unknown) => {
            calls.push({ path: 'providerApprovals.approveAndExecute', input });
            if (opts.fail !== undefined) throw opts.fail;
            return { state: 'accepted', operationId: 'op-review' };
          }
        }
      },
      tab: {
        setCode: {
          mutate: async (input: unknown) => {
            calls.push({ path: 'tab.setCode', input });
            await codeGate;
            calls.push({ path: 'tab.setCode:landed', input });
            return undefined;
          }
        },
        execute: { mutate: record('tab.execute') },
        get: { query: record('tab.get', () => draftHolder) },
        activate: { mutate: record('tab.activate') },
        addQuery: { mutate: record('tab.addQuery', () => ({ id: 'copy-1' })) }
      },
      providerTabs: { create: { mutate: record('providerTabs.create', () => ({ id: 'copy-2' })) } },
      workspace: {
        getShell: {
          query: async () => ({
            version: 1,
            windows: [
              { id: 'main', type: 'main', layout: { type: 'panel', panelId: 'p1' } },
              ...(opts.detachedTabs ?? []).map((tabId, i) => ({
                id: `dw-${i}`,
                type: 'detached' as const,
                tabId
              }))
            ],
            panels: {},
            tabMeta: {}
          })
        }
      }
    },
    detachedTabId: opts.detachedTabId,
    events: {
      mcpApprovalSettled: createEmitter<{
        approvalId: string;
        outcome: 'approved' | 'rejected' | 'expired';
        tabId?: string;
        decidedBy?: 'user' | 'timeout' | 'system';
      }>(),
      /** The arrival signal. The controller subscribes at construction to auto-open the drawer. */
      mcpApprovalRequested: createEmitter<{ risk: string; summary: string }>()
    },
    /**
     * Records what the controller asked the OS to do about the dock icon. A list, because the
     * claim is the sequence: asked on arrival, cleared once when the queue empties.
     */
    platform: { requestAttention: vi.fn(async (on: boolean) => void attention.push(on)) },
    /** `rejectAll` confirms before it answers up to 25 requests at once. */
    confirm: { ask: async () => opts.confirm ?? true },
    drawer: {
      isOpen: (id: string) => drawerOpen.value && id === 'mcp-activity',
      openDrawers: () => (drawerOpen.value ? ['mcp-activity'] : []),
      open: vi.fn(() => drawerOpen.set(true)),
      close: vi.fn(() => drawerOpen.set(false))
    },
    editorBuffer: {
      getCode: (tabId: string) => editorCode.get(tabId),
      setCode: (tabId: string, code: string) => editorCode.set(tabId, code),
      // There is no Monaco here, so this records the ask and answers what the case set — the two
      // outcomes the caller branches on are "the viewport moved" and "it is not on screen".
      revealMatch: (tabId: string, needle: string) => {
        reveals.push({ tabId, needle });
        return revealAnswer;
      }
    },
    toast: {
      success: vi.fn(),
      error: (message: string) => toasts.push(message),
      info: (message: string) => infoToasts.push(message),
      warning: vi.fn()
    },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => {
      nowCalls += 1;
      return clock;
    }
  } as unknown as Record<string, unknown>;

  const c = createTestController(mcpActivityController, { deps: deps as never, props: undefined });

  return {
    c,
    calls,
    /** Hold every `tab.setCode` on the wire until the returned release is called. */
    holdCodeWrites: () => {
      let release: () => void = () => {};
      codeGate = new Promise<void>((resolve) => {
        release = resolve;
      });
      return () => {
        codeGate = null;
        release();
      };
    },
    toasts,
    infoToasts,
    /** Every `revealMatch` ask, in order. */
    reveals,
    /** Every `platform.requestAttention` argument, in order. */
    attention,
    /** What `revealMatch` answers. `false` is the miss arm the toast exists for. */
    setRevealAnswer: (value: boolean) => {
      revealAnswer = value;
    },
    deps,
    events: deps['events'] as {
      mcpApprovalSettled: ReturnType<
        typeof createEmitter<{
          approvalId: string;
          outcome: 'approved' | 'rejected' | 'expired';
          tabId?: string;
          decidedBy?: 'user' | 'timeout' | 'system';
        }>
      >;
      mcpApprovalRequested: ReturnType<typeof createEmitter<{ risk: string; summary: string }>>;
    },
    release: () => held.shift()?.(),
    openDrawer: () => drawerOpen.set(true),
    setEditorCode: (tabId: string, code: string) => editorCode.set(tabId, code),
    /**
     * What typing does in the app: the buffer holds the text and the tab's controller submits it to
     * the window's save lane, which the approval flushes.
     */
    editorCodeOf: (tabId: string) => editorCode.get(tabId),
    /** A SQL draft: what `tab.get` reads, and the text its editor shows. */
    setDraft: (draft: unknown, shown: string) => {
      draftHolder = draft;
      editorCode.set((draft as { id: string }).id, shown);
    },
    /** The request the tab's controller shows, as the window's save lane keeps it. */
    showRequest: (tabId: string, revision: number, request: unknown) =>
      (deps['commands'] as CommandPort)
        .saveLanes()
        .observeRequest(tabId, revision, request as never),
    typeCode: (tabId: string, code: string) => {
      editorCode.set(tabId, code);
      (deps['commands'] as CommandPort).saveLanes().submitCode(tabId, code);
    },
    /** Move the injected clock. The interval reads it on each tick. */
    setClock: (ms: number) => {
      clock = ms;
    },
    nowCalls: () => nowCalls,
    /** Settings arriving is what opens the `mcpOn` gate. */
    setSettings: (value: MCPSettings | undefined) => {
      settingsHolder = value;
      if (value) mcpSettingsQuery.replace(value);
    },
    setApprovals: (rows: MCPPendingApproval[]) => {
      approvalsHolder = rows;
      mcpPendingApprovalsQuery.replace(rows);
    },
    setActivity: (rows: MCPActivityListRow[]) => {
      activityHolder = rows;
    }
  };
}

/** The reconciliation invalidate every silent-drop path fires. */
let approvalsInvalidate: MockInstance;

beforeEach(() => {
  vi.useFakeTimers();
  approvalsInvalidate = vi
    .spyOn(mcpPendingApprovalsQuery, 'invalidate')
    .mockImplementation(() => Promise.resolve());
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('mcpActivityController — the MCP gate', () => {
  it('holds everything closed until the settings say the server is on', () => {
    // Conservative before load, like the Footer's pill: no approval surface may appear for a
    // user who does not run an MCP server.
    const { c, calls } = setup();

    expect(c.api.mcpOn.value).toBe(false);
    expect(c.api.pending.value).toEqual([]);
    expect(c.api.pendingCount.value).toBe(0);
    expect(c.api.cards.value).toEqual([]);
    expect(calls.some((call) => call.path === 'mcp.listPendingApprovals')).toBe(false);

    c.dispose();
  });

  it('opens when MCP is enabled, and closes again when it is turned off', () => {
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([approval()]);

    expect(t.c.api.mcpOn.value).toBe(true);
    expect(t.c.api.pendingCount.value).toBe(1);

    // The subscription detaches, so the queue reads EMPTY rather than stale — nothing can offer
    // to approve an operation against a server that is no longer listening.
    t.setSettings(settings({ enabled: false }));

    expect(t.c.api.mcpOn.value).toBe(false);
    expect(t.c.api.pending.value).toEqual([]);

    t.c.dispose();
  });
});

describe('mcpActivityController — the queue', () => {
  // `pending` cannot tell "nothing is waiting" from "we have not been told yet": both are an
  // empty array, and `mcp.focusApprovals` branches on that difference. The case that matters is
  // an approval already waiting when the window opens. A live arrival auto-opens the drawer, but
  // a RESTORED one emits no arrival, so the footer badge is the only sign it exists.
  it('separates a queue that has not answered from one that answered nothing', () => {
    const t = setup();
    t.setSettings(settings());

    // Before the read lands: empty, and loading.
    expect(t.c.api.pending.value).toEqual([]);
    expect(t.c.api.isQueueLoading.value).toBe(true);

    // Answered, and empty. The chord must decline here, so the key stays free.
    t.setApprovals([]);
    expect(t.c.api.pending.value).toEqual([]);
    expect(t.c.api.isQueueLoading.value).toBe(false);

    // Answered, with something in it.
    t.setApprovals([approval({ id: 'a' })]);
    expect(t.c.api.pending.value.map((a) => a.id)).toEqual(['a']);
    expect(t.c.api.isQueueLoading.value).toBe(false);

    t.c.dispose();
  });

  it('sorts oldest first, tiebreaking on id', () => {
    // The sidecar sorts by an insertion sequence it does not send, and `requestedAt` is epoch
    // MILLISECONDS — two approvals raised in one tick tie. A queue whose order changes between
    // two renders of the same state is one nobody can click through.
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([
      approval({ id: 'b', requestedAt: 2000 }),
      approval({ id: 'a', requestedAt: 2000 }),
      approval({ id: 'c', requestedAt: 1000 })
    ]);

    expect(t.c.api.pending.value.map((a) => a.id)).toEqual(['c', 'a', 'b']);

    t.c.dispose();
  });

  it('caps the card stack and reports the overflow', () => {
    const t = setup();
    t.setSettings(settings());
    t.setApprovals(
      ['a', 'b', 'c', 'd', 'e'].map((id, i) => approval({ id, requestedAt: 1000 + i }))
    );

    expect(t.c.api.cards.value.map((card) => card.approval.id)).toEqual(['a', 'b', 'c']);
    expect(MAX_CARDS).toBe(3);
    expect(t.c.api.overflowCount.value).toBe(2);
    // The badge counts what is WAITING, not what is on screen.
    expect(t.c.api.pendingCount.value).toBe(5);

    t.c.dispose();
  });

  it('reports a destructive approval anywhere in the queue', () => {
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([approval({ id: 'a' }), approval({ id: 'z', risk: 'destructive' })]);

    expect(t.c.api.hasDestructivePending.value).toBe(true);

    t.c.dispose();
  });

  /**
   * The two surfaces answer a decision-in-flight differently, and both answers are deliberate:
   * the corner is an offer (once answered there is nothing left to offer, and a card still up
   * invites a second click), the drawer is a list (a row leaving under the pointer loses the
   * reader their place — it goes inert instead, off `resolving`).
   */
  it('drops a decision in flight from the cards and keeps it in the drawer queue', () => {
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([approval({ id: 'a' }), approval({ id: 'b', requestedAt: 2000 })]);

    expect(t.c.api.queue.value.map((card) => card.approval.id)).toEqual(['a', 'b']);

    void t.c.api.approve('a');

    expect(t.c.api.resolving.value['a']).toBe('approved');
    expect(t.c.api.cards.value.map((card) => card.approval.id)).toEqual(['b']);
    // Still in the queue the drawer renders, and the heading counts these rows.
    expect(t.c.api.queue.value.map((card) => card.approval.id)).toEqual(['a', 'b']);
    t.c.dispose();
  });

  it('counts the overflow off the undecided cards, not the whole queue', () => {
    const t = setup();
    t.setSettings(settings());
    t.setApprovals(['a', 'b', 'c', 'd'].map((id, i) => approval({ id, requestedAt: 1000 + i })));
    expect(t.c.api.overflowCount.value).toBe(1);

    void t.c.api.approve('a');

    // Three undecided left, which is exactly the cap — nothing is hidden any more.
    expect(t.c.api.cards.value.map((card) => card.approval.id)).toEqual(['b', 'c', 'd']);
    expect(t.c.api.overflowCount.value).toBe(0);
    t.c.dispose();
  });

  it('suppresses the cards while the drawer is open, without dropping the queue', () => {
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([approval()]);
    expect(t.c.api.cardsSuppressed.value).toBe(false);

    t.openDrawer();

    expect(t.c.api.cardsSuppressed.value).toBe(true);
    // The drawer shows the same queue in more detail — the cards stand down, the state does not.
    expect(t.c.api.cards.value).toHaveLength(1);

    t.c.dispose();
  });
});

describe('mcpActivityController — the countdown', () => {
  /**
   * ONE clock, and it is the TTL: the deadline that can still decide the approval by itself. The
   * 55-second hold window is transport behaviour and the decision is identical either side of it,
   * so counting it second by second would buy urgency about nothing.
   */
  it('counts down to the deadline that actually declines it', () => {
    const t = setup();
    t.setSettings(settings());
    t.setClock(541_000);
    t.setApprovals([approval({ expiresAt: 601_000 })]);

    expect(t.c.api.cards.value[0]?.expirySecondsLeft).toBe(60);

    t.setClock(601_000);
    vi.advanceTimersByTime(1000);

    expect(t.c.api.cards.value[0]?.expirySecondsLeft).toBe(0);

    t.c.dispose();
  });

  /**
   * `now` is THIS machine's clock and the timestamps are the sidecar's, so a renderer running
   * behind the sidecar computes a remainder larger than the window ever was — a ten-minute TTL
   * counting down from twenty. The window's own length is the honest ceiling.
   */
  it('never counts down from more than the window itself', () => {
    const t = setup();
    t.setSettings(settings());
    // Ten minutes behind the sidecar, against a 600s TTL (requestedAt 1000 → expiresAt 601000).
    t.setClock(-600_000);
    t.setApprovals([approval()]);

    expect(t.c.api.cards.value[0]?.expirySecondsLeft).toBe(600);

    t.c.dispose();
  });

  it('arms the tick only while something is waiting, and disarms when the queue empties', () => {
    const t = setup();
    t.setSettings(settings());

    // Nothing pending: no interval, so an idle app holds no 1s timer at all.
    const idle = t.nowCalls();
    vi.advanceTimersByTime(5000);
    expect(t.nowCalls()).toBe(idle);

    t.setApprovals([approval()]);
    const armed = t.nowCalls();
    vi.advanceTimersByTime(3000);
    expect(t.nowCalls()).toBe(armed + 3);

    t.setApprovals([]);
    const disarmed = t.nowCalls();
    vi.advanceTimersByTime(5000);
    expect(t.nowCalls()).toBe(disarmed);

    t.c.dispose();
  });

  it('stops ticking when the controller is disposed', () => {
    // Root-lifetime means this only happens on window teardown — but a leaked interval there is
    // a leaked interval, and nothing else would ever report it.
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([approval()]);

    t.c.dispose();
    const after = t.nowCalls();
    vi.advanceTimersByTime(5000);

    expect(t.nowCalls()).toBe(after);
  });
});

describe('mcpActivityController — deciding', () => {
  it('hides the card optimistically and keeps the badge until the decision lands', async () => {
    const t = setup({ hold: true });
    t.setSettings(settings());
    t.setApprovals([approval()]);

    const pending = t.c.api.approve('ap-1');

    expect(t.c.api.resolving.value).toEqual({ 'ap-1': 'approved' });
    expect(t.c.api.cards.value).toEqual([]);
    // Not the badge: "clears when decisions land" is the whole point of the pending count.
    expect(t.c.api.pendingCount.value).toBe(1);

    t.release();
    await pending;

    // The overlay survives the reply — the row is in the cached queue until the push (or the
    // 15s poll) drops it, and clearing here would flash the card back for those milliseconds.
    expect(t.c.api.resolving.value).toEqual({ 'ap-1': 'approved' });

    t.setApprovals([]);
    expect(t.c.api.resolving.value).toEqual({});

    t.c.dispose();
  });

  it('lets the first click win', async () => {
    const t = setup({ hold: true });
    t.setSettings(settings());
    t.setApprovals([approval()]);

    const first = t.c.api.approve('ap-1');
    // A second surface (the card and the review banner show the same approval), or a double
    // click. Either way the second must not reach the sidecar.
    await t.c.api.reject('ap-1');

    expect(t.calls.filter((call) => call.path === 'mcp.resolveApproval')).toHaveLength(1);
    expect(t.c.api.resolving.value).toEqual({ 'ap-1': 'approved' });

    t.release();
    await first;
    t.c.dispose();
  });

  it('drops an already-settled decision silently and reconciles', async () => {
    // `applied: false` is the broker settling the decide-vs-expiry race server-side. There is
    // nothing to tell the user — what they wanted either happened or expired.
    const t = setup({ applied: false });
    t.setSettings(settings());
    t.setApprovals([approval()]);

    await t.c.api.approve('ap-1');

    expect(t.toasts).toEqual([]);
    expect(t.c.api.resolving.value).toEqual({});
    expect(approvalsInvalidate).toHaveBeenCalled();
    // And emphatically no run: the approval was not applied by this click.
    expect(t.calls.some((call) => call.path === 'tab.execute')).toBe(false);

    t.c.dispose();
  });

  it('rolls the overlay back and reports a failed decision', async () => {
    const t = setup({ fail: new Error('sidecar unreachable') });
    t.setSettings(settings());
    t.setApprovals([approval()]);

    await t.c.api.reject('ap-1');

    expect(t.c.api.resolving.value).toEqual({});
    // The card comes back, because the approval is still waiting.
    expect(t.c.api.cards.value).toHaveLength(1);
    expect(t.toasts).toEqual(['Failed to reject the AI request']);
    expect(approvalsInvalidate).toHaveBeenCalled();

    t.c.dispose();
  });

  it('reconciles instead of writing when the approval is no longer in the queue', async () => {
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([]);

    await t.c.api.approve('gone');

    expect(t.calls.some((call) => call.path === 'mcp.resolveApproval')).toBe(false);
    expect(approvalsInvalidate).toHaveBeenCalled();

    t.c.dispose();
  });

  it('clears the overlay for an approval that expires under the click', () => {
    const t = setup({ hold: true });
    t.setSettings(settings());
    t.setApprovals([queryApproval()]);
    void t.c.api.approve('ap-q');
    expect(t.c.api.resolving.value).toEqual({ 'ap-q': 'approved' });

    t.events.mcpApprovalSettled.emit({ approvalId: 'ap-q', outcome: 'expired', tabId: 't1' });

    expect(t.c.api.resolving.value).toEqual({});

    t.release();
    t.c.dispose();
  });
});

describe('mcpActivityController — Approve & Run', () => {
  /**
   * The stored record, as `tabGetQuery.peek(tabId)` answers it. A spy rather than a cache write:
   * this controller never subscribes to `tab.get`, so its root's client is not bound to that
   * query and a `replace` would land nowhere — the same reason `serverPush.controller.client.test.ts`
   * spies the peek.
   */
  const storedCode = (code: string | null) =>
    vi.spyOn(tabGetQuery, 'peek').mockReturnValue(
      code === null
        ? undefined
        : ({
            id: 't1',
            type: 'query',
            code,
            connectionId: 'c1',
            dbName: 'shop'
          } as unknown as Tab)
    );

  it('a review covered by a modal, or clicked again, while its decision waits runs once and keeps the draft', async () => {
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([queryApproval()]);
    storedCode('db.orders.find()');
    t.typeCode('t1', 'db.orders.find({ a: 1 })');
    const release = t.holdCodeWrites();

    const deciding = t.c.api.approve('ap-q');
    // A modal covers the review surface, and a second surface is clicked meanwhile.
    publishTopModal({ id: 'logs', props: {} });
    await t.c.api.approve('ap-q');
    release();
    await deciding;
    publishTopModal(null);

    expect(
      t.calls.filter((call) => call.path === 'providerApprovals.approveAndExecute')
    ).toHaveLength(1);
    expect(t.editorCodeOf('t1')).toBe('db.orders.find({ a: 1 })');
  });

  it("claims a SQL draft's review with the SQL digest of the text on screen and the draft's revision", async () => {
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([queryApproval({ configRevision: 4 })]);
    const draft = {
      id: 't1',
      type: 'provider-query',
      connectionId: 'c1',
      providerId: 'postgresql',
      request: {
        version: 1,
        providerId: 'postgresql',
        kind: 'sql',
        database: 'shop',
        schema: 'sales',
        // The flush saved the text on screen, so the draft read after it holds that text.
        text: 'SELECT 2',
        parameters: []
      },
      requestRevision: 3,
      resultLimit: 25
    };
    vi.spyOn(tabGetQuery, 'peek').mockReturnValue(draft as unknown as Tab);
    t.setDraft(draft, 'SELECT 2');

    await t.c.api.approve('ap-q');

    const digest = await sqlReviewDigest({
      connectionId: 'c1',
      configRevision: 4,
      database: 'shop',
      schema: 'sales',
      text: 'SELECT 2',
      resultLimit: 25
    });
    expect(
      t.calls.find((call) => call.path === 'providerApprovals.approveAndExecute')?.input
    ).toEqual({
      tabId: 't1',
      approvalId: 'ap-q',
      operationId: 'op-review',
      expectedDigest: digest,
      overrideWriteProtection: false,
      expectedRequestRevision: 3
    });
    // The draft is read again after the flush; no MongoDB code write.
    expect(t.calls.some((call) => call.path === 'tab.get')).toBe(true);
    expect(t.calls.some((call) => call.path === 'tab.setCode')).toBe(false);
    t.c.dispose();
  });

  it("claims a Redis console's review with the digest of its saved text and its revision", async () => {
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([queryApproval({ configRevision: 4 })]);
    const tab = {
      id: 't1',
      type: 'redis',
      connectionId: 'c1',
      providerId: 'redis',
      database: '0',
      view: 'console',
      origin: 'mcp',
      console: { text: 'HGETALL user:42', requestRevision: 2 }
    };
    vi.spyOn(tabGetQuery, 'peek').mockReturnValue(tab as unknown as Tab);
    t.setDraft(tab, 'HGETALL user:42');

    await t.c.api.approve('ap-q');

    const digest = await writeConfirmationDigest({
      connectionId: 'c1',
      configRevision: 4,
      database: '0',
      code: 'HGETALL user:42'
    });
    expect(
      t.calls.find((call) => call.path === 'providerApprovals.approveAndExecute')?.input
    ).toEqual({
      tabId: 't1',
      approvalId: 'ap-q',
      operationId: 'op-review',
      expectedDigest: digest,
      overrideWriteProtection: false,
      expectedRequestRevision: 2
    });
    // The console is read again after its lane's flush; no MongoDB code write.
    expect(t.calls.some((call) => call.path === 'tab.get')).toBe(true);
    expect(t.calls.some((call) => call.path === 'tab.setCode')).toBe(false);
    t.c.dispose();
  });

  it("sends the card's tick with the claim of a protected Redis write, and none without a notice", async () => {
    const tab = {
      id: 't1',
      type: 'redis',
      connectionId: 'c1',
      providerId: 'redis',
      database: '0',
      view: 'console',
      origin: 'mcp',
      console: { text: 'DEL session:1 session:2', requestRevision: 2 }
    };
    const claimOf = async (approval: ReturnType<typeof queryApproval>, ticked: boolean) => {
      const t = setup();
      t.setSettings(settings());
      t.setApprovals([approval]);
      vi.spyOn(tabGetQuery, 'peek').mockReturnValue(tab as unknown as Tab);
      t.setDraft(tab, 'DEL session:1 session:2');
      await t.c.api.approve('ap-q', ticked);
      const input = t.calls.find((call) => call.path === 'providerApprovals.approveAndExecute')
        ?.input as Record<string, unknown> | undefined;
      const toasts = [...t.toasts];
      t.c.dispose();
      return { input, toasts };
    };
    const protectedCard = queryApproval({
      writeProtection: { connectionName: 'Sessions', target: '0', scope: 'database' }
    });

    expect((await claimOf(protectedCard, true)).input).toMatchObject({
      tabId: 't1',
      overrideWriteProtection: true,
      expectedRequestRevision: 2
    });
    // A tick on a card with no notice sends nothing to bypass.
    expect((await claimOf(queryApproval(), true)).input).toMatchObject({
      overrideWriteProtection: false
    });
    // A protected card with no tick claims nothing and says why.
    const unticked = await claimOf(protectedCard, false);
    expect(unticked.input).toBeUndefined();
    expect(unticked.toasts.some((message) => message.includes('Sessions'))).toBe(true);
  });

  it('refuses a Redis console whose text another window saved after this one', async () => {
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([queryApproval()]);
    const tab = {
      id: 't1',
      type: 'redis',
      connectionId: 'c1',
      providerId: 'redis',
      database: '0',
      view: 'console',
      console: { text: 'GET other', requestRevision: 3 }
    };
    vi.spyOn(tabGetQuery, 'peek').mockReturnValue(tab as unknown as Tab);
    t.setDraft(tab, 'GET k');
    // This window last saved GET k at revision 2; the stored console now holds another text.
    (t.deps['commands'] as CommandPort)
      .consoleLane()
      .observe('t1', 2, { text: 'GET k', database: '0' });

    await t.c.api.approve('ap-q');

    expect(t.calls.some((call) => call.path === 'providerApprovals.approveAndExecute')).toBe(false);
    expect(t.toasts).toContain('Failed to approve the AI request');
    t.c.dispose();
  });

  it('refuses, and claims nothing, when another window changed the values after the click', async () => {
    const request = {
      version: 1,
      providerId: 'postgresql',
      kind: 'sql',
      database: 'shop',
      schema: 'sales',
      text: 'UPDATE orders SET paid = true WHERE id = $1',
      parameters: [{ name: '1', typeOid: null, text: '7' }]
    };
    const draft = {
      id: 't1',
      type: 'provider-query',
      connectionId: 'c1',
      providerId: 'postgresql',
      request,
      requestRevision: 3,
      resultLimit: 25
    };
    for (const later of [
      // Another window saved the value 8 while the flush ran.
      { ...request, parameters: [{ name: '1', typeOid: null, text: '8' }] },
      // Or another text.
      { ...request, text: 'UPDATE orders SET paid = true' }
    ]) {
      const t = setup();
      t.setSettings(settings());
      t.setApprovals([queryApproval({ configRevision: 4 })]);
      vi.spyOn(tabGetQuery, 'peek').mockReturnValue(draft as unknown as Tab);
      t.showRequest('t1', 3, request);
      t.setDraft({ ...draft, request: later, requestRevision: 4 }, request.text);

      await t.c.api.approve('ap-q');

      expect(t.calls.some((call) => call.path === 'providerApprovals.approveAndExecute')).toBe(
        false
      );
      expect(t.toasts).toContain('Failed to approve the AI request');
      t.c.dispose();
    }
  });

  it('binds the values this window showed, at the revision the flush saved', async () => {
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([queryApproval({ configRevision: 4 })]);
    const request = {
      version: 1,
      providerId: 'postgresql',
      kind: 'sql',
      database: 'shop',
      schema: 'sales',
      text: 'SELECT * FROM orders WHERE id = $1',
      parameters: [{ name: '1', typeOid: null, text: '7' }]
    };
    const draft = {
      id: 't1',
      type: 'provider-query',
      connectionId: 'c1',
      providerId: 'postgresql',
      request,
      requestRevision: 5,
      resultLimit: 25
    };
    vi.spyOn(tabGetQuery, 'peek').mockReturnValue(draft as unknown as Tab);
    t.showRequest('t1', 5, request);
    t.setDraft(draft, request.text);

    await t.c.api.approve('ap-q');

    const digest = await sqlReviewDigest({
      connectionId: 'c1',
      configRevision: 4,
      database: 'shop',
      schema: 'sales',
      text: request.text,
      resultLimit: 25,
      parameters: request.parameters
    });
    expect(
      t.calls.find((call) => call.path === 'providerApprovals.approveAndExecute')?.input
    ).toMatchObject({ expectedDigest: digest, expectedRequestRevision: 5 });
    t.c.dispose();
  });

  it("claims a SQL draft's review when this window holds no record of the draft", async () => {
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([queryApproval({ configRevision: 4 })]);
    const draft = {
      id: 't1',
      type: 'provider-query',
      connectionId: 'c1',
      providerId: 'postgresql',
      request: {
        version: 1,
        providerId: 'postgresql',
        kind: 'sql',
        database: 'shop',
        schema: null,
        text: 'SELECT 1',
        parameters: []
      },
      requestRevision: 7,
      resultLimit: 25
    };
    // No cached record: the branch comes from the sidecar's `tab.get`.
    vi.spyOn(tabGetQuery, 'peek').mockReturnValue(undefined);
    t.setDraft(draft, 'SELECT 1');

    await t.c.api.approve('ap-q');

    const sent = t.calls.find((call) => call.path === 'providerApprovals.approveAndExecute')
      ?.input as { expectedDigest: string; expectedRequestRevision?: number };
    expect(sent.expectedRequestRevision).toBe(7);
    expect(sent.expectedDigest).toBe(
      await sqlReviewDigest({
        connectionId: 'c1',
        configRevision: 4,
        database: 'shop',
        schema: null,
        text: 'SELECT 1',
        resultLimit: 25
      })
    );
    t.c.dispose();
  });

  it('claims nothing for a SQL draft this build cannot read', async () => {
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([queryApproval({ configRevision: 4 })]);
    const draft = {
      id: 't1',
      type: 'provider-query',
      unavailable: true,
      connectionId: 'c1',
      providerId: 'postgresql',
      request: {
        version: 1,
        providerId: 'postgresql',
        kind: 'sql',
        database: 'shop',
        schema: null,
        text: 'SELECT 1',
        parameters: []
      },
      requestRevision: 3,
      resultLimit: 25
    };
    vi.spyOn(tabGetQuery, 'peek').mockReturnValue(draft as unknown as Tab);
    t.setDraft(draft, 'SELECT 1');

    await t.c.api.approve('ap-q').catch(() => {});

    expect(t.calls.some((call) => call.path === 'providerApprovals.approveAndExecute')).toBe(false);
    t.c.dispose();
  });

  it('flushes the live editor buffer, then claims the review with the digest of that code', async () => {
    // Order is the point: the claim's digest is of the code the user sees, and the sidecar runs
    // the STORED code only when the two are the same.
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([queryApproval()]);
    storedCode('db.orders.find()');
    t.typeCode('t1', 'db.orders.deleteMany({})');

    await t.c.api.approve('ap-q');

    expect(
      t.calls
        .map((call) => call.path)
        .filter((path) => path !== 'mcp.listPendingApprovals' && path !== 'tab.setCode:landed')
    ).toEqual(['tab.setCode', 'providerApprovals.approveAndExecute']);
    expect(t.calls.find((call) => call.path === 'tab.setCode')?.input).toEqual({
      id: 't1',
      code: 'db.orders.deleteMany({})',
      expectedRevision: 0
    });
    const digest = await writeConfirmationDigest({
      connectionId: 'c1',
      configRevision: 1,
      database: 'shop',
      code: 'db.orders.deleteMany({})'
    });
    expect(
      t.calls.find((call) => call.path === 'providerApprovals.approveAndExecute')?.input
    ).toEqual({
      tabId: 't1',
      approvalId: 'ap-q',
      operationId: 'op-review',
      expectedDigest: digest,
      overrideWriteProtection: false
    });
    // One step: no separate decision and no separate Run.
    expect(t.calls.some((call) => call.path === 'mcp.resolveApproval')).toBe(false);
    expect(t.calls.some((call) => call.path === 'tab.execute')).toBe(false);

    t.c.dispose();
  });

  it('waits for the save lane to land the typed text before it claims the review', async () => {
    // Real timers: the claim's digest goes through `crypto.subtle`, which a fake-timer advance
    // does not settle, so only real time shows whether the approval waited for the lane.
    vi.useRealTimers();
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([queryApproval()]);
    storedCode('db.orders.find()');
    const release = t.holdCodeWrites();
    t.typeCode('t1', 'db.orders.deleteMany({})');

    const approving = t.c.api.approve('ap-q');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(t.calls.some((call) => call.path === 'providerApprovals.approveAndExecute')).toBe(false);

    release();
    await approving;
    const paths = t.calls
      .map((call) => call.path)
      .filter((path) => path.startsWith('tab.setCode') || path.startsWith('providerApprovals.'));
    expect(paths).toEqual([
      'tab.setCode',
      'tab.setCode:landed',
      'providerApprovals.approveAndExecute'
    ]);
    vi.useFakeTimers();
  });

  it('digests with the revision the review captured, not revision 1', async () => {
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([queryApproval({ configRevision: 4 })]);
    storedCode('db.orders.find()');
    t.setEditorCode('t1', 'db.orders.find()');

    await t.c.api.approve('ap-q');

    const digest = await writeConfirmationDigest({
      connectionId: 'c1',
      configRevision: 4,
      database: 'shop',
      code: 'db.orders.find()'
    });
    expect(
      t.calls.find((call) => call.path === 'providerApprovals.approveAndExecute')?.input
    ).toMatchObject({ expectedDigest: digest });

    t.c.dispose();
  });

  it('sends the ticked override with the claim of a protected review', async () => {
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([
      queryApproval({
        writeProtection: { connectionName: 'Prod-EU', target: 'shop', scope: 'database' }
      })
    ]);
    storedCode('db.orders.deleteMany({})');
    t.setEditorCode('t1', 'db.orders.deleteMany({})');

    await t.c.api.approve('ap-q', true);

    const input = t.calls.find((call) => call.path === 'providerApprovals.approveAndExecute')
      ?.input as Record<string, unknown>;
    expect(input).toMatchObject({ tabId: 't1', overrideWriteProtection: true });
    expect(input).not.toHaveProperty('bypassWriteProtection');

    t.c.dispose();
  });

  /**
   * The override tick is LOAD-BEARING, not decoration. Whether the target is protected is read off
   * the APPROVAL, because only the sidecar knows. Whether to send the override is the user's tick,
   * on a card whose confirming button is inert until then. That is the same flag and the same
   * sidecar guard the toolbar's confirm uses, so approving here is never a weaker gesture than
   * typing the query. A keyboard path, a stale render or a new surface that forgot the tick must
   * all stop here.
   */
  it('refuses to approve a protected request without the override, and says why', async () => {
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([
      queryApproval({
        writeProtection: { connectionName: 'Prod-EU', target: 'shop', scope: 'database' }
      })
    ]);
    storedCode('db.orders.deleteMany({})');
    t.setEditorCode('t1', 'db.orders.deleteMany({})');

    await t.c.api.approve('ap-q');

    // Nothing resolved and nothing ran — a refusal here is recoverable, a write is not.
    expect(t.calls.some((call) => call.path === 'mcp.resolveApproval')).toBe(false);
    expect(t.calls.some((call) => call.path === 'tab.execute')).toBe(false);
    expect(t.toasts.some((message) => message.includes('Prod-EU'))).toBe(true);

    t.c.dispose();
  });

  it('sends no override for an unprotected review, even when one was ticked', async () => {
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([queryApproval()]);
    storedCode('db.orders.find()');
    t.setEditorCode('t1', 'db.orders.find()');

    await t.c.api.approve('ap-q', true);

    expect(
      t.calls.find((call) => call.path === 'providerApprovals.approveAndExecute')?.input
    ).toMatchObject({ overrideWriteProtection: false });

    t.c.dispose();
  });

  it('does not write the buffer back when it matches the stored code', async () => {
    // The buffer is SEEDED from the record when the tab loads, so an untouched tab always has
    // one — writing it back would be a round trip in front of the thing the user is waiting for.
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([queryApproval()]);
    storedCode('db.orders.find()');
    t.setEditorCode('t1', 'db.orders.find()');

    await t.c.api.approve('ap-q');

    expect(t.calls.some((call) => call.path === 'tab.setCode')).toBe(false);
    expect(t.calls.some((call) => call.path === 'providerApprovals.approveAndExecute')).toBe(true);

    t.c.dispose();
  });

  it('does not write anything back for a tab no editor has rendered', async () => {
    // The corner card can approve a query for a tab the user never opened: no buffer, so
    // nothing could have been edited.
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([queryApproval()]);
    storedCode('db.orders.find()');

    await t.c.api.approve('ap-q');

    expect(t.calls.some((call) => call.path === 'tab.setCode')).toBe(false);

    t.c.dispose();
  });

  it('does not write anything back when no record is cached to compare against', async () => {
    // The other side of the same question: with nothing to diff against there is no way to know
    // the buffer is an EDIT rather than a stale seed, and writing it would be a guess.
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([queryApproval()]);
    storedCode(null);
    t.setEditorCode('t1', 'db.orders.deleteMany({})');

    await t.c.api.approve('ap-q');

    expect(t.calls.some((call) => call.path === 'tab.setCode')).toBe(false);
    expect(t.calls.some((call) => call.path === 'providerApprovals.approveAndExecute')).toBe(true);

    t.c.dispose();
  });

  it('runs nothing when the query approval is REJECTED', async () => {
    // The tab stays open as an ordinary tab — a user often rejects in order to edit and run it
    // themselves — but nothing executes on their behalf.
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([queryApproval()]);
    storedCode('db.orders.find()');
    t.setEditorCode('t1', 'db.orders.deleteMany({})');

    await t.c.api.reject('ap-q');

    expect(t.calls.some((call) => call.path === 'tab.setCode')).toBe(false);
    expect(t.calls.some((call) => call.path === 'tab.execute')).toBe(false);

    t.c.dispose();
  });

  it('runs nothing for a TOOL approval — the broker executes those itself', async () => {
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([approval()]);

    await t.c.api.approve('ap-1');

    expect(t.calls.some((call) => call.path === 'tab.execute')).toBe(false);

    t.c.dispose();
  });
});

describe('mcpActivityController — the notes of a review that ended', () => {
  it('records a timed-out query approval against its tab, and dismisses it', () => {
    const t = setup();
    t.setSettings(settings());

    t.events.mcpApprovalSettled.emit({ approvalId: 'ap-q', outcome: 'expired', tabId: 't1' });

    expect(t.c.api.reviewEndNotes.value).toEqual({ t1: 'expired' });

    t.c.api.dismissReviewNote('t1');

    expect(t.c.api.reviewEndNotes.value).toEqual({});

    t.c.dispose();
  });

  it("records a declined review as the user's, or as Monghoul's", () => {
    const t = setup();
    t.setSettings(settings());

    t.events.mcpApprovalSettled.emit({
      approvalId: 'a',
      outcome: 'rejected',
      tabId: 't1',
      decidedBy: 'user'
    });
    t.events.mcpApprovalSettled.emit({
      approvalId: 'b',
      outcome: 'rejected',
      tabId: 't2',
      decidedBy: 'system'
    });

    expect(t.c.api.reviewEndNotes.value).toEqual({ t1: 'declined', t2: 'cancelled' });

    t.c.dispose();
  });

  it('records nothing for an approval, or for a request with no tab', () => {
    const t = setup();
    t.setSettings(settings());

    t.events.mcpApprovalSettled.emit({ approvalId: 'a', outcome: 'approved', tabId: 't1' });
    t.events.mcpApprovalSettled.emit({ approvalId: 'c', outcome: 'expired' });
    t.events.mcpApprovalSettled.emit({ approvalId: 'd', outcome: 'rejected', decidedBy: 'user' });

    expect(t.c.api.reviewEndNotes.value).toEqual({});

    t.c.dispose();
  });
});

/** The tab IDs a tab's toolbar and Run read to lock themselves. */
describe('mcpActivityController — the tabs under review', () => {
  it('publishes the tab of each pending query review, and nothing once it is decided', () => {
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([queryApproval({ tabId: 't1' }), approval({ id: 'ap-tool' })]);

    expect([...readReviewedTabs().value]).toEqual(['t1']);

    t.setApprovals([]);
    expect(readReviewedTabs().value.size).toBe(0);

    t.setApprovals([queryApproval({ tabId: 't2' })]);
    expect([...readReviewedTabs().value]).toEqual(['t2']);
    t.c.dispose();
    // The root that published them is gone, so nothing is under review in its window.
    expect(readReviewedTabs().value.size).toBe(0);
  });
});

describe('mcpActivityController — Copy to new query', () => {
  it('opens a MongoDB query tab of the user with the code on screen, after the review tab', async () => {
    const t = setup();
    t.setSettings(settings());
    vi.spyOn(tabGetQuery, 'peek').mockReturnValue({
      id: 't1',
      type: 'query',
      title: 'MCP Query (Review)',
      connectionId: 'c1',
      dbName: 'shop',
      code: 'db.orders.find()',
      readPreference: 'secondary'
    } as unknown as Tab);
    t.setEditorCode('t1', 'db.orders.find({ paid: true })');

    expect(await t.c.api.copyToNewQuery('t1')).toBe(true);

    expect(t.calls.find((call) => call.path === 'tab.addQuery')?.input).toEqual({
      connectionId: 'c1',
      dbName: 'shop',
      code: 'db.orders.find({ paid: true })',
      title: 'MCP Query (Review) (copy)',
      insertAfterTabId: 't1',
      readPreference: 'secondary'
    });
    // A new tab of the user's own: nothing runs, and no approval is answered.
    expect(t.calls.some((call) => call.path === 'tab.execute')).toBe(false);
    expect(t.calls.some((call) => call.path.startsWith('providerApprovals'))).toBe(false);
    t.c.dispose();
  });

  it('opens a SQL draft with the target of the request and the text on screen', async () => {
    const t = setup();
    t.setSettings(settings());
    const request = {
      version: 1,
      providerId: 'postgresql',
      kind: 'sql',
      database: 'shop',
      schema: 'sales',
      text: 'SELECT 1',
      parameters: []
    };
    t.setDraft(
      {
        id: 't1',
        type: 'provider-query',
        title: 'Orders',
        connectionId: 'c1',
        providerId: 'postgresql',
        request,
        requestRevision: 2,
        resultLimit: 25
      },
      'SELECT 2'
    );

    expect(await t.c.api.copyToNewQuery('t1')).toBe(true);

    expect(t.calls.find((call) => call.path === 'providerTabs.create')?.input).toEqual({
      connectionId: 'c1',
      title: 'Orders (copy)',
      request: { ...request, text: 'SELECT 2' }
    });
    t.c.dispose();
  });

  it('says so when the tab cannot be read, and opens nothing', async () => {
    const t = setup();
    t.setSettings(settings());
    t.setDraft({ id: 't1', type: 'markdown' }, '');

    expect(await t.c.api.copyToNewQuery('t1')).toBe(false);

    expect(t.toasts).toEqual(['The query could not be copied']);
    expect(t.calls.some((call) => call.path === 'tab.addQuery')).toBe(false);
    t.c.dispose();
  });
});

describe('mcpActivityController — the drawer', () => {
  it('does not read the activity feed until the drawer opens', async () => {
    const t = setup();
    t.setSettings(settings());
    t.setActivity([activityRow('r1'), activityRow('r2')]);

    expect(t.c.api.feed.value).toEqual([]);
    expect(t.calls.some((call) => call.path === 'mcp.getActivity')).toBe(false);

    t.openDrawer();
    await vi.advanceTimersByTimeAsync(0);

    expect(t.calls.find((call) => call.path === 'mcp.getActivity')?.input).toEqual({ limit: 50 });
    expect(t.c.api.feed.value.map((row) => row.id)).toEqual(['r1', 'r2']);

    t.c.dispose();
  });

  it('opens and closes the drawer through the deps seam', () => {
    const t = setup();
    const drawer = t.deps['drawer'] as { open: MockInstance; close: MockInstance };

    t.c.api.openDrawer();
    expect(drawer.open).toHaveBeenCalledWith('mcp-activity');

    t.c.api.closeDrawer();
    expect(drawer.close).toHaveBeenCalledWith('mcp-activity');

    t.c.dispose();
  });

  /**
   * The arrival EVENT opens the panel, not the pending queue: a queue that is still non-empty
   * would re-open the drawer every poll, so closing it with three requests waiting would fight
   * the user once a second. One arrival, one open.
   */
  it('opens the drawer when an approval arrives', () => {
    const t = setup();
    const drawer = t.deps['drawer'] as { open: MockInstance };
    drawer.open.mockClear();

    t.events.mcpApprovalRequested.emit({ risk: 'write', summary: 'Clone database shop' });

    expect(drawer.open).toHaveBeenCalledWith('mcp-activity');

    t.c.dispose();
  });

  /**
   * The dock bounce. `requestUserAttention` is a no-op while the app is focused, so the controller
   * does not ask whether the window is minimized and there is nothing here to fake about that —
   * the claim is only that the arrival reaches the OS at all.
   */
  it('asks the OS for attention when an approval arrives', () => {
    const t = setup();
    t.attention.length = 0;

    t.events.mcpApprovalRequested.emit({ risk: 'write', summary: 'Clone database shop' });

    expect(t.attention).toEqual([true]);

    t.c.dispose();
  });

  /**
   * The path that needs the clear. Answering a request focuses the window, and both macOS and
   * Windows stop on focus. A request that EXPIRES while the user is away does not, so an icon
   * would go on asking about a question that no longer exists.
   */
  it('stops asking once the queue empties, and only on the transition', () => {
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([approval()]);
    t.attention.length = 0;

    t.setApprovals([]);
    expect(t.attention).toEqual([false]);

    // A later change with the queue already empty must not ask again.
    t.setApprovals([]);
    expect(t.attention).toEqual([false]);

    t.c.dispose();
  });

  it('brings an approval’s query tab to the front', () => {
    // A query approval is about code, and the code is on a tab. The card offers the way onto it;
    // this is the write that gets there.
    const t = setup();

    t.c.api.openTab('t-9');

    expect(t.calls).toContainEqual({ path: 'tab.activate', input: { id: 't-9' } });

    t.c.dispose();
  });

  /**
   * The scan is server-side and produces IDENTIFIERS, not positions, so the match is found in the
   * live buffer. That also survives the user editing the query, where a stored line number would
   * point at whatever moved into its place.
   */
  it('jumps a tab’s editor to a method the banner named', () => {
    const t = setup();

    t.c.api.revealInTab('t-9', 'dropDatabase');

    expect(t.reveals).toEqual([{ tabId: 't-9', needle: 'dropDatabase' }]);
    expect(t.infoToasts).toEqual([]);

    t.c.dispose();
  });

  /**
   * A miss means the identifier is not in the editor on screen: the user deleted it, the tab is in
   * the builder, or it is open in another window. A button that does nothing on a click is a
   * defect, so the controller says so.
   */
  it('says so when there is nothing on screen to jump to', () => {
    const t = setup();
    t.setRevealAnswer(false);

    t.c.api.revealInTab('t-9', 'deleteMany');

    expect(t.infoToasts).toEqual([
      'Couldn’t jump to deleteMany — it is not in the editor on screen.'
    ]);

    t.c.dispose();
  });

  it('reports the live clients off the settings record', () => {
    const t = setup();
    expect(t.c.api.sessionClients.value).toEqual([]);

    t.setSettings(
      settings({
        activeSessions: 1,
        activeClients: [
          { sessionId: 's-1', clientName: 'Claude Code', connectedAt: 5, lastActivity: 5 }
        ]
      })
    );

    expect(t.c.api.sessionClients.value).toEqual([
      { sessionId: 's-1', clientName: 'Claude Code', connectedAt: 5, lastActivity: 5 }
    ]);

    t.c.dispose();
  });
});

/**
 * The editor buffer is per-WINDOW. A query tab detached into its own webview keeps its unsaved
 * code there, so the main window's corner card has nothing to flush and would run whatever the
 * debounced `tab.setCode` last stored — not what the person reading the other window approved.
 * "What I reviewed is not what ran" is the one failure this surface cannot have.
 */
describe('mcpActivityController — approving a query whose editor is in another window', () => {
  const detachedQuery = () => queryApproval({ tabId: 't-detached' });

  it('blocks approval from the main window, and says where to answer', async () => {
    const t = setup({ detachedTabs: ['t-detached'] });
    t.setSettings(settings());
    t.setApprovals([detachedQuery()]);
    await vi.advanceTimersByTimeAsync(0);

    expect(t.c.api.queue.value[0]?.approveBlockedReason).toContain('detached window');

    t.c.dispose();
  });

  it('allows it in the detached window that owns the tab', async () => {
    const t = setup({ detachedTabs: ['t-detached'], detachedTabId: 't-detached' });
    t.setSettings(settings());
    t.setApprovals([detachedQuery()]);
    await vi.advanceTimersByTimeAsync(0);

    expect(t.c.api.queue.value[0]?.approveBlockedReason).toBeNull();

    t.c.dispose();
  });

  it('leaves an ordinary attached tab alone', async () => {
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([queryApproval()]);
    await vi.advanceTimersByTimeAsync(0);

    expect(t.c.api.queue.value[0]?.approveBlockedReason).toBeNull();

    t.c.dispose();
  });

  /**
   * A hint jumps to itself only when it is a name in the code. A Redis card's hints are the
   * review's sentences, so the card shows them as plain text.
   */
  it('marks a MongoDB or SQL card as naming code, and a Redis card as not', async () => {
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([
      queryApproval({ id: 'ap-mongo', destructiveHints: ['drop'] }),
      queryApproval({
        id: 'ap-sql',
        tabId: 't2',
        destructiveHints: ['DELETE'],
        argsPreview: { code: 'DELETE FROM t', providerId: 'postgresql' }
      }),
      queryApproval({
        id: 'ap-redis',
        tabId: 't3',
        destructiveHints: ['DEL or UNLINK of more than one key'],
        argsPreview: { code: "DEL 'a' 'b'", providerId: 'redis' }
      })
    ]);
    await vi.advanceTimersByTimeAsync(0);

    expect(
      Object.fromEntries(t.c.api.queue.value.map((card) => [card.approval.id, card.hintsInCode]))
    ).toEqual({ 'ap-mongo': true, 'ap-sql': true, 'ap-redis': false });

    t.c.dispose();
  });

  /** The button is disabled, so this is the keyboard / stale-render / future-surface path. */
  it('refuses the decision itself rather than running stale code', async () => {
    const t = setup({ detachedTabs: ['t-detached'] });
    t.setSettings(settings());
    t.setApprovals([detachedQuery()]);
    await vi.advanceTimersByTimeAsync(0);

    await t.c.api.approve('ap-q');

    expect(t.calls.some((call) => call.path === 'mcp.resolveApproval')).toBe(false);
    expect(t.calls.some((call) => call.path === 'tab.execute')).toBe(false);
    expect(t.toasts.join(' ')).toContain('detached window');

    t.c.dispose();
  });

  /** Declining needs no editor buffer, and should not require finding the window first. */
  it('still allows rejecting from anywhere', async () => {
    const t = setup({ detachedTabs: ['t-detached'] });
    t.setSettings(settings());
    t.setApprovals([detachedQuery()]);
    await vi.advanceTimersByTimeAsync(0);

    await t.c.api.reject('ap-q');

    expect(t.calls.some((call) => call.path === 'mcp.resolveApproval')).toBe(true);

    t.c.dispose();
  });
});

/**
 * "Approve, and stop asking me about this one for now", and the bulk decline.
 *
 * Both exist for the same failure: a queue a human cannot answer at the rate a model fills it.
 */
describe('mcpActivityController — approval fatigue', () => {
  it('sends trustForSession only on the trusting approve', async () => {
    const t = setup();
    t.setSettings(settings());
    // Two rows, because the optimistic overlay refuses a second decision on the same id — which
    // is the "first click wins" guard, and correct.
    t.setApprovals([approval(), approval({ id: 'ap-2' })]);

    await t.c.api.approve('ap-1');
    await t.c.api.approveAndTrust('ap-2');

    const resolves = t.calls.filter((call) => call.path === 'mcp.resolveApproval');
    // The ordinary approve carries no grant at all rather than `false`: absent means "leave the
    // policy alone", which is what the router's optional field reads it as.
    expect(resolves[0]?.input).toEqual({ approvalId: 'ap-1', decision: 'approved' });
    expect(resolves[1]?.input).toEqual({
      approvalId: 'ap-2',
      decision: 'approved',
      trustForSession: true
    });

    t.c.dispose();
  });

  it('never sends a grant with a rejection', async () => {
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([approval()]);

    await t.c.api.reject('ap-1');

    expect(t.calls.find((call) => call.path === 'mcp.resolveApproval')?.input).toEqual({
      approvalId: 'ap-1',
      decision: 'rejected'
    });
    t.c.dispose();
  });

  it('declines the whole queue after a confirm', async () => {
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([approval(), approval({ id: 'ap-2' })]);

    await t.c.api.rejectAll();

    expect(t.calls.some((call) => call.path === 'mcp.rejectAllApprovals')).toBe(true);
    t.c.dispose();
  });

  it('does nothing when the confirm is declined', async () => {
    const t = setup({ confirm: false });
    t.setSettings(settings());
    t.setApprovals([approval()]);

    await t.c.api.rejectAll();

    expect(t.calls.some((call) => call.path === 'mcp.rejectAllApprovals')).toBe(false);
    t.c.dispose();
  });

  it('does not confirm an empty queue', async () => {
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([]);

    await t.c.api.rejectAll();

    expect(t.calls.some((call) => call.path === 'mcp.rejectAllApprovals')).toBe(false);
    t.c.dispose();
  });
});

/**
 * A protected SQL write, approved with the tick: the claim carries the override, as MongoDB's
 * does. A claim that sends `false` for a ticked override makes the sidecar fail the approval.
 */
describe('mcpActivityController — a protected SQL write', () => {
  it('sends the ticked override with the claim of a SQL draft', async () => {
    const t = setup();
    t.setSettings(settings());
    t.setApprovals([
      queryApproval({
        writeProtection: { connectionName: 'Prod', target: 'shop', scope: 'database' }
      })
    ]);
    const draft = {
      id: 't1',
      type: 'provider-query',
      connectionId: 'c1',
      providerId: 'postgresql',
      request: {
        version: 1,
        providerId: 'postgresql',
        kind: 'sql',
        database: 'shop',
        schema: null,
        text: 'DELETE FROM orders WHERE id = 1',
        parameters: []
      },
      requestRevision: 2,
      resultLimit: 25
    };
    vi.spyOn(tabGetQuery, 'peek').mockReturnValue(draft as unknown as Tab);
    t.setDraft(draft, 'DELETE FROM orders WHERE id = 1');

    await t.c.api.approve('ap-q', true);

    expect(
      t.calls.find((call) => call.path === 'providerApprovals.approveAndExecute')?.input
    ).toMatchObject({ overrideWriteProtection: true });
    t.c.dispose();
  });
});
