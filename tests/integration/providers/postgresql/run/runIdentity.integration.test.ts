import { afterAll, describe, expect, it } from 'bun:test';
import {
  beginRunSession,
  cancelRun,
  RUN_LABEL_PREFIX,
  runLabelOf
} from '@sidecar/providers/postgresql/run/postgresqlRunIdentity';
import {
  type FixtureRole,
  type FixtureServer,
  fixtureConfig,
  postgresFixtureUp,
  waitUntilActive
} from '@tests/helpers/servers/postgresFixture';
import pg from 'pg';

/**
 * A run's session and its cancellation identity. The cases run directly on PostgreSQL 15 and 18,
 * and through PgBouncer in transaction mode in front of 18. Through the pooler they log in as
 * `monghoul_pool`, whose pool no other case uses.
 */

const up = await postgresFixtureUp();
const clients: pg.Client[] = [];

/** The role a case uses: its own pool through the pooler, the admin role directly. */
const roleOn = (server: FixtureServer): FixtureRole => (server === 'pgbouncer' ? 'pool' : 'admin');

async function connect(server: FixtureServer, role: FixtureRole = roleOn(server)) {
  const client = new pg.Client(fixtureConfig(server, role));
  clients.push(client);
  await client.connect();
  return client;
}

afterAll(async () => {
  await Promise.all(clients.map((client) => client.end().catch(() => {})));
});

let runs = 0;
const nextLabel = (server: string) => runLabelOf(`${server}-${process.pid}-${++runs}`);

/**
 * Starts a run that sleeps on `client`; answers its identity and the settled query. With `control`,
 * it waits until the backend runs the sleep: a cancel that arrives while the backend is idle in the
 * transaction is dropped by the server.
 */
async function sleepingRun(client: pg.Client, label: string, seconds = 30, control?: pg.Client) {
  await client.query('BEGIN');
  const identity = await beginRunSession(client, label);
  const settled = client.query(`SELECT pg_sleep(${seconds})`).then(
    () => ({ ok: true as const }),
    (error: pg.DatabaseError) => ({ ok: false as const, code: error.code })
  );
  if (control) await waitUntilActive(control, identity.pid);
  return { identity, settled };
}

describe('the run label', () => {
  it('is the prefix and 22 characters of the operation ID digest, for any ID', () => {
    const label = runLabelOf('op_1');
    expect(label).toMatch(new RegExp(`^${RUN_LABEL_PREFIX}[A-Za-z0-9_-]{22}$`));
    expect(label).toHaveLength(35);
    expect(runLabelOf('op_1')).toBe(label);
    expect(runLabelOf('op_2')).not.toBe(label);
    // An MCP client's ID: a 10-character generation, a dot and 64 characters.
    expect(runLabelOf(`${'g'.repeat(10)}.${'c'.repeat(64)}`)).toHaveLength(35);
    expect(runLabelOf('é ü')).toHaveLength(35);
    expect(() => runLabelOf('')).toThrow('A run label needs an operation ID.');
  });
});

for (const server of ['pg15', 'pg18', 'pgbouncer'] as const) {
  describe.skipIf(!up)(`a run's session on ${server}`, () => {
    it('sets the formats and the label for its transaction only', async () => {
      const client = await connect(server);
      const settings = () =>
        client.query(
          `SELECT current_setting('application_name') AS app, current_setting('TimeZone') AS tz,
                  current_setting('DateStyle') AS ds, current_setting('IntervalStyle') AS ivs,
                  current_setting('bytea_output') AS bo,
                  current_setting('standard_conforming_strings') AS scs`
        );
      const before = (await settings()).rows[0];
      await client.query('BEGIN');
      const label = nextLabel(server);
      const identity = await beginRunSession(client, label);
      expect((await settings()).rows[0]).toEqual({
        app: label,
        tz: 'UTC',
        ds: 'ISO, YMD',
        ivs: 'iso_8601',
        bo: 'hex',
        scs: 'on'
      });
      expect(identity.applicationName).toBe(label);
      expect(identity.backendStartMicros).toMatch(/^\d{16}$/);
      expect(identity.transactionStartMicros).toMatch(/^\d{16}$/);
      // The identity names the backend and the transaction that runs the run.
      const row = await client.query(
        `SELECT pid, application_name AS app,
                (extract(epoch FROM xact_start) * 1000000)::bigint::text AS xact
           FROM pg_stat_activity WHERE pid = pg_backend_pid()`
      );
      expect(row.rows[0]).toEqual({
        pid: identity.pid,
        app: label,
        xact: identity.transactionStartMicros
      });
      await client.query('ROLLBACK');
      expect((await settings()).rows[0]).toEqual(before);
    });

    it('leaves no stale activity snapshot in the run', async () => {
      const client = await connect(server);
      await client.query('BEGIN');
      await beginRunSession(client, nextLabel(server));
      const { rows } = await client.query(
        'SELECT state, query FROM pg_stat_activity WHERE pid = pg_backend_pid()'
      );
      await client.query('ROLLBACK');
      // The row shows this statement, not the identity read of beginRunSession.
      expect(rows[0].state).toBe('active');
      expect(rows[0].query).toContain('SELECT state, query FROM pg_stat_activity');
    });

    it('cancels its own run while a run on another lease goes on', async () => {
      const victim = await connect(server);
      const neighbour = await connect(server);
      const control = await connect(server);
      const run = await sleepingRun(victim, nextLabel(server), 30, control);
      const neighbourRun = neighbour.query('SELECT pg_sleep(0.3), 7 AS n');
      const started = performance.now();
      expect(await cancelRun(control, run.identity)).toBe('signal-sent');
      expect(await run.settled).toEqual({ ok: false, code: '57014' });
      expect(performance.now() - started).toBeLessThan(5000);
      expect((await neighbourRun).rows[0]).toMatchObject({ n: 7 });
      await victim.query('ROLLBACK');
      expect((await victim.query('SELECT 1 AS n')).rows[0]).toEqual({ n: 1 });
    });

    it('a cancel for an earlier run misses the later run on the same client', async () => {
      const client = await connect(server);
      const control = await connect(server);
      await client.query('BEGIN');
      const earlier = await beginRunSession(client, nextLabel(server));
      await client.query('ROLLBACK');
      const later = await sleepingRun(client, nextLabel(server), 1, control);
      expect(await cancelRun(control, earlier)).toBe('no-match');
      expect(await later.settled).toEqual({ ok: true });
      await client.query('ROLLBACK');
      // A finished run has nothing to cancel.
      expect(await cancelRun(control, later.identity)).toBe('no-match');
    });

    it('user SQL that changes the label cannot stop the cancel', async () => {
      const client = await connect(server);
      const control = await connect(server);
      await client.query('BEGIN');
      const identity = await beginRunSession(client, nextLabel(server));
      await client.query(`SET application_name = 'mine'`);
      const settled = client.query('SELECT pg_sleep(30)').then(
        () => 'finished',
        (error: pg.DatabaseError) => error.code
      );
      await waitUntilActive(control, identity.pid);
      expect(await cancelRun(control, identity)).toBe('signal-sent');
      expect(await settled).toBe('57014');
      await client.query('ROLLBACK');
    });
  });
}

describe.skipIf(!up)('the identity directly on 15 and 18', () => {
  for (const server of ['pg15', 'pg18'] as const) {
    it(`${server}: the run's formats win over the session's own`, async () => {
      const client = await connect(server);
      await client.query('SET bytea_output = escape');
      await client.query('SET standard_conforming_strings = off');
      try {
        await client.query('BEGIN');
        await beginRunSession(client, nextLabel(server));
        const { rows } = await client.query(
          `SELECT current_setting('bytea_output') AS bo,
                  current_setting('standard_conforming_strings') AS scs, 'a'::bytea AS b`
        );
        await client.query('ROLLBACK');
        expect(rows[0]).toEqual({ bo: 'hex', scs: 'on', b: Buffer.from('a') });
      } finally {
        await client.query('RESET bytea_output');
        await client.query('RESET standard_conforming_strings');
      }
    });

    it(`${server}: a cancel with another backend's PID or a wrong start sends nothing`, async () => {
      const victim = await connect(server);
      const other = await connect(server);
      const control = await connect(server);
      const otherPid = (await other.query('SELECT pg_backend_pid() AS pid')).rows[0].pid as number;
      const run = await sleepingRun(victim, nextLabel('wrong'), 1, control);
      expect(await cancelRun(control, { ...run.identity, pid: otherPid })).toBe('no-match');
      expect(await cancelRun(control, { ...run.identity, backendStartMicros: '1' })).toBe(
        'no-match'
      );
      expect(await cancelRun(control, { ...run.identity, transactionStartMicros: '1' })).toBe(
        'no-match'
      );
      expect(await run.settled).toEqual({ ok: true });
      await victim.query('ROLLBACK');
    });

    it(`${server}: the search path is the run's when given`, async () => {
      const client = await connect(server);
      await client.query('BEGIN');
      await beginRunSession(client, nextLabel(server), { searchPath: '"MiXeD", public' });
      const inside = (await client.query(`SELECT current_setting('search_path') AS sp`)).rows[0];
      await client.query('ROLLBACK');
      expect(inside).toEqual({ sp: '"MiXeD", public' });
    });
  }

  it('outside a transaction the settings last one statement, so a run must begin one first', async () => {
    const client = await connect('pg18');
    const label = nextLabel('outside');
    await beginRunSession(client, label);
    const after = await client.query(
      `SELECT current_setting('TimeZone') AS tz, current_setting('application_name') AS app`
    );
    expect(after.rows[0].tz).not.toBe('UTC');
    expect(after.rows[0].app).not.toBe(label);
  });
});

describe.skipIf(!up)('through the transaction-mode pooler', () => {
  it('a session-level SET reaches the next client on the same backend', async () => {
    // The reason a run never issues a session-level SET.
    const x = await connect('pgbouncer');
    const y = await connect('pgbouncer');
    await x.query('SET bytea_output = escape');
    await y.query('BEGIN');
    try {
      const seen = await y.query(`SELECT current_setting('bytea_output') AS bo`);
      expect(seen.rows[0]).toEqual({ bo: 'escape' });
    } finally {
      // Y holds the backend that took X's SET: reset it there, for the session.
      await y.query('SET bytea_output = DEFAULT');
      await y.query('COMMIT');
    }
  });

  it('Stop waits for a free server when every server of the pool is busy', async () => {
    // The pool has two servers: the victim holds one, and a short query holds the other. The
    // control query then waits in the pooler until the short query ends.
    const victim = await connect('pgbouncer');
    const busy = await connect('pgbouncer');
    const control = await connect('pgbouncer');
    const observer = await connect('pg18');
    const run = await sleepingRun(victim, nextLabel('pool'), 30, observer);
    const busyRun = busy.query('SELECT pg_sleep(0.8), 1 AS n');
    await Bun.sleep(100);
    const started = performance.now();
    expect(await cancelRun(control, run.identity)).toBe('signal-sent');
    const waited = performance.now() - started;
    expect(await run.settled).toEqual({ ok: false, code: '57014' });
    expect((await busyRun).rows[0]).toMatchObject({ n: 1 });
    expect(waited).toBeGreaterThan(400);
    await victim.query('ROLLBACK');
  });
});
