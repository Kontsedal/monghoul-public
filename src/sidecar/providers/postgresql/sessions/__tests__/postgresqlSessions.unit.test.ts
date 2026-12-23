import { describe, expect, it } from 'bun:test';
import { EventEmitter } from 'node:events';
import type { PostgresqlTarget } from '@sidecar/providers/postgresql/client/postgresqlContexts';
import type { PostgresqlLease } from '@sidecar/providers/postgresql/client/postgresqlLeases';
import {
  PG_SESSIONS_PER_PROFILE,
  type PostgresqlSessionSnapshot,
  PostgresqlSessions
} from '@sidecar/providers/postgresql/sessions/postgresqlSessions';

/**
 * The session core: a tab's open transaction on one pinned lease, its statements one at a time, and
 * every end other than a COMMIT a rollback.
 */

const target = (connectionId: string) =>
  ({ connectionId, revision: 1, config: {} }) as unknown as PostgresqlTarget;

function fakeLease(options: { failBegin?: boolean } = {}) {
  const sent: string[] = [];
  const released: boolean[] = [];
  const client = Object.assign(new EventEmitter(), {
    query: (text: string) => {
      sent.push(text);
      if (options.failBegin && text.startsWith('BEGIN')) return Promise.reject(new Error('no'));
      return Promise.resolve({ rows: [] });
    }
  });
  const lease = {
    client,
    connectionId: 'p',
    database: 'shop',
    control: async () => undefined,
    release: (reuse: boolean) => released.push(reuse)
  } as unknown as PostgresqlLease;
  return { lease, client, sent, released };
}

function setup(options: { idleMs?: number; failBegin?: boolean } = {}) {
  const leases: ReturnType<typeof fakeLease>[] = [];
  const events: [string, PostgresqlSessionSnapshot][] = [];
  const sessions = new PostgresqlSessions({
    acquire: async () => {
      const fake = fakeLease(options.failBegin ? { failBegin: true } : {});
      leases.push(fake);
      return fake.lease;
    },
    onChanged: (tabId, snapshot) => events.push([tabId, snapshot]),
    now: () => 1000,
    ...(options.idleMs === undefined ? {} : { idleMs: options.idleMs })
  });
  return { sessions, leases, events };
}

const codeOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return 'none';
};

describe('PostgresqlSessions', () => {
  it('BEGIN opens the transaction on a pinned lease, with the idle backstop', async () => {
    const { sessions, leases, events } = setup();
    await sessions.begin('t1', target('p'), 'shop', { readOnly: false });
    expect(leases[0]?.sent).toEqual([
      'BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE',
      "SELECT pg_catalog.set_config('idle_in_transaction_session_timeout', $1, true)"
    ]);
    expect(sessions.snapshot('t1')).toEqual({
      state: 'open',
      openedAt: 1000,
      busy: false,
      connectionId: 'p',
      database: 'shop',
      wrote: false,
      affectedRows: '0'
    });
    expect(events.at(-1)?.[1].state).toBe('open');
    await sessions.begin('t2', target('p'), 'shop', { readOnly: true });
    expect(leases[1]?.sent[0]).toBe('BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY');
    await sessions.closeAll();
  });

  it('refuses a second session of a tab and one past the profile limit', async () => {
    const { sessions } = setup();
    await sessions.begin('t1', target('p'), 'shop', { readOnly: false });
    expect(await codeOf(sessions.begin('t1', target('p'), 'shop', { readOnly: false }))).toBe(
      'SESSION_OPEN'
    );
    for (let i = 2; i <= PG_SESSIONS_PER_PROFILE; i++) {
      await sessions.begin(`t${i}`, target('p'), 'shop', { readOnly: false });
    }
    expect(await codeOf(sessions.begin('tx', target('p'), 'shop', { readOnly: false }))).toBe(
      'SESSION_LIMIT'
    );
    // Another profile has its own limit.
    await sessions.begin('other', target('q'), 'shop', { readOnly: false });
    await sessions.closeAll();
  });

  it('a failed BEGIN ends its client and opens nothing', async () => {
    const { sessions, leases } = setup({ failBegin: true });
    expect(await codeOf(sessions.begin('t1', target('p'), 'shop', { readOnly: false }))).toBe(
      undefined
    );
    expect(leases[0]?.released).toEqual([false]);
    expect(sessions.snapshot('t1')).toEqual({ state: 'none' });
  });

  it('runs one statement at a time: a take waits until the run before it is done', async () => {
    const { sessions } = setup();
    await sessions.begin('t1', target('p'), 'shop', { readOnly: false });
    const first = await sessions.take('t1');
    expect(sessions.snapshot('t1')).toMatchObject({ busy: true });
    let second = false;
    const next = sessions.take('t1').then((held) => {
      second = true;
      return held;
    });
    await Bun.sleep(5);
    expect(second).toBe(false);
    first.done(true);
    const held = await next;
    expect(second).toBe(true);
    held.done(true);
    expect(sessions.snapshot('t1')).toMatchObject({ busy: false });
    await sessions.closeAll();
  });

  it('a run that hands the lease back unclean ends the session as lost, and the client', async () => {
    const { sessions, leases } = setup();
    await sessions.begin('t1', target('p'), 'shop', { readOnly: false });
    (await sessions.take('t1')).done(false);
    await Bun.sleep(1);
    expect(sessions.snapshot('t1')).toEqual({ state: 'none', ended: 'lost' });
    expect(leases[0]?.released).toEqual([false]);
    expect(leases[0]?.sent).not.toContain('ROLLBACK');
  });

  it('rolls back after the idle time with no statement, and gives the client back clean', async () => {
    const { sessions, leases } = setup({ idleMs: 20 });
    await sessions.begin('t1', target('p'), 'shop', { readOnly: false });
    await Bun.sleep(60);
    expect(sessions.snapshot('t1')).toEqual({ state: 'none', ended: 'idle' });
    expect(leases[0]?.sent.slice(-2)).toEqual(['ROLLBACK', 'DISCARD ALL']);
    expect(leases[0]?.released).toEqual([true]);
  });

  it('no idle end while a statement runs', async () => {
    const { sessions } = setup({ idleMs: 20 });
    await sessions.begin('t1', target('p'), 'shop', { readOnly: false });
    const held = await sessions.take('t1');
    await Bun.sleep(60);
    expect(sessions.snapshot('t1').state).toBe('open');
    held.done(true);
    await sessions.closeAll();
  });

  it('a rollback while a statement runs is refused; a forced end ends the client', async () => {
    const { sessions, leases } = setup();
    await sessions.begin('t1', target('p'), 'shop', { readOnly: false });
    await sessions.take('t1');
    expect(await codeOf(sessions.end('t1', 'rolled-back'))).toBe('SESSION_BUSY');
    expect(await sessions.end('t1', 'tab-closed', { force: true })).toBe(true);
    expect(leases[0]?.released).toEqual([false]);
    expect(leases[0]?.sent).not.toContain('ROLLBACK');
  });

  it('a lost connection ends the session at once', async () => {
    const { sessions, leases } = setup();
    await sessions.begin('t1', target('p'), 'shop', { readOnly: false });
    leases[0]?.client.emit('error', new Error('reset'));
    await Bun.sleep(1);
    expect(sessions.snapshot('t1')).toEqual({ state: 'none', ended: 'lost' });
    expect(leases[0]?.released).toEqual([false]);
  });

  it("a generation close rolls back that profile's sessions only; the shutdown every one", async () => {
    const { sessions, leases } = setup();
    await sessions.begin('a', target('p'), 'shop', { readOnly: false });
    await sessions.begin('b', target('q'), 'shop', { readOnly: false });
    await sessions.closeConnection('p');
    expect(sessions.snapshot('a')).toEqual({ state: 'none', ended: 'closed' });
    expect(sessions.snapshot('b').state).toBe('open');
    expect(leases[0]?.sent).toContain('ROLLBACK');
    await sessions.closeAll();
    expect(sessions.snapshot('b')).toEqual({ state: 'none', ended: 'shutdown' });
    expect(leases[1]?.sent).not.toContain('COMMIT');
  });

  it('a closed tab rolls back and keeps no end; detach hands the lease over for a COMMIT', async () => {
    const { sessions, leases } = setup();
    await sessions.begin('t1', target('p'), 'shop', { readOnly: false });
    await sessions.forgetTab('t1');
    expect(sessions.snapshot('t1')).toEqual({ state: 'none' });
    expect(leases[0]?.sent).toContain('ROLLBACK');
    await sessions.begin('t2', target('p'), 'shop', { readOnly: false });
    const { lease } = sessions.detach('t2');
    sessions.noteEnd('t2', 'committed');
    expect(lease).toBe(leases[1]?.lease as PostgresqlLease);
    expect(sessions.snapshot('t2')).toEqual({ state: 'none', ended: 'committed' });
    expect(leases[1]?.released).toEqual([]);
    expect(await codeOf(sessions.take('t2'))).toBe('SESSION_NONE');
  });

  it('BEGINs at once keep the profile limit', async () => {
    const { sessions } = setup();
    const codes = await Promise.all(
      ['a', 'b', 'c', 'd'].map((tab) =>
        sessions.begin(tab, target('p'), 'shop', { readOnly: false }).then(
          () => 'open',
          (error) => (error as { code?: string }).code
        )
      )
    );
    expect(codes.filter((code) => code === 'open')).toHaveLength(PG_SESSIONS_PER_PROFILE);
    expect(codes.filter((code) => code === 'SESSION_LIMIT')).toHaveLength(
      4 - PG_SESSIONS_PER_PROFILE
    );
    await sessions.closeAll();
  });

  it('a close while BEGIN is on the wire leaves nothing open', async () => {
    const { sessions, leases } = setup();
    const opening = sessions.begin('t1', target('p'), 'shop', { readOnly: false });
    await sessions.forgetTab('t1');
    expect(await codeOf(opening)).toBe('SESSION_NONE');
    expect(sessions.snapshot('t1').state).toBe('none');
    expect(leases[0]?.released).toEqual([false]);
  });

  it('while its COMMIT is out the session stays: no run, rollback or end takes it', async () => {
    const { sessions, leases } = setup();
    await sessions.begin('t1', target('p'), 'shop', { readOnly: false });
    sessions.detach('t1');
    expect(sessions.snapshot('t1')).toMatchObject({ state: 'open', busy: true });
    expect(await codeOf(sessions.take('t1'))).toBe('SESSION_BUSY');
    expect(await codeOf(sessions.end('t1', 'rolled-back'))).toBe('SESSION_BUSY');
    expect(await sessions.end('t1', 'tab-closed', { force: true })).toBe(false);
    expect(leases[0]?.released).toEqual([]);
    sessions.noteEnd('t1', 'committed');
    expect(sessions.snapshot('t1')).toEqual({ state: 'none', ended: 'committed' });
  });

  it("a late unclean end of an old run does not end the tab's next transaction", async () => {
    const { sessions } = setup();
    await sessions.begin('t1', target('p'), 'shop', { readOnly: false });
    const old = await sessions.take('t1');
    await sessions.end('t1', 'lost', { force: true });
    await sessions.begin('t1', target('p'), 'shop', { readOnly: false });
    old.done(false);
    await Bun.sleep(1);
    expect(sessions.snapshot('t1').state).toBe('open');
    await sessions.closeAll();
  });
});
