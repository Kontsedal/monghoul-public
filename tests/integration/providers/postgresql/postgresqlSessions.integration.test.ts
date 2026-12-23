import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { SSHTunnelService } from '@sidecar/platform/sshTunnelService';
import {
  PostgresqlContexts,
  type PostgresqlTarget
} from '@sidecar/providers/postgresql/client/postgresqlContexts';
import { PostgresqlLeases } from '@sidecar/providers/postgresql/client/postgresqlLeases';
import { PostgresqlSessions } from '@sidecar/providers/postgresql/sessions/postgresqlSessions';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  fixtureConfig,
  fixtureHost,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import pg from 'pg';

/**
 * The session core on PostgreSQL 18: a tab's open transaction on one pinned lease. Another session
 * sees nothing of it until COMMIT; a rollback, an idle end, a terminated backend and a generation
 * close each end it, and the server keeps nothing. The admin role makes the schema
 * `ud124_sessions`; the writer role runs every case.
 */

const up = await postgresFixtureUp();
const WRITER = FIXTURE_ROLES.writer;
const SCHEMA = 'ud124_sessions';
const tunnels = new SSHTunnelService();
const made: PostgresqlContexts[] = [];

async function observe(sql: string): Promise<Record<string, unknown>[]> {
  const client = new pg.Client(fixtureConfig('pg18', 'admin'));
  await client.connect();
  try {
    return (await client.query(sql)).rows;
  } finally {
    await client.end();
  }
}

beforeAll(async () => {
  if (!up) return;
  await observe(`
DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE;
CREATE SCHEMA ${SCHEMA};
CREATE TABLE ${SCHEMA}.items (id integer PRIMARY KEY);
GRANT USAGE ON SCHEMA ${SCHEMA} TO ${WRITER.user};
GRANT SELECT, INSERT, DELETE ON ALL TABLES IN SCHEMA ${SCHEMA} TO ${WRITER.user};
`);
});

afterAll(async () => {
  if (!up) return;
  await observe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
});

afterEach(async () => {
  for (const contexts of made.splice(0)) await contexts.closeAll();
  await Bun.sleep(50);
  await tunnels.closeAllTunnels();
  if (up) await observe(`DELETE FROM ${SCHEMA}.items`);
});

const target: PostgresqlTarget = {
  connectionId: 'pg-sessions',
  revision: 1,
  config: {
    version: 1,
    host: fixtureHost(),
    port: FIXTURE_SERVERS.pg18.port,
    database: FIXTURE_DATABASE,
    username: WRITER.user,
    tls: { mode: 'disable' },
    connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
    queryTimeoutMs: 60_000,
    resultCap: 1000,
    accessMode: 'read-write'
  },
  password: WRITER.password,
  sshPassword: undefined
};

function setup(idleMs?: number) {
  const contexts = new PostgresqlContexts(tunnels);
  made.push(contexts);
  const leases = new PostgresqlLeases(contexts);
  const sessions = new PostgresqlSessions({
    acquire: (t, database, signal) => leases.acquire(t, database, signal),
    ...(idleMs === undefined ? {} : { idleMs })
  });
  contexts.onGenerationClose((connectionId) => {
    void sessions.closeConnection(connectionId);
  });
  return { contexts, sessions };
}

const ids = async () =>
  (await observe(`SELECT id FROM ${SCHEMA}.items ORDER BY id`)).map((row) => row['id']);

/** Runs `sql` on the tab's pinned lease, as one statement of the session. */
async function inSession(sessions: PostgresqlSessions, tabId: string, sql: string) {
  const held = await sessions.take(tabId);
  try {
    return await held.lease.client.query(sql);
  } finally {
    held.done(true);
  }
}

describe.skipIf(!up)('a tab session', () => {
  it('runs statements in one open transaction that another session cannot see; ROLLBACK keeps nothing', async () => {
    const { sessions } = setup();
    await sessions.begin('t1', target, FIXTURE_DATABASE, { readOnly: false });
    await inSession(sessions, 't1', `INSERT INTO ${SCHEMA}.items VALUES (1)`);
    const pid = (await inSession(sessions, 't1', 'SELECT pg_backend_pid() AS pid')).rows[0].pid;
    await inSession(sessions, 't1', `INSERT INTO ${SCHEMA}.items VALUES (2)`);
    // One backend runs every statement, and another session sees nothing yet.
    expect((await inSession(sessions, 't1', 'SELECT pg_backend_pid() AS pid')).rows[0].pid).toBe(
      pid
    );
    expect(await ids()).toEqual([]);
    expect(await sessions.end('t1', 'rolled-back')).toBe(true);
    expect(await ids()).toEqual([]);
    expect(sessions.snapshot('t1')).toEqual({ state: 'none', ended: 'rolled-back' });
  });

  it('a COMMIT on the detached lease makes the rows visible', async () => {
    const { sessions } = setup();
    await sessions.begin('t1', target, FIXTURE_DATABASE, { readOnly: false });
    await inSession(sessions, 't1', `INSERT INTO ${SCHEMA}.items VALUES (3)`);
    const { lease } = sessions.detach('t1');
    sessions.noteEnd('t1', 'committed');
    await lease.client.query('COMMIT');
    await lease.client.query('DISCARD ALL');
    lease.release(true);
    expect(await ids()).toEqual([3]);
  });

  it('a read-only profile opens a READ ONLY transaction', async () => {
    const { sessions } = setup();
    await sessions.begin('t1', target, FIXTURE_DATABASE, { readOnly: true });
    const held = await sessions.take('t1');
    const error = await held.lease.client.query(`INSERT INTO ${SCHEMA}.items VALUES (4)`).then(
      () => null,
      (e: unknown) => e as { code?: string }
    );
    held.done(true);
    expect(error?.code).toBe('25006');
    await sessions.end('t1', 'rolled-back');
    expect(await ids()).toEqual([]);
  });

  it('rolls back after the idle time', async () => {
    const { sessions } = setup(300);
    await sessions.begin('t1', target, FIXTURE_DATABASE, { readOnly: false });
    await inSession(sessions, 't1', `INSERT INTO ${SCHEMA}.items VALUES (5)`);
    await Bun.sleep(800);
    expect(sessions.snapshot('t1')).toEqual({ state: 'none', ended: 'idle' });
    expect(await ids()).toEqual([]);
  });

  it('a terminated backend ends the session as lost, and the server kept nothing', async () => {
    const { sessions } = setup();
    await sessions.begin('t1', target, FIXTURE_DATABASE, { readOnly: false });
    await inSession(sessions, 't1', `INSERT INTO ${SCHEMA}.items VALUES (6)`);
    const pid = (await inSession(sessions, 't1', 'SELECT pg_backend_pid() AS pid')).rows[0].pid;
    await observe(`SELECT pg_terminate_backend(${Number(pid)})`);
    for (let i = 0; i < 100 && sessions.snapshot('t1').state === 'open'; i++) await Bun.sleep(20);
    expect(sessions.snapshot('t1')).toEqual({ state: 'none', ended: 'lost' });
    expect(await ids()).toEqual([]);
  });

  it('a generation close rolls back the profile session', async () => {
    const { contexts, sessions } = setup();
    await sessions.begin('t1', target, FIXTURE_DATABASE, { readOnly: false });
    await inSession(sessions, 't1', `INSERT INTO ${SCHEMA}.items VALUES (7)`);
    await contexts.close(target.connectionId);
    for (let i = 0; i < 100 && sessions.snapshot('t1').state === 'open'; i++) await Bun.sleep(20);
    expect(sessions.snapshot('t1').state).toBe('none');
    expect(await ids()).toEqual([]);
  });
});
