import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test';
import { createApprovalBroker, firstToolText } from '@sidecar/mcp/approval/approvalBroker';
import type {
  ApprovalActivityRecorder,
  ApprovalBroker
} from '@sidecar/mcp/approval/approvalContract';
import { approvalHoldMs, DEFAULT_HOLD_MS } from '@sidecar/mcp/approval/approvalContract';
import { createApprovalGate } from '@sidecar/mcp/approval/approvalGate';

/**
 * The hold of a gated MCP call. The call holds up to 55 seconds, then answers that the review is
 * pending. The SDK client's default request timeout is 60 seconds, so a longer hold makes the
 * client time out before the gate answers.
 *
 * The cases use the real broker and the real gate. Fake timers move the clock, so a case does not
 * wait 55 real seconds.
 */

const HOLD_ENV = 'MONGHOUL_MCP_HOLD_MS';

const activity: ApprovalActivityRecorder = {
  record: async () => ({ id: 'activity-1' }),
  resolve: async () => undefined
};

/** Lets the gate's awaits run to the next timer. Fake timers do not move a microtask. */
async function settle(): Promise<void> {
  for (let i = 0; i < 50; i += 1) await Promise.resolve();
}

describe('the hold of a gated MCP call', () => {
  let saved: string | undefined;
  let broker: ApprovalBroker | undefined;

  beforeEach(() => {
    saved = process.env[HOLD_ENV];
    delete process.env[HOLD_ENV];
  });

  afterEach(() => {
    broker?.clearForTests();
    broker = undefined;
    jest.useRealTimers();
    if (saved === undefined) delete process.env[HOLD_ENV];
    else process.env[HOLD_ENV] = saved;
  });

  it('holds 55000 ms when MONGHOUL_MCP_HOLD_MS is not set', () => {
    expect(DEFAULT_HOLD_MS).toBe(55_000);
    expect(approvalHoldMs()).toBe(55_000);
    process.env[HOLD_ENV] = '1500';
    expect(approvalHoldMs()).toBe(1500);
  });

  it('gives a gated call no answer at 54.9 s and a pending answer at 55 s', async () => {
    jest.useFakeTimers();
    broker = createApprovalBroker({ activity, broadcast: () => {}, track: () => {} });
    let runs = 0;
    const gate = createApprovalGate({
      broker,
      scope: { rejectOutOfScope: async () => null, targetOf: async () => ({}) } as never,
      writeProtection: { check: async () => null },
      connectionService: { getById: async () => undefined } as never,
      subjects: { resolve: async () => undefined },
      activity: activity as never,
      notify: () => {},
      newOperationId: () => 'gen1.op-7'
    });

    let answer: string | undefined;
    const call = gate
      .gate({
        name: 'profile_delete',
        risk: 'destructive',
        toolArgs: { connectionId: 'c1' },
        extra: undefined,
        run: async () => {
          runs += 1;
          return { content: [{ type: 'text', text: 'deleted' }] };
        }
      })
      .then((result) => {
        answer = firstToolText(result);
      });

    await settle();
    const [pending] = broker.listPending();
    expect(pending?.holdUntil).toBe((pending?.requestedAt ?? 0) + 55_000);

    jest.advanceTimersByTime(54_900);
    await settle();
    expect(answer).toBeUndefined();

    jest.advanceTimersByTime(100);
    await settle();
    expect(answer).toBeDefined();
    await call;
    const body = JSON.parse(answer ?? '{}') as {
      status?: string;
      operationId?: string;
      approvalId?: string;
    };
    expect(body.status).toBe('pending_approval');
    expect(body.operationId).toBe('gen1.op-7');
    expect(body.approvalId).toBe(pending?.id);
    expect(runs).toBe(0);
    expect(broker.listPending().map((entry) => entry.id)).toEqual([pending?.id ?? '']);
  });
});
