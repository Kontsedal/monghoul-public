import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { AtomicEvent } from '@shared/events';
import {
  runWithMCPActivityContext,
  unattendedTransportGeneration
} from '@sidecar/mcp/activity/mcpActivityContext';
import {
  type ApprovalActivityRecorder,
  type ApprovalBroker,
  type ApprovalRequestInput,
  createApprovalBroker,
  type MCPToolResult
} from '@sidecar/mcp/approval/approvalBroker';
import {
  endTransportGeneration,
  startTransportGeneration
} from '@sidecar/mcp/transport/transportGeneration';
import { RequestConflictError } from '@sidecar/providers/providerUnavailable';
import { rejection } from '@tests/helpers/rejection';

/**
 * The broker on its own, with every collaborator faked.
 *
 * Its whole job is orderings: a click landing as the TTL fires, a client that hung up before the
 * user answered, two surfaces deciding at once. None of those is visible through a real MCP
 * client, which only ever sees one branch per call. So this file drives the state machine
 * directly and asserts the three things a wrong ordering costs: an operation that runs twice,
 * one that never runs at all, and an audit row that stays `pending` forever.
 *
 * A fresh broker per case, because the shipped one is a module singleton and the leak it would
 * cause across a suite is exactly the bug `clearForTests` exists for.
 */

interface FakeActivity extends ApprovalActivityRecorder {
  rows: Array<{
    id: string;
    input: Parameters<ApprovalActivityRecorder['record']>[0];
    patches: Array<Parameters<ApprovalActivityRecorder['resolve']>[1]>;
  }>;
}

function fakeActivity(): FakeActivity {
  const rows: FakeActivity['rows'] = [];
  return {
    rows,
    record: async (input) => {
      const row = { id: `activity-${rows.length + 1}`, input, patches: [] };
      rows.push(row);
      return { id: row.id };
    },
    resolve: async (id, patch) => {
      rows.find((row) => row.id === id)?.patches.push(patch);
    }
  };
}

const OK: MCPToolResult = { content: [{ type: 'text', text: 'done' }] };

/** Long enough that no case reaches it unless it means to. */
const LONG_HOLD = 60_000;

/** Lets a fire-and-forget `runApproved` finish before the assertions read its result. */
const drain = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('ApprovalBroker', () => {
  let broker: ApprovalBroker;
  let activity: FakeActivity;
  let events: AtomicEvent[];
  let telemetry: Array<{ event: string; properties?: Record<string, unknown> }>;

  beforeEach(() => {
    activity = fakeActivity();
    events = [];
    telemetry = [];
    nth = 0;
    broker = createApprovalBroker({
      activity,
      broadcast: (event) => events.push(event),
      track: (event, properties) => telemetry.push({ event, properties })
    });
  });

  afterEach(() => broker.clearForTests());

  /**
   * A DIFFERENT operation each time, which is why `rawArgs` carries a counter.
   *
   * Two requests with identical arguments coalesce into one approval (see the `coalescing` block
   * below), which every case that just wants two approvals would otherwise trip over. A case that
   * wants the retry behaviour passes `rawArgs` itself.
   */
  let nth = 0;
  function request(overrides: Partial<ApprovalRequestInput> = {}) {
    nth += 1;
    return broker.request({
      kind: 'tool',
      toolName: 'profile_delete',
      risk: 'destructive',
      sessionId: 'session-1',
      summary: 'An AI client wants to delete connection Staging.',
      argsPreview: { connectionId: 'conn-1' },
      rawArgs: { connectionId: `conn-${nth}` },
      connectionId: 'conn-1',
      connectionName: 'Staging',
      ...overrides
    });
  }

  const types = () => events.map((event) => event.type);
  const names = () => telemetry.map((entry) => entry.event);

  describe('request', () => {
    it('opens a pending approval, announces it, and records it as pending', async () => {
      const { approval, rejectedAtCapacity } = await request();

      expect(rejectedAtCapacity).toBe(false);
      expect(approval.status).toBe('pending');
      expect(approval.holdUntil).toBeGreaterThan(approval.requestedAt);
      expect(approval.expiresAt).toBeGreaterThan(approval.holdUntil);
      expect(types()).toEqual(['mcp:approval-requested']);
      expect(names()).toEqual(['mcp:approval_requested']);
      expect(activity.rows).toHaveLength(1);
      expect(activity.rows[0]?.input.outcome).toBe('pending');
      expect(activity.rows[0]?.input.riskClass).toBe('destructive');
      expect(broker.listPending().map((entry) => entry.id)).toEqual([approval.id]);
    });

    it('indexes a query approval by its tab', async () => {
      const { approval } = await request({ kind: 'query', tabId: 'tab-7' });

      expect(broker.findByTabId('tab-7')?.id).toBe(approval.id);
      expect(broker.findByTabId('tab-nope')).toBeUndefined();
    });

    /**
     * The 26th. Refused rather than queued: a model in a loop can outpace any human, and an
     * unbounded queue turns into a corner stack nobody can clear plus a thousand `pending` audit
     * rows retention is forbidden to evict.
     */
    it('refuses past the pending cap, without an event or a pending row', async () => {
      for (let i = 0; i < 25; i++) await request();
      const before = events.length;

      const { approval, rejectedAtCapacity } = await request();

      expect(rejectedAtCapacity).toBe(true);
      expect(approval.status).toBe('rejected');
      expect(events.length).toBe(before);
      expect(broker.listPending()).toHaveLength(25);
      // One row, so the refusal is auditable, and `error`, not `pending`, because nobody will ever
      // settle it.
      expect(activity.rows).toHaveLength(26);
      expect(activity.rows[25]?.input.outcome).toBe('error');
    });
  });

  /**
   * The hold window converts to a poll after 55 seconds and the answer says so, but a client that
   * calls the tool again instead of polling would cost the user a card per retry, all of them for
   * one operation. Answering a run of identical cards is how people learn to answer without
   * reading, which is a worse safety failure than any wording on one of them.
   *
   * The window is the safety property, and the last two cases here are the ones that hold it: only
   * an UNANSWERED request collapses, and only within the session that raised it.
   */
  describe('coalescing a retry', () => {
    const retry = { rawArgs: { connectionId: 'conn-same' } };

    it('attaches an identical request to the one waiting, with no second card or row', async () => {
      const { approval: first } = await request(retry);
      const before = events.length;

      const second = await request(retry);

      expect(second.coalesced).toBe(true);
      expect(second.approval.id).toBe(first.id);
      expect(events.length).toBe(before);
      expect(activity.rows).toHaveLength(1);
      expect(broker.listPending()).toHaveLength(1);
    });

    /** Counted as the request it was, so the retry rate is measurable rather than invisible. */
    it('still reports the request, marked as coalesced', async () => {
      await request(retry);
      await request(retry);

      expect(names()).toEqual(['mcp:approval_requested', 'mcp:approval_requested']);
      expect(telemetry[1]?.properties?.['coalesced']).toBe(true);
      expect(telemetry[0]?.properties?.['coalesced']).toBeUndefined();
    });

    /**
     * The reason the whole thing is safe to do at all: one card, one execution, and the retry gets
     * the real result rather than being told the approved operation produced nothing.
     */
    it('runs the operation once and answers both callers with its result', async () => {
      let runs = 0;
      const countedRun = async () => {
        runs += 1;
        return OK;
      };
      const { approval: first } = await request({ ...retry, execute: countedRun });
      const { approval: second } = await request({ ...retry, execute: countedRun });

      await broker.resolve(first.id, 'approved', 'user');
      const [a, b] = await Promise.all([
        broker.runApproved(first.id),
        broker.runApproved(second.id)
      ]);

      expect(runs).toBe(1);
      expect(a).toEqual(OK);
      expect(b).toEqual(OK);
    });

    /** A retry cannot be the reason the queue is full — it adds nothing to it. */
    it('does not consume queue capacity', async () => {
      for (let i = 0; i < 30; i++) await request(retry);

      expect(broker.listPending()).toHaveLength(1);
      expect(broker.hasCapacity()).toBe(true);
    });

    /** Decided is decided. The next identical call is a new ask, and gets asked about. */
    it('raises a fresh approval once the first has been answered', async () => {
      const { approval: first } = await request(retry);
      await broker.resolve(first.id, 'rejected', 'user');

      const second = await request(retry);

      expect(second.coalesced).toBe(false);
      expect(second.approval.id).not.toBe(first.id);
      expect(second.approval.status).toBe('pending');
    });

    /** Two assistants asking for the same thing are two asks, and two rows, under two sessions. */
    it('keeps sessions apart', async () => {
      const { approval: first } = await request({ ...retry, sessionId: 'session-a' });
      const second = await request({ ...retry, sessionId: 'session-b' });

      expect(second.coalesced).toBe(false);
      expect(second.approval.id).not.toBe(first.id);
      expect(activity.rows).toHaveLength(2);
    });

    /** Key ORDER is the client's, and a JSON object is unordered. It must not decide this. */
    it('sees through a reordered argument object', async () => {
      const { approval: first } = await request({ rawArgs: { a: 1, b: { c: 2, d: 3 } } });
      const second = await request({ rawArgs: { b: { d: 3, c: 2 }, a: 1 } });

      expect(second.coalesced).toBe(true);
      expect(second.approval.id).toBe(first.id);
    });

    /** Asked BEFORE setup work: `query_execute` opens its review tab off this answer. */
    it('findPendingDuplicate names the approval a retry would join', async () => {
      const identity = {
        kind: 'tool' as const,
        toolName: 'profile_delete',
        sessionId: 'session-1',
        rawArgs: retry.rawArgs
      };

      expect(broker.findPendingDuplicate(identity)).toBeUndefined();
      const { approval } = await request(retry);
      expect(broker.findPendingDuplicate(identity)?.id).toBe(approval.id);

      await broker.resolve(approval.id, 'rejected', 'user');
      expect(broker.findPendingDuplicate(identity)).toBeUndefined();
    });

    /**
     * Two callers on one approval, and the first of them times out. It must not tell the broker
     * that nobody is holding: that decides whether the operation runs inline or fires and forgets,
     * and getting it wrong here runs a deferred thunk under a caller still waiting.
     */
    it('keeps the surviving holder when one of two times out', async () => {
      let runs = 0;
      const countedRun = async () => {
        runs += 1;
        return OK;
      };
      const { approval } = await request({ ...retry, execute: countedRun });
      const patient = broker.waitForDecision(approval.id, LONG_HOLD);

      expect(await broker.waitForDecision(approval.id, 5)).toBe('hold_elapsed');
      await broker.resolve(approval.id, 'approved', 'user');

      expect(await patient).toBe('approved');
      await drain();
      // Still zero: with a holder left, approving hands execution BACK rather than starting it.
      expect(runs).toBe(0);
      expect(await broker.runApproved(approval.id)).toEqual(OK);
      expect(runs).toBe(1);
    });
  });

  describe('resolve', () => {
    /**
     * The false-green this table exists to prevent, in its subtlest form. Approving a query is
     * the end of the BROKER's involvement and the beginning of nothing else: the renderer runs
     * the tab. Filing `success` here means an approved query that then fails is recorded as
     * having worked, and nothing ever corrects it.
     */
    it('records the decision on a claimed query but leaves its row open', async () => {
      const { approval } = await request({ kind: 'query', tabId: 'tab-1' });

      broker.claimQuery(approval.id, { modifiedByUser: false });
      await Promise.resolve();

      expect(broker.get(approval.id)?.decidedBy).toBe('user');
      expect(types()).toEqual(['mcp:approval-requested', 'mcp:approval-resolved']);
      expect(activity.rows[0]?.patches).toHaveLength(1);
      // No outcome in the patch: the row keeps the `pending` it was recorded with until the run.
      expect(activity.rows[0]?.patches[0]?.outcome).toBeUndefined();
      expect(activity.rows[0]?.patches[0]?.approval?.decision).toBe('approved');
      expect(activity.rows[0]?.patches[0]?.approval?.latencyMs).toBeGreaterThanOrEqual(0);
    });

    it('records a rejection as rejected, with the decision on the same row', async () => {
      const { approval } = await request({ kind: 'query', tabId: 'tab-1' });

      expect(await broker.resolve(approval.id, 'rejected', 'user')).toEqual({
        applied: true,
        status: 'rejected'
      });
      expect(activity.rows).toHaveLength(1);
      expect(activity.rows[0]?.patches[0]?.outcome).toBe('rejected');
      expect(names()).toEqual(['mcp:approval_requested', 'mcp:approval_resolved']);
    });

    /** A second click is a stale button, not an error. */
    it('is idempotent, and runs the thunk exactly once', async () => {
      let runs = 0;
      const { approval } = await request({
        execute: async () => {
          runs += 1;
          return OK;
        }
      });

      const first = await broker.resolve(approval.id, 'approved', 'user');
      const second = await broker.resolve(approval.id, 'approved', 'user');
      const third = await broker.resolve(approval.id, 'rejected', 'user');
      await drain();

      expect(first.applied).toBe(true);
      expect(second.applied).toBe(false);
      expect(third.applied).toBe(false);
      expect(third.status).toBe('completed');
      expect(runs).toBe(1);
    });

    it('runs an approved call as the user, so no MCP transport generation owns it', async () => {
      let seenInCall: number | undefined;
      let seenInRun: number | undefined = -1;
      // The tool call itself runs under its generation, as the audit wrapper sets it.
      const { approval } = await runWithMCPActivityContext({ transportGeneration: 7 }, async () => {
        seenInCall = unattendedTransportGeneration();
        return request({
          execute: async () => {
            seenInRun = unattendedTransportGeneration();
            return OK;
          }
        });
      });

      await broker.resolve(approval.id, 'approved', 'user');
      await drain();

      expect(seenInCall).toBe(7);
      expect(seenInRun).toBeUndefined();
    });

    it('answers applied:false for an approval it has never heard of', async () => {
      expect(await broker.resolve('nope', 'approved', 'user')).toEqual({
        applied: false,
        status: 'expired'
      });
    });

    it('does nothing when the approval already expired', async () => {
      let runs = 0;
      const { approval } = await request({
        execute: async () => {
          runs += 1;
          return OK;
        }
      });
      await broker.expireAll('test');

      const result = await broker.resolve(approval.id, 'approved', 'user');
      await drain();

      expect(result).toEqual({ applied: false, status: 'expired' });
      expect(runs).toBe(0);
    });
  });

  describe('waitForDecision', () => {
    it('returns the decision when one lands inside the window', async () => {
      const { approval } = await request({ kind: 'query' });

      const waiting = broker.waitForDecision(approval.id, LONG_HOLD);
      await broker.resolve(approval.id, 'rejected', 'user');

      expect(await waiting).toBe('rejected');
    });

    /** The window closing is not a decision: the card stays up and the AI starts polling. */
    it('answers hold_elapsed and leaves the approval pending', async () => {
      const { approval } = await request();

      expect(await broker.waitForDecision(approval.id, 10)).toBe('hold_elapsed');
      expect(broker.get(approval.id)?.status).toBe('pending');
      expect(broker.listPending()).toHaveLength(1);
    });

    it('detaches on an aborted signal without deciding anything', async () => {
      const { approval } = await request();
      const controller = new AbortController();

      const waiting = broker.waitForDecision(approval.id, LONG_HOLD, controller.signal);
      controller.abort();

      expect(await waiting).toBe('detached');
      expect(broker.get(approval.id)?.status).toBe('pending');
    });

    it('answers immediately for a signal that was already aborted', async () => {
      const { approval } = await request();

      expect(await broker.waitForDecision(approval.id, LONG_HOLD, AbortSignal.abort())).toBe(
        'detached'
      );
    });

    it('answers expired for an approval it does not hold', async () => {
      expect(await broker.waitForDecision('nope', LONG_HOLD)).toBe('expired');
    });
  });

  describe('requests under an operation ID', () => {
    it('records the operation and the submitted digest on the pending row', async () => {
      await request({ operationId: 'gen.op-1', submittedDigest: 'sub-1' });
      expect(activity.rows[0]?.input).toMatchObject({
        outcome: 'pending',
        operationId: 'gen.op-1',
        submittedDigest: 'sub-1'
      });
    });

    it('answers a repeat of the same submission with its request, and adds no second one', async () => {
      const first = await request({ operationId: 'gen.op-1', submittedDigest: 'sub-1' });
      const again = await request({ operationId: 'gen.op-1', submittedDigest: 'sub-1' });

      expect(again.coalesced).toBe(true);
      expect(again.approval.id).toBe(first.approval.id);
      expect(activity.rows).toHaveLength(1);
      expect(broker.findByOperationId('gen.op-1')?.id).toBe(first.approval.id);
    });

    it('refuses other input under a held operation ID, settled or not', async () => {
      const first = await request({ operationId: 'gen.op-1', submittedDigest: 'sub-1' });
      const other = await rejection(request({ operationId: 'gen.op-1', submittedDigest: 'sub-2' }));
      expect(other).toBeInstanceOf(RequestConflictError);
      await broker.resolve(first.approval.id, 'rejected', 'user');
      const none = await rejection(request({ operationId: 'gen.op-1' }));
      expect(none).toBeInstanceOf(RequestConflictError);
      expect(activity.rows).toHaveLength(1);
    });

    it('finds nothing for an operation it never held', () => {
      expect(broker.findByOperationId('gen.none')).toBeUndefined();
    });

    it('writes whether the user edited, and the executed digest, on the claim', async () => {
      const { approval } = await request({
        kind: 'query',
        tabId: 'tab-run',
        operationId: 'gen.op-q',
        submittedDigest: 'sub-q'
      });
      broker.claimQuery(approval.id, { modifiedByUser: true, executedDigest: 'exec-q' });
      await drain();

      expect(activity.rows[0]?.patches[0]).toMatchObject({
        approval: { decision: 'approved' },
        modifiedByUser: true,
        executedDigest: 'exec-q'
      });
    });
  });

  describe('claimQuery and settleClaimedQuery', () => {
    const ANSWER = { content: [{ type: 'text' as const, text: '{"status":"success"}' }] };

    it('resolve cannot approve a query review: only its claim can', async () => {
      const { approval } = await request({ kind: 'query', tabId: 'tab-run' });
      expect(await broker.resolve(approval.id, 'approved', 'user')).toEqual({
        applied: false,
        status: 'pending'
      });
      expect(broker.get(approval.id)?.status).toBe('pending');
    });

    it('claims a pending review once, synchronously, and hands holders the approval', async () => {
      const { approval } = await request({ kind: 'query', tabId: 'tab-run' });
      const holding = broker.waitForDecision(approval.id, LONG_HOLD);

      const first = broker.claimQuery(approval.id, { modifiedByUser: true });
      const second = broker.claimQuery(approval.id, { modifiedByUser: false });

      expect(first.claimed).toBe(true);
      expect(first.approval).toMatchObject({ status: 'executing', modifiedByUser: true });
      expect(second).toMatchObject({ claimed: false, approval: { status: 'executing' } });
      expect(await holding).toBe('approved');
    });

    it('does not claim a rejected, expired or unknown review, or a tool approval', async () => {
      const rejected = (await request({ kind: 'query', tabId: 'tab-r' })).approval;
      await broker.resolve(rejected.id, 'rejected', 'user');
      expect(broker.claimQuery(rejected.id, { modifiedByUser: false }).claimed).toBe(false);
      expect(broker.claimQuery('nope', { modifiedByUser: false })).toEqual({
        claimed: false,
        approval: undefined
      });
      const tool = (await request()).approval;
      expect(broker.claimQuery(tool.id, { modifiedByUser: false }).claimed).toBe(false);
    });

    it('settles the row and the entry with the run, success and failure alike', async () => {
      const ok = (await request({ kind: 'query', tabId: 'tab-ok' })).approval;
      broker.claimQuery(ok.id, { modifiedByUser: false });
      await broker.settleClaimedQuery(ok.id, {
        outcome: 'success',
        answer: ANSWER,
        operationLogId: 'log-1',
        durationMs: 12
      });
      expect(broker.get(ok.id)?.status).toBe('completed');
      expect(broker.getResult(ok.id)).toEqual(ANSWER);
      const [okPatch] = activity.rows[0]?.patches.slice(-1) ?? [];
      expect(okPatch).toMatchObject({
        outcome: 'success',
        operationLogId: 'log-1',
        durationMs: 12
      });

      const bad = (await request({ kind: 'query', tabId: 'tab-bad' })).approval;
      broker.claimQuery(bad.id, { modifiedByUser: false });
      await broker.settleClaimedQuery(bad.id, {
        outcome: 'error',
        answer: ANSWER,
        error: 'Write protection blocked: deleteMany'
      });
      expect(broker.get(bad.id)?.status).toBe('failed');
      const [badPatch] = activity.rows[1]?.patches.slice(-1) ?? [];
      expect(badPatch).toMatchObject({ outcome: 'error' });
      expect(badPatch?.error).toContain('Write protection blocked');

      // A write whose COMMIT reply was lost is unknown in the audit, never an error.
      const lost = (await request({ kind: 'query', tabId: 'tab-lost' })).approval;
      broker.claimQuery(lost.id, { modifiedByUser: false });
      await broker.settleClaimedQuery(lost.id, { outcome: 'unknown', answer: ANSWER });
      const [lostPatch] = activity.rows[2]?.patches.slice(-1) ?? [];
      expect(lostPatch).toMatchObject({ outcome: 'unknown' });
    });

    it('settles a claimed review once, and never one that was not claimed', async () => {
      const { approval } = await request({ kind: 'query', tabId: 'tab-once' });
      await broker.settleClaimedQuery(approval.id, { outcome: 'success', answer: ANSWER });
      expect(broker.get(approval.id)?.status).toBe('pending');

      broker.claimQuery(approval.id, { modifiedByUser: false });
      await broker.settleClaimedQuery(approval.id, { outcome: 'success', answer: ANSWER });
      await broker.settleClaimedQuery(approval.id, { outcome: 'error', answer: ANSWER });
      expect(broker.get(approval.id)?.status).toBe('completed');
    });

    it('tells a refused review to release what it reserved, once', async () => {
      let released = 0;
      const { approval } = await request({
        kind: 'query',
        tabId: 'tab-release',
        onRefused: () => {
          released += 1;
        }
      });
      await broker.resolve(approval.id, 'rejected', 'user');
      await broker.resolve(approval.id, 'rejected', 'user');
      expect(released).toBe(1);
    });

    it('releases a review that expires, on the MCP stop or on its timer', async () => {
      let released = 0;
      const { approval } = await request({
        kind: 'query',
        tabId: 'tab-expire',
        onRefused: () => {
          released += 1;
        }
      });
      await broker.expireAll('mcp_disabled');
      expect(broker.get(approval.id)?.status).toBe('expired');
      expect(released).toBe(1);

      const previous = process.env['MONGHOUL_MCP_APPROVAL_TTL_MS'];
      process.env['MONGHOUL_MCP_APPROVAL_TTL_MS'] = '20';
      const short = createApprovalBroker({ activity, broadcast: (event) => events.push(event) });
      try {
        let timedOut = 0;
        const { approval: timed } = await short.request({
          kind: 'query',
          toolName: 'query_execute',
          risk: 'destructive',
          sessionId: null,
          summary: 'x',
          argsPreview: {},
          onRefused: () => {
            timedOut += 1;
          }
        });
        expect(await short.waitForDecision(timed.id, 10_000)).toBe('expired');
        expect(timedOut).toBe(1);
      } finally {
        short.clearForTests();
        if (previous === undefined) delete process.env['MONGHOUL_MCP_APPROVAL_TTL_MS'];
        else process.env['MONGHOUL_MCP_APPROVAL_TTL_MS'] = previous;
      }
    });

    it('an MCP stop expires the pending requests of its generation only', async () => {
      // The counter is shared by the process, so another test may have ended a fixed number.
      const before = startTransportGeneration();
      const generation = startTransportGeneration();
      const ours = await request({ transportGeneration: generation });
      const earlier = await request({ transportGeneration: before });
      const notMcp = await request();
      const decided = await request({ transportGeneration: generation });
      await broker.resolve(decided.approval.id, 'rejected', 'user');

      expect(await broker.expireGeneration(generation)).toBe(1);

      expect(broker.get(ours.approval.id)?.status).toBe('expired');
      expect(broker.get(ours.approval.id)?.decidedBy).toBe('system');
      expect(broker.get(earlier.approval.id)?.status).toBe('pending');
      expect(broker.get(notMcp.approval.id)?.status).toBe('pending');
      expect(broker.get(decided.approval.id)?.status).toBe('rejected');
      expect(await broker.expireGeneration(generation)).toBe(0);
    });

    it('a request raised after its generation ended expires at once', async () => {
      let released = 0;
      const ended = startTransportGeneration();
      endTransportGeneration({ stopByTransportGeneration: () => 0 });
      const late = await request({
        kind: 'query',
        tabId: 'tab-late-gen',
        transportGeneration: ended,
        onRefused: () => {
          released += 1;
        }
      });
      const open = await request({ transportGeneration: startTransportGeneration() });

      expect(late.approval.status).toBe('expired');
      expect(broker.get(late.approval.id)?.decidedBy).toBe('system');
      expect(released).toBe(1);
      expect(open.approval.status).toBe('pending');
    });

    it('the stop marks every request of the generation before its first await', async () => {
      const generation = startTransportGeneration();
      const first = await request({ transportGeneration: generation });
      const second = await request({ transportGeneration: generation });

      const stopping = broker.expireGeneration(generation);
      expect(broker.get(first.approval.id)?.status).toBe('expired');
      expect(broker.get(second.approval.id)?.status).toBe('expired');
      await stopping;
      startTransportGeneration();
    });

    it('a profile delete rejects what targets the profile, by connection or copy target', async () => {
      const byConnection = await request({ connectionId: 'gone' });
      const byTarget = await request({
        connectionId: 'source',
        rawArgs: { targetConnectionId: 'gone', n: 1 }
      });
      const review = await request({ kind: 'query', tabId: 'tab-gone', connectionId: 'gone' });
      const other = await request({
        connectionId: 'kept',
        rawArgs: { targetConnectionId: 'kept2' }
      });

      expect(await broker.rejectForProfile('gone')).toBe(3);

      for (const { approval } of [byConnection, byTarget, review]) {
        expect(broker.get(approval.id)?.status).toBe('rejected');
        expect(broker.get(approval.id)?.decidedBy).toBe('system');
      }
      expect(broker.get(other.approval.id)?.status).toBe('pending');
    });

    it('does not claim a review past its expiry, though its timer has not fired', async () => {
      const { approval } = await request({ kind: 'query', tabId: 'tab-late' });
      const realNow = Date.now;
      Date.now = () => approval.expiresAt;
      try {
        expect(broker.claimQuery(approval.id, { modifiedByUser: false }).claimed).toBe(false);
      } finally {
        Date.now = realNow;
      }
      expect(broker.get(approval.id)?.status).toBe('pending');
    });
  });

  describe('hasCapacity', () => {
    it('reports the cap before a caller has done any setup work', async () => {
      expect(broker.hasCapacity()).toBe(true);
      for (let i = 0; i < 25; i++) await request();
      expect(broker.hasCapacity()).toBe(false);
    });
  });

  describe('runApproved', () => {
    /**
     * The whole point of the deferred path: the client gave up, the user approved anyway, and the
     * operation runs once, with its result kept for `operation_get` to hand back.
     */
    it('executes after the holder has detached, exactly once, and stores the result', async () => {
      let runs = 0;
      const { approval } = await request({
        execute: async () => {
          runs += 1;
          return OK;
        }
      });
      const controller = new AbortController();
      const waiting = broker.waitForDecision(approval.id, LONG_HOLD, controller.signal);
      controller.abort();
      expect(await waiting).toBe('detached');

      await broker.resolve(approval.id, 'approved', 'user');
      await drain();

      expect(runs).toBe(1);
      expect(broker.getResult(approval.id)).toEqual(OK);
      expect(broker.getResult(approval.id)).toEqual(OK);
      expect(broker.get(approval.id)?.status).toBe('completed');
      // pending → executing → completed, each re-broadcast in full so the renderer can upsert.
      expect(types()).toEqual([
        'mcp:approval-requested',
        'mcp:approval-resolved',
        'mcp:approval-resolved',
        'mcp:approval-resolved'
      ]);
      expect(activity.rows[0]?.patches.at(-1)).toMatchObject({ outcome: 'success' });
      expect(activity.rows[0]?.patches.at(-1)?.durationMs).toBeGreaterThanOrEqual(0);
    });

    /**
     * The row is the ONLY thing on screen about an approved operation while it runs: it left the
     * "Waiting for you" queue the moment the decision landed, and `outcome` stays `pending` until
     * the thunk settles. So an approved `mongodb_database_copy` would read as *waiting* for the
     * minute it took, which is the whole of "I approved it and nothing happened". The decision
     * lands on the row BEFORE the thunk starts, and `pending` + `approved` is what the feed reads
     * to say *running*.
     *
     * It is also the only write that survives a sidecar dying mid-operation. Without it, the
     * approval and its latency would be written only by the settle at the end.
     */
    it('writes the decision onto the row before the thunk runs, without settling it', async () => {
      let seenWhileRunning: { outcome?: string; decision?: string } | undefined;
      const { approval } = await request({
        execute: async () => {
          const patch = activity.rows[0]?.patches.at(-1);
          seenWhileRunning = { outcome: patch?.outcome, decision: patch?.approval?.decision };
          return OK;
        }
      });

      await broker.resolve(approval.id, 'approved', 'user');
      await drain();

      // Read from INSIDE the thunk: afterwards the settle has overwritten it.
      expect(seenWhileRunning?.decision).toBe('approved');
      expect(seenWhileRunning?.outcome).toBeUndefined();
      expect(activity.rows[0]?.patches).toHaveLength(2);
    });

    it('does not run twice when the holder claims it after a deferred run', async () => {
      let runs = 0;
      const { approval } = await request({
        execute: async () => {
          runs += 1;
          return OK;
        }
      });

      await broker.resolve(approval.id, 'approved', 'user');
      await drain();
      const second = await broker.runApproved(approval.id);

      expect(runs).toBe(1);
      expect(second).toEqual(OK);
    });

    it('records a tool that answered isError as an error, not a success', async () => {
      const failure: MCPToolResult = {
        content: [{ type: 'text', text: 'Connection not found' }],
        isError: true
      };
      const { approval } = await request({ execute: async () => failure });

      await broker.resolve(approval.id, 'approved', 'user');
      await drain();

      expect(broker.get(approval.id)?.status).toBe('failed');
      expect(activity.rows[0]?.patches.at(-1)?.outcome).toBe('error');
      expect(activity.rows[0]?.patches.at(-1)?.error).toBe('Connection not found');
    });

    /** A thunk nobody is holding cannot throw at anyone, so it has to become a readable result. */
    it('turns a thrown thunk into a stored error result', async () => {
      const { approval } = await request({
        execute: async () => {
          throw new Error('the driver gave up');
        }
      });

      await broker.resolve(approval.id, 'approved', 'user');
      await drain();

      expect(broker.get(approval.id)?.status).toBe('failed');
      expect(broker.getResult(approval.id)?.isError).toBe(true);
      expect(activity.rows[0]?.patches.at(-1)?.error).toBe('the driver gave up');
    });

    it('reports the artifacts the thunk created onto the same audit row', async () => {
      const { setMCPActivityContext } = await import('@sidecar/mcp/activity/mcpActivityContext');
      const { approval } = await request({
        execute: async () => {
          setMCPActivityContext({ tabId: 'tab-9', operationLogId: 'log-9' });
          return OK;
        }
      });

      await broker.resolve(approval.id, 'approved', 'user');
      await drain();

      expect(activity.rows[0]?.patches.at(-1)?.tabId).toBe('tab-9');
      expect(activity.rows[0]?.patches.at(-1)?.operationLogId).toBe('log-9');
    });

    /** A scope narrowed after the approval is a different row from a driver that failed. */
    it('records a thunk refused by the scope as denied_scope', async () => {
      const { setMCPActivityContext } = await import('@sidecar/mcp/activity/mcpActivityContext');
      const { approval } = await request({
        execute: async () => {
          setMCPActivityContext({ deniedScope: true });
          return { content: [{ type: 'text', text: 'Out of MCP scope' }], isError: true };
        }
      });

      await broker.resolve(approval.id, 'approved', 'user');
      await drain();

      expect(activity.rows[0]?.patches.at(-1)?.outcome).toBe('denied_scope');
      expect(broker.get(approval.id)?.status).toBe('failed');
    });

    it('never executes a query review: its claim runs it', async () => {
      const { approval } = await request({ kind: 'query', tabId: 'tab-1' });

      broker.claimQuery(approval.id, { modifiedByUser: false });

      expect(await broker.runApproved(approval.id)).toBeNull();
      expect(broker.get(approval.id)?.status).toBe('executing');
    });
  });

  describe('expireAll', () => {
    it('expires everything pending and leaves the settled alone', async () => {
      const { approval: first } = await request({ kind: 'query' });
      const { approval: second } = await request({ kind: 'query' });
      await broker.resolve(second.id, 'rejected', 'user');

      await broker.expireAll('mcp_disabled');

      expect(broker.get(first.id)?.status).toBe('expired');
      expect(broker.get(first.id)?.decidedBy).toBe('system');
      expect(broker.get(second.id)?.status).toBe('rejected');
      expect(broker.listPending()).toEqual([]);
      expect(types()).toContain('mcp:approval-expired');
      expect(names()).toContain('mcp:approval_expired');
      expect(activity.rows[0]?.patches[0]?.outcome).toBe('expired');
    });
  });

  describe('listRecent', () => {
    it('answers newest first, whatever their state', async () => {
      const { approval: first } = await request({ kind: 'query', toolName: 'query_execute' });
      const { approval: second } = await request({ kind: 'query', toolName: 'theme_delete' });
      await broker.resolve(first.id, 'rejected', 'user');

      expect(broker.listRecent().map((entry) => entry.id)).toEqual([second.id, first.id]);
    });
  });

  describe('the retention sweep', () => {
    it('drops a settled approval once its result has aged out', async () => {
      const previousSweep = process.env['MONGHOUL_MCP_SWEEP_MS'];
      const previousRetention = process.env['MONGHOUL_MCP_RESULT_RETENTION_MS'];
      process.env['MONGHOUL_MCP_SWEEP_MS'] = '10';
      process.env['MONGHOUL_MCP_RESULT_RETENTION_MS'] = '10';
      const short = createApprovalBroker({ activity });

      try {
        const { approval } = await short.request({
          kind: 'tool',
          toolName: 'theme_delete',
          risk: 'destructive',
          sessionId: null,
          summary: 'x',
          argsPreview: {},
          execute: async () => OK
        });
        await short.resolve(approval.id, 'approved', 'user');
        await drain();
        expect(short.getResult(approval.id)).toEqual(OK);

        await new Promise((resolve) => setTimeout(resolve, 80));

        // Gone entirely, which is what makes `operation_get` answer its definitive "may have
        // expired, or the app restarted" rather than a stale success.
        expect(short.get(approval.id)).toBeUndefined();
        expect(short.getResult(approval.id)).toBeUndefined();
      } finally {
        short.clearForTests();
        if (previousSweep === undefined) delete process.env['MONGHOUL_MCP_SWEEP_MS'];
        else process.env['MONGHOUL_MCP_SWEEP_MS'] = previousSweep;
        if (previousRetention === undefined) delete process.env['MONGHOUL_MCP_RESULT_RETENTION_MS'];
        else process.env['MONGHOUL_MCP_RESULT_RETENTION_MS'] = previousRetention;
      }
    });

    /**
     * Two approvals, one tab: reject a query on it, then ask for another. Sweeping the settled one
     * must not delete the tab index outright, which would unhook the LIVE approval and take
     * `result_get`'s pending answer and the close-the-tab rejection with it.
     */
    it('leaves the tab index alone when the entry it sweeps is not the one indexed', async () => {
      const previousSweep = process.env['MONGHOUL_MCP_SWEEP_MS'];
      const previousRetention = process.env['MONGHOUL_MCP_RESULT_RETENTION_MS'];
      process.env['MONGHOUL_MCP_SWEEP_MS'] = '10';
      process.env['MONGHOUL_MCP_RESULT_RETENTION_MS'] = '10';
      const short = createApprovalBroker({ activity });

      try {
        const query = {
          kind: 'query' as const,
          toolName: 'query_execute',
          risk: 'destructive' as const,
          sessionId: null,
          summary: 'x',
          argsPreview: {},
          tabId: 'tab-shared'
        };
        const { approval: first } = await short.request(query);
        await short.resolve(first.id, 'rejected', 'user');
        const { approval: second } = await short.request(query);

        await new Promise((resolve) => setTimeout(resolve, 80));

        expect(short.get(first.id)).toBeUndefined();
        expect(short.findByTabId('tab-shared')?.id).toBe(second.id);
      } finally {
        short.clearForTests();
        if (previousSweep === undefined) delete process.env['MONGHOUL_MCP_SWEEP_MS'];
        else process.env['MONGHOUL_MCP_SWEEP_MS'] = previousSweep;
        if (previousRetention === undefined) delete process.env['MONGHOUL_MCP_RESULT_RETENTION_MS'];
        else process.env['MONGHOUL_MCP_RESULT_RETENTION_MS'] = previousRetention;
      }
    });

    /** A clone can run for minutes. Sweeping it mid-flight makes `operation_get` deny it exists. */
    it('never sweeps an approval whose thunk is still running', async () => {
      const previousSweep = process.env['MONGHOUL_MCP_SWEEP_MS'];
      const previousRetention = process.env['MONGHOUL_MCP_RESULT_RETENTION_MS'];
      process.env['MONGHOUL_MCP_SWEEP_MS'] = '10';
      process.env['MONGHOUL_MCP_RESULT_RETENTION_MS'] = '10';
      const short = createApprovalBroker({ activity });
      let release!: () => void;
      const slow = new Promise<void>((resolve) => {
        release = resolve;
      });

      try {
        const { approval } = await short.request({
          kind: 'tool',
          toolName: 'mongodb_database_copy',
          risk: 'destructive',
          sessionId: null,
          summary: 'x',
          argsPreview: {},
          execute: async () => {
            await slow;
            return OK;
          }
        });
        await short.resolve(approval.id, 'approved', 'user');
        await drain();
        expect(short.get(approval.id)?.status).toBe('executing');

        await new Promise((resolve) => setTimeout(resolve, 80));

        expect(short.get(approval.id)?.status).toBe('executing');
        // The sweep reads the retention on each tick. A 10 ms retention after the release lets a
        // tick under load remove the settled result before `getResult` reads it, so the claim
        // ends at the wait above and the read below runs with a long retention.
        process.env['MONGHOUL_MCP_RESULT_RETENTION_MS'] = '600000';
        release();
        await drain();
        expect(short.getResult(approval.id)).toEqual(OK);
      } finally {
        release();
        short.clearForTests();
        if (previousSweep === undefined) delete process.env['MONGHOUL_MCP_SWEEP_MS'];
        else process.env['MONGHOUL_MCP_SWEEP_MS'] = previousSweep;
        if (previousRetention === undefined) delete process.env['MONGHOUL_MCP_RESULT_RETENTION_MS'];
        else process.env['MONGHOUL_MCP_RESULT_RETENTION_MS'] = previousRetention;
      }
    });

    it('never sweeps a pending approval, however old', async () => {
      const previousSweep = process.env['MONGHOUL_MCP_SWEEP_MS'];
      const previousRetention = process.env['MONGHOUL_MCP_RESULT_RETENTION_MS'];
      process.env['MONGHOUL_MCP_SWEEP_MS'] = '10';
      process.env['MONGHOUL_MCP_RESULT_RETENTION_MS'] = '10';
      const short = createApprovalBroker({ activity });

      try {
        const { approval } = await short.request({
          kind: 'query',
          toolName: 'query_execute',
          risk: 'destructive',
          sessionId: null,
          summary: 'x',
          argsPreview: {},
          tabId: 'tab-3'
        });

        await new Promise((resolve) => setTimeout(resolve, 80));

        expect(short.get(approval.id)?.status).toBe('pending');
        expect(short.findByTabId('tab-3')?.id).toBe(approval.id);
      } finally {
        short.clearForTests();
        if (previousSweep === undefined) delete process.env['MONGHOUL_MCP_SWEEP_MS'];
        else process.env['MONGHOUL_MCP_SWEEP_MS'] = previousSweep;
        if (previousRetention === undefined) delete process.env['MONGHOUL_MCP_RESULT_RETENTION_MS'];
        else process.env['MONGHOUL_MCP_RESULT_RETENTION_MS'] = previousRetention;
      }
    });
  });

  describe('dispose', () => {
    it('stops the expiry timers: a disposed broker expires nothing', async () => {
      const previous = process.env['MONGHOUL_MCP_APPROVAL_TTL_MS'];
      process.env['MONGHOUL_MCP_APPROVAL_TTL_MS'] = '20';
      const short = createApprovalBroker({ activity, broadcast: (event) => events.push(event) });
      try {
        const { approval } = await short.request({
          kind: 'tool',
          toolName: 'profile_delete',
          risk: 'destructive',
          sessionId: null,
          summary: 'x',
          argsPreview: {}
        });
        short.dispose();
        await new Promise((resolve) => setTimeout(resolve, 60));
        expect(short.get(approval.id)?.status).toBe('pending');
      } finally {
        short.clearForTests();
        if (previous === undefined) delete process.env['MONGHOUL_MCP_APPROVAL_TTL_MS'];
        else process.env['MONGHOUL_MCP_APPROVAL_TTL_MS'] = previous;
      }
    });
  });

  describe('the TTL', () => {
    it('auto-rejects an approval nobody answered', async () => {
      const previous = process.env['MONGHOUL_MCP_APPROVAL_TTL_MS'];
      process.env['MONGHOUL_MCP_APPROVAL_TTL_MS'] = '20';
      const short = createApprovalBroker({ activity, broadcast: (event) => events.push(event) });

      try {
        const { approval } = await short.request({
          kind: 'query',
          toolName: 'query_execute',
          risk: 'destructive',
          sessionId: null,
          summary: 'x',
          argsPreview: {}
        });

        expect(await short.waitForDecision(approval.id, 10_000)).toBe('expired');
        expect(short.get(approval.id)?.decidedBy).toBe('timeout');
        expect(types()).toContain('mcp:approval-expired');
      } finally {
        short.clearForTests();
        if (previous === undefined) delete process.env['MONGHOUL_MCP_APPROVAL_TTL_MS'];
        else process.env['MONGHOUL_MCP_APPROVAL_TTL_MS'] = previous;
      }
    });
  });

  describe('clearForTests', () => {
    it('drops everything, including the tab index', async () => {
      await request({ kind: 'query', tabId: 'tab-1' });

      broker.clearForTests();

      expect(broker.listPending()).toEqual([]);
      expect(broker.listRecent()).toEqual([]);
      expect(broker.findByTabId('tab-1')).toBeUndefined();
    });
  });

  /**
   * The user's side of `MAX_PENDING`. The broker refuses a 26th request and tells the client the
   * queue is full; without `rejectAll` the user could only answer twenty-five cards one at a time,
   * and a model in a loop fills the queue faster than a human empties it.
   */
  describe('rejectAll', () => {
    it('declines every pending approval as the user, and says how many', async () => {
      const a = await request();
      const b = await request({ toolName: 'mongodb_database_copy' });

      expect(await broker.rejectAll()).toBe(2);

      // A DECISION, not an expiry: the client is told not to retry rather than that nobody
      // answered in time, which is the difference between the two bulk paths.
      expect(broker.get(a.approval.id)?.status).toBe('rejected');
      expect(broker.get(a.approval.id)?.decidedBy).toBe('user');
      expect(broker.get(b.approval.id)?.status).toBe('rejected');
      expect(broker.listPending()).toEqual([]);
    });

    it('answers zero on an empty queue without touching anything', async () => {
      expect(await broker.rejectAll()).toBe(0);
    });

    /** Already-settled rows must not be re-decided: their `decidedBy` is part of the audit. */
    it('leaves an already-decided approval alone', async () => {
      const a = await request();
      await broker.resolve(a.approval.id, 'approved', 'user');

      expect(await broker.rejectAll()).toBe(0);
      expect(broker.get(a.approval.id)?.status).not.toBe('rejected');
    });
  });
});

describe('ApprovalBroker: fingerprints, capacity and a narrower scope', () => {
  let broker: ApprovalBroker;
  let activity: FakeActivity;
  beforeEach(() => {
    activity = fakeActivity();
    broker = createApprovalBroker({ activity, broadcast: () => {}, track: () => {} });
  });
  afterEach(() => broker.clearForTests());

  const ask = (overrides: Partial<ApprovalRequestInput> = {}) =>
    broker.request({
      kind: 'tool',
      toolName: 'profile_delete',
      risk: 'destructive',
      sessionId: 's1',
      summary: 'An AI client wants to delete connection Staging.',
      argsPreview: { connectionId: 'conn-1' },
      rawArgs: { connectionId: 'conn-1' },
      connectionId: 'conn-1',
      ...overrides
    });

  it('never coalesces a client-named request into another operation by its fingerprint', async () => {
    const first = await ask({
      operationId: 'gen.op-a',
      clientOperationId: true,
      submittedDigest: 's'
    });
    const second = await ask({
      operationId: 'gen.op-b',
      clientOperationId: true,
      submittedDigest: 's'
    });
    expect(second.coalesced).toBe(false);
    expect(second.approval.id).not.toBe(first.approval.id);
    expect(broker.findByOperationId('gen.op-b')?.id).toBe(second.approval.id);
  });

  it('still coalesces a server-named retry by its fingerprint', async () => {
    const first = await ask({ operationId: 'gen~1' });
    const second = await ask({ operationId: 'gen~2' });
    expect(second.coalesced).toBe(true);
    expect(second.approval.id).toBe(first.approval.id);
  });

  it('keeps the operation on a refusal at capacity, on the row and the answer', async () => {
    for (let i = 0; i < 25; i += 1) await ask({ rawArgs: { n: i } });
    const refused = await ask({
      rawArgs: { n: 'over' },
      operationId: 'gen~cap',
      submittedDigest: 'd'
    });
    expect(refused.rejectedAtCapacity).toBe(true);
    expect(refused.approval.operationId).toBe('gen~cap');
    expect(activity.rows.at(-1)?.input).toMatchObject({
      outcome: 'error',
      operationId: 'gen~cap',
      submittedDigest: 'd'
    });
  });

  it('rejects the pending requests a narrower scope no longer allows, and only those', async () => {
    const out = await ask({ connectionId: 'conn-out', rawArgs: { n: 1 } });
    const db = await ask({ connectionId: 'conn-in', dbName: 'hr', rawArgs: { n: 2 } });
    const kept = await ask({ connectionId: 'conn-in', dbName: 'shop', rawArgs: { n: 3 } });
    const copy = await ask({
      connectionId: 'conn-in',
      dbName: 'shop',
      rawArgs: { n: 4, targetConnectionId: 'conn-out' }
    });
    const none = await ask({ connectionId: undefined, rawArgs: { n: 5 } });

    const count = await broker.rejectOutsideScope(
      (connectionId, dbName) =>
        connectionId === 'conn-in' && (dbName === undefined || dbName === 'shop')
    );

    expect(count).toBe(3);
    for (const id of [out.approval.id, db.approval.id, copy.approval.id]) {
      expect(broker.get(id)).toMatchObject({ status: 'rejected', decidedBy: 'system' });
    }
    expect(broker.get(kept.approval.id)?.status).toBe('pending');
    expect(broker.get(none.approval.id)?.status).toBe('pending');
  });
});
