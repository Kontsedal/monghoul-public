import { describe, expect, it } from 'bun:test';
import type { PostgresqlLease } from '@sidecar/providers/postgresql/client/postgresqlLeases';
import { commitSession } from '@sidecar/providers/postgresql/sessions/postgresqlSessionCommit';

/**
 * The COMMIT of a tab's open transaction over a fake client: the receipt's phases, and each end the
 * reply decides, as one write's commit boundary has them.
 */

type Reply = 'COMMIT' | 'ROLLBACK' | 'refused' | 'lost' | 'never';

function setup(
  reply: Reply,
  options: {
    receipt?: string | null;
    pending?: boolean;
    recorded?: boolean;
    /** The cleanup statements that never answer. */
    stall?: string[];
  } = {}
) {
  const sent: string[] = [];
  const released: boolean[] = [];
  const phases: string[] = [];
  const ended: string[] = [];
  const lease = {
    client: {
      query: (text: string) => {
        sent.push(text);
        if (options.stall?.includes(text)) return new Promise(() => {});
        if (text !== 'COMMIT') return Promise.resolve({ rows: [] });
        if (reply === 'never') return new Promise(() => {});
        if (reply === 'refused') {
          return Promise.reject(
            Object.assign(new Error('violates foreign key constraint'), {
              severity: 'ERROR',
              code: '23503'
            })
          );
        }
        if (reply === 'lost') return Promise.reject(new Error('Connection terminated'));
        return Promise.resolve({ command: reply, rows: [] });
      }
    },
    release: (reuse: boolean) => released.push(reuse)
  } as unknown as PostgresqlLease;
  const receiptId = options.receipt === undefined ? 'txn-1' : options.receipt;
  const deps = {
    sessions: {
      detach: () => ({ lease, receiptId, affected: 3n }),
      noteEnd: (_tab: string, reason: string) => ended.push(reason)
    },
    writeReceipts: {
      markCommitPending: () => {
        phases.push('commit-pending');
        return options.pending !== false;
      },
      settle: (_id: string, outcome: string, facts?: unknown) => {
        phases.push(facts ? `${outcome} ${JSON.stringify(facts)}` : outcome);
        return options.recorded !== false;
      }
    }
  };
  return { deps, sent, released, phases, ended };
}

describe('commitSession', () => {
  it('a COMMIT tag is committed: the receipt with its count, then DISCARD ALL', async () => {
    const { deps, sent, released, phases, ended } = setup('COMMIT');
    let committing = 0;
    const answer = await commitSession(deps, 't1', { onCommitSent: () => committing++ });
    expect(answer).toEqual({ outcome: 'committed', affectedRows: '3', wrote: true });
    expect(sent).toEqual(['COMMIT', 'DISCARD ALL']);
    expect(phases).toEqual([
      'commit-pending',
      'committed {"command":"TRANSACTION","affectedRows":"3"}'
    ]);
    expect(released).toEqual([true]);
    expect(ended).toEqual(['committed']);
    expect(committing).toBe(1);
  });

  it('an error reply, such as a deferred constraint, is rolled back', async () => {
    const { deps, phases, ended, released } = setup('refused');
    const answer = await commitSession(deps, 't1');
    expect(answer.outcome).toBe('rolled-back');
    expect(answer.error?.message).toMatch(/foreign key/);
    expect(phases).toEqual(['commit-pending', 'rolled-back']);
    expect(ended).toEqual(['rolled-back']);
    expect(released).toEqual([true]);
  });

  it('the ROLLBACK tag of a failed transaction is rolled back', async () => {
    const { deps, ended } = setup('ROLLBACK');
    expect((await commitSession(deps, 't1')).outcome).toBe('rolled-back');
    expect(ended).toEqual(['rolled-back']);
  });

  it('a lost link or no reply is unknown, and the client ends', async () => {
    for (const reply of ['lost', 'never'] as const) {
      const { deps, phases, released, ended } = setup(reply);
      const answer = await commitSession(deps, 't1', { waitMs: 0 });
      expect(answer).toMatchObject({
        outcome: 'unknown',
        error: { code: 'WRITE_OUTCOME_UNKNOWN' }
      });
      expect(phases).toEqual(['commit-pending', 'unknown']);
      expect(released).toEqual([false]);
      expect(ended).toEqual(['unknown']);
    }
  });

  it('a recheck that refuses, or a receipt that cannot say commit-pending, rolls back with no COMMIT', async () => {
    const refused = setup('COMMIT');
    const answer = await commitSession(refused.deps, 't1', {
      beforeCommit: () => 'The profile changed.'
    });
    expect(answer).toMatchObject({
      outcome: 'rolled-back',
      error: { message: 'The profile changed.' }
    });
    expect(refused.sent).toEqual(['ROLLBACK', 'DISCARD ALL']);
    const unrecorded = setup('COMMIT', { pending: false });
    expect((await commitSession(unrecorded.deps, 't1')).error?.code).toBe('WRITE_NOT_RECORDED');
    expect(unrecorded.sent).not.toContain('COMMIT');
  });

  it('a transaction with no write commits with no receipt', async () => {
    const { deps, phases } = setup('COMMIT', { receipt: null });
    expect(await commitSession(deps, 't1')).toMatchObject({ outcome: 'committed', wrote: false });
    expect(phases).toEqual([]);
  });

  it('a committed outcome that could not be recorded says so', async () => {
    const { deps } = setup('COMMIT', { recorded: false });
    const answer = await commitSession(deps, 't1');
    expect(answer.outcome).toBe('committed');
    expect(answer.notice).toMatch(/could not record/);
  });

  it('a stalled cleanup ends the client on every branch and keeps the known outcome', async () => {
    const committed = setup('COMMIT', { stall: ['DISCARD ALL'] });
    expect(await commitSession(committed.deps, 't1')).toMatchObject({ outcome: 'committed' });
    expect(committed.released).toEqual([false]);
    expect(committed.ended).toEqual(['committed']);

    const refused = setup('COMMIT', { stall: ['ROLLBACK'] });
    const answer = await commitSession(refused.deps, 't1', { beforeCommit: () => 'No.' });
    expect(answer.outcome).toBe('rolled-back');
    expect(refused.released).toEqual([false]);
    expect(refused.sent).not.toContain('DISCARD ALL');

    const unrecorded = setup('COMMIT', { pending: false, stall: ['DISCARD ALL'] });
    expect((await commitSession(unrecorded.deps, 't1')).outcome).toBe('rolled-back');
    expect(unrecorded.released).toEqual([false]);

    const failed = setup('refused', { stall: ['DISCARD ALL'] });
    expect((await commitSession(failed.deps, 't1')).outcome).toBe('rolled-back');
    expect(failed.released).toEqual([false]);
  }, 30_000);
});
