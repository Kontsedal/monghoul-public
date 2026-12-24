import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type {
  PostgresqlOperations,
  PostgresqlSnapshot
} from '@shared/providers/monitor/monitorWire';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import { PostgresqlMonitor } from '@sidecar/providers/postgresql/monitor/postgresqlMonitor';
import {
  OTHER_SESSIONS_HINT,
  STATEMENTS_DENIED_HINT,
  STATEMENTS_PRELOAD_HINT,
  STATEMENTS_STEPS_HINT
} from '@sidecar/providers/postgresql/monitor/postgresqlMonitorRows';
import {
  DATABASE_SIZES_SQL,
  MONITOR_SESSION_LIMITS_SQL,
  MONITOR_STATEMENT_MARK,
  SECTION_ROLLBACK_SQL,
  SECTION_SAVEPOINT_SQL,
  STATEMENTS_PROBE_SQL,
  TABLES_SQL
} from '@sidecar/providers/postgresql/monitor/postgresqlMonitorSql';
import { rejection } from '@tests/helpers/rejection';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  fixtureConfig,
  postgresFixtureUp,
  waitUntilActive
} from '@tests/helpers/servers/postgresFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import pg from 'pg';

/**
 * The PostgreSQL Cluster Monitor on the fixture (4.5): PostgreSQL 15 and 18, a plain role and a
 * `pg_monitor` role, read-only and read-write profiles. The sample's keys, the rows a plain role
 * cannot read, a session that waits for a lock, the time limits, the picked database, the missing
 * pg_stat_statements, and that no statement writes. A disconnect closes the monitor's client.
 */

const up = await postgresFixtureUp();
const SERVERS = ['pg15', 'pg18'] as const;
type Server = (typeof SERVERS)[number];

/** A login role in `pg_monitor`, made for this file and dropped after it. */
const MONITOR_ROLE = { user: 'monghoul_mon03_monitor', password: 'monghoul-fixture-mon03' };

async function admin<T>(server: Server, run: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client(fixtureConfig(server, 'admin'));
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

beforeAll(async () => {
  if (!up) return;
  for (const server of SERVERS) {
    await admin(server, async (client) => {
      await client.query(`DROP SCHEMA IF EXISTS mon03_monitor CASCADE`);
      await client.query(`DROP ROLE IF EXISTS ${MONITOR_ROLE.user}`);
      await client.query(
        `CREATE ROLE ${MONITOR_ROLE.user} LOGIN PASSWORD '${MONITOR_ROLE.password}' IN ROLE pg_monitor`
      );
      await client.query(`CREATE SCHEMA mon03_monitor`);
      await client.query(`CREATE TABLE mon03_monitor.held (id integer)`);
      await client.query(`GRANT USAGE ON SCHEMA mon03_monitor TO ${MONITOR_ROLE.user}`);
      await client.query(`GRANT SELECT ON mon03_monitor.held TO ${MONITOR_ROLE.user}`);
    });
  }
});
afterAll(async () => {
  if (!up) return;
  for (const server of SERVERS) {
    await admin(server, async (client) => {
      await client.query(`DROP SCHEMA IF EXISTS mon03_monitor CASCADE`);
      // A case that timed out never reached its own DROP of this one.
      await client.query('DROP SCHEMA IF EXISTS mon03_pgss CASCADE');
      await client.query(`DROP ROLE IF EXISTS ${MONITOR_ROLE.user}`);
    });
  }
});

let app: TestApp;
/** `monitoring.snapshot` of a PostgreSQL profile: the PostgreSQL answer of the union. */
const pgSnapshot = async (input: Parameters<TestApp['caller']['monitoring']['snapshot']>[0]) =>
  (await app.caller.monitoring.snapshot(input)) as PostgresqlSnapshot;
/** `monitoring.operations` of a PostgreSQL profile: the PostgreSQL answer of the union. */
const pgOperations = async (input: Parameters<TestApp['caller']['monitoring']['operations']>[0]) =>
  (await app.caller.monitoring.operations(input)) as PostgresqlOperations;
beforeEach(async () => {
  app = await createTestApp(`pg-monitor-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

type Role = 'plain' | 'monitor';

async function profile(
  server: Server,
  role: Role,
  accessMode: PostgresqlConfig['accessMode']
): Promise<string> {
  const login =
    role === 'plain'
      ? { user: FIXTURE_ROLES.reader.user, password: FIXTURE_ROLES.reader.password }
      : MONITOR_ROLE;
  const config: PostgresqlConfig = {
    version: 1,
    host: '127.0.0.1',
    port: FIXTURE_SERVERS[server].port,
    database: FIXTURE_DATABASE,
    username: login.user,
    tls: { mode: 'disable' },
    connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode
  };
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `monitor-${server}-${role}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config,
      secrets: {
        password: { action: 'set', value: login.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

/** The Monghoul sessions of `user` on `server`. */
async function sessions(server: Server, user: string): Promise<number> {
  return admin(server, async (client) => {
    const { rows } = await client.query(
      "SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name = 'Monghoul' AND usename = $1",
      [user]
    );
    return rows[0].n as number;
  });
}

const SECTIONS = [
  'server',
  'settings',
  'connections',
  'locks',
  'database',
  'cache',
  'checkpoint',
  'wal',
  'replication'
] as const;

describe.skipIf(!up)('the PostgreSQL Cluster Monitor on the fixture', () => {
  for (const server of SERVERS) {
    const major = FIXTURE_SERVERS[server].major;

    it(`${server}: a plain read-only role samples every section and sees its own sessions only`, async () => {
      const connectionId = await profile(server, 'plain', 'read-only');
      const sample = await pgSnapshot({ connectionId });
      expect(sample.provider).toBe('postgresql');
      for (const section of SECTIONS)
        expect([section, sample[section] !== null]).toEqual([section, true]);
      expect(Math.floor((sample.server?.versionNum ?? 0) / 10_000)).toBe(major);
      expect(sample.server?.seesAllSessions).toBe(false);
      expect(sample.server?.inRecovery).toBe(false);
      expect(sample.connections?.hidden).toBeGreaterThan(0);
      expect(sample.unavailable).toEqual([
        { section: 'otherSessions', reason: 'privilege', hint: OTHER_SESSIONS_HINT }
      ]);
      expect(sample.checkpoint?.done === null).toBe(major < 18);
      expect(sample.checkpoint?.buffersBackend === null).toBe(major >= 17);
      expect(sample.wal?.writes === null).toBe(major >= 18);
      expect(sample.replication).toMatchObject({
        role: 'primary',
        senders: [],
        slots: [],
        // A primary has no replay backlog.
        replayBacklogBytes: null
      });
      // `reserved_connections` exists from 16 on.
      expect(sample.settings?.roleReservedConnections === null).toBe(major < 16);
      expect(sample.durationMs).toBeGreaterThanOrEqual(0);
      // The value, not `'tables' in`: the direct caller keeps a key set to `undefined`.
      expect((sample as { tables?: unknown }).tables).toBeUndefined();
    });

    it(`${server}: a pg_monitor role sees every session and a session that waits for a lock`, async () => {
      const connectionId = await profile(server, 'monitor', 'read-write');
      const holder = new pg.Client(fixtureConfig(server, 'admin'));
      const waiter = new pg.Client(fixtureConfig(server, 'admin'));
      await holder.connect();
      await waiter.connect();
      try {
        await holder.query('BEGIN');
        await holder.query('LOCK TABLE mon03_monitor.held IN ACCESS EXCLUSIVE MODE');
        const holderPid = Number(
          (await holder.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
        );
        const waiterPid = Number(
          (await waiter.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
        );
        const waiting = waiter.query('SELECT count(*) FROM mon03_monitor.held');
        await admin(server, (control) => waitUntilActive(control, waiterPid));
        await admin(server, async (control) => {
          const deadline = Date.now() + 5000;
          for (;;) {
            const { rows } = await control.query(
              'SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1',
              [waiterPid]
            );
            if (rows[0]?.wait_event_type === 'Lock' || Date.now() > deadline) return;
            await Bun.sleep(20);
          }
        });
        const sample = await pgSnapshot({ connectionId });
        expect(sample.server?.seesAllSessions).toBe(true);
        expect(sample.connections?.hidden).toBe(0);
        expect(sample.unavailable).toEqual([]);
        expect(sample.locks?.waiting).toBeGreaterThanOrEqual(1);
        const blocked = sample.locks?.blocked.find((session) => session.pid === waiterPid);
        expect(blocked?.blockedBy).toContain(holderPid);
        expect(sample.connections?.idleInTransaction).toBeGreaterThanOrEqual(1);
        expect(sample.connections?.longestIdleInTransactionSeconds).toBeGreaterThanOrEqual(0);
        await holder.query('ROLLBACK');
        await waiting;
      } finally {
        await holder.end();
        await waiter.end();
      }
    });

    it(`${server}: a slow sample reads sizes, the picked database and says pg_stat_statements is missing`, async () => {
      const connectionId = await profile(server, 'monitor', 'read-only');
      const sample = await pgSnapshot({ connectionId, sections: 'slow' });
      expect(sample.databases?.databases.map(({ name }) => name)).toContain(FIXTURE_DATABASE);
      expect(sample.tables).toMatchObject({ database: FIXTURE_DATABASE });
      expect(sample.tables?.tables).toBeGreaterThan(0);
      expect(sample.statements).toBeNull();
      expect(sample.unavailable).toEqual([
        { section: 'statements', reason: 'missing', hint: STATEMENTS_STEPS_HINT }
      ]);
      // The role may not connect to the other database; a database that does not exist.
      const refused = await pgSnapshot({
        connectionId,
        sections: 'slow',
        database: 'monghoul_provider_other'
      });
      expect(refused.tables).toBeNull();
      expect(refused.server).not.toBeNull();
      expect(refused.unavailable.find(({ section }) => section === 'tables')?.reason).toBe(
        'privilege'
      );
      const gone = await pgSnapshot({
        connectionId,
        sections: 'slow',
        database: 'monghoul_mon03_none'
      });
      expect(gone.unavailable.find(({ section }) => section === 'tables')?.reason).toBe('missing');
      const { databases } = await app.caller.monitoring.listMonitorDatabases({ connectionId });
      expect(databases).toContain(FIXTURE_DATABASE);
      expect(databases).not.toContain('monghoul_provider_other');
    });

    it(`${server}: every statement is a read in a read-only transaction under the limits`, async () => {
      const connectionId = await profile(server, 'plain', 'read-only');
      const contexts = app.runtime.postgresqlContexts;
      const sent: string[] = [];
      const unmarked: string[] = [];
      const seen: Record<string, string> = {};
      const monitor = new PostgresqlMonitor({
        contexts: {
          withMetadataClient: (target, database, signal, read, options) =>
            contexts.withMetadataClient(
              target,
              database,
              signal,
              async (client) => {
                const show = async (name: string) =>
                  String((await client.query(`SHOW ${name}`)).rows[0]?.[name]);
                seen['transaction_read_only'] = await show('transaction_read_only');
                const recording = {
                  query: async (marked: string, values?: unknown[]) => {
                    // Each statement carries the monitor's mark.
                    if (!marked.includes(` ${MONITOR_STATEMENT_MARK} `)) unmarked.push(marked);
                    const sql = marked.replace(` ${MONITOR_STATEMENT_MARK}`, '');
                    sent.push(sql);
                    const result = await client.query(marked, values);
                    if (sql === MONITOR_SESSION_LIMITS_SQL) {
                      for (const name of [
                        'statement_timeout',
                        'lock_timeout',
                        'idle_in_transaction_session_timeout'
                      ]) {
                        seen[name] = await show(name);
                      }
                    }
                    return result;
                  }
                };
                return read(recording as unknown as pg.Client);
              },
              options
            )
        }
      });
      const target = await app.runtime.profileService.postgresqlTarget(connectionId);
      await monitor.snapshot(target, { sections: 'slow' }, new AbortController().signal);
      expect(seen).toEqual({
        transaction_read_only: 'on',
        statement_timeout: '3s',
        lock_timeout: '1s',
        idle_in_transaction_session_timeout: '10s'
      });
      expect(sent.length).toBeGreaterThan(10);
      expect(unmarked).toEqual([]);
      for (const sql of sent) {
        const plain = sql === SECTION_SAVEPOINT_SQL || sql === SECTION_ROLLBACK_SQL;
        expect([sql.slice(0, 30), plain || /^(SELECT|WITH)\s/.test(sql)]).toEqual([
          sql.slice(0, 30),
          true
        ]);
      }
      // The catalog keeps its own limit: the profile's query timeout, at most 30 s.
      const limit = await contexts.withMetadataClient(
        target,
        FIXTURE_DATABASE,
        undefined,
        async (c) => String((await c.query('SHOW statement_timeout')).rows[0]?.statement_timeout)
      );
      expect(limit).toBe('30s');
    });
  }

  it('a disconnect closes the monitor client', async () => {
    const connectionId = await profile('pg18', 'monitor', 'read-only');
    await pgSnapshot({ connectionId, sections: 'slow' });
    expect(await sessions('pg18', MONITOR_ROLE.user)).toBeGreaterThan(0);
    await app.caller.providerProfiles.disconnect({ connectionId });
    const deadline = Date.now() + 5000;
    let open = await sessions('pg18', MONITOR_ROLE.user);
    while (open > 0 && Date.now() < deadline) {
      await Bun.sleep(100);
      open = await sessions('pg18', MONITOR_ROLE.user);
    }
    expect(open).toBe(0);
  });
});

/**
 * Monitor edge cases on the fixture: two samples at the same time read each slow section once, a
 * lock wait counts from `pg_locks.waitstart`, and an extension that is created but not preloaded
 * is not ready, whatever the role can read.
 */
describe.skipIf(!up)('the Cluster Monitor edge cases on the fixture', () => {
  /** A monitor on the app's contexts that records each statement it sends. */
  function recordingMonitor(sent: string[]): PostgresqlMonitor {
    const contexts = app.runtime.postgresqlContexts;
    return new PostgresqlMonitor({
      contexts: {
        withMetadataClient: (target, database, signal, read, options) =>
          contexts.withMetadataClient(
            target,
            database,
            signal,
            (client) =>
              read({
                query: (marked: string, values?: unknown[]) => {
                  sent.push(marked.replace(` ${MONITOR_STATEMENT_MARK}`, ''));
                  return client.query(marked, values);
                }
              } as unknown as pg.Client),
            options
          )
      }
    });
  }

  for (const server of SERVERS) {
    it(`${server}: two slow samples at the same time read each slow section once`, async () => {
      const connectionId = await profile(server, 'monitor', 'read-only');
      const target = await app.runtime.profileService.postgresqlTarget(connectionId);
      const sent: string[] = [];
      const monitor = recordingMonitor(sent);
      const [a, b] = await Promise.all([
        monitor.snapshot(target, { sections: 'slow' }, new AbortController().signal),
        monitor.snapshot(target, { sections: 'slow' }, new AbortController().signal)
      ] as const);
      const count = (sql: string) => sent.filter((item) => item === sql).length;
      expect([count(DATABASE_SIZES_SQL), count(STATEMENTS_PROBE_SQL), count(TABLES_SQL)]).toEqual([
        1, 1, 1
      ]);
      expect(a.databases?.databases.length).toBeGreaterThan(0);
      expect(b.databases).toEqual(a.databases);
      expect(b.tables).toEqual(a.tables);
    });

    it(`${server}: a statement that ran before it waited counts its wait only`, async () => {
      const connectionId = await profile(server, 'monitor', 'read-only');
      const holder = new pg.Client(fixtureConfig(server, 'admin'));
      const waiter = new pg.Client(fixtureConfig(server, 'admin'));
      await holder.connect();
      await waiter.connect();
      try {
        await holder.query('BEGIN');
        await holder.query('LOCK TABLE mon03_monitor.held IN ACCESS EXCLUSIVE MODE');
        const waiterPid = Number(
          (await waiter.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
        );
        // The statement runs for 2 s, then waits for the lock.
        const waiting = waiter.query(
          'DO $$ BEGIN PERFORM pg_sleep(2); LOCK TABLE mon03_monitor.held IN ACCESS SHARE MODE; END $$'
        );
        await admin(server, async (control) => {
          const deadline = Date.now() + 8000;
          for (;;) {
            const { rows } = await control.query(
              'SELECT l.waitstart FROM pg_locks l WHERE l.pid = $1 AND NOT l.granted AND l.waitstart IS NOT NULL',
              [waiterPid]
            );
            if (rows.length > 0) return;
            if (Date.now() > deadline) throw new Error('The waiter did not wait for the lock.');
            await Bun.sleep(20);
          }
        });
        const sample = await pgSnapshot({ connectionId });
        const blocked = sample.locks?.blocked.find((session) => session.pid === waiterPid);
        expect(blocked?.waitSeconds).not.toBeNull();
        expect(blocked?.waitSeconds ?? 99).toBeLessThan(1.5);
        expect(sample.locks?.longestWaitSeconds ?? 99).toBeLessThan(1.5);
        // The statement itself is older than 2 s.
        expect(sample.connections?.longestQuerySeconds ?? 0).toBeGreaterThanOrEqual(2);
        await holder.query('ROLLBACK');
        await waiting;
      } finally {
        await holder.end();
        await waiter.end();
      }
    });

    it(`${server}: pg_stat_statements created but not preloaded is not ready for any role`, async () => {
      await admin(server, async (client) => {
        await client.query('DROP SCHEMA IF EXISTS mon03_pgss CASCADE');
        await client.query('CREATE SCHEMA mon03_pgss');
        await client.query('CREATE EXTENSION pg_stat_statements SCHEMA mon03_pgss');
        await client.query('GRANT USAGE ON SCHEMA mon03_pgss TO PUBLIC');
      });
      try {
        // The plain role cannot read the preload list: the function call answers.
        const plain = await profile(server, 'plain', 'read-only');
        const unread = await pgSnapshot({
          connectionId: plain,
          sections: 'slow'
        });
        expect(unread.statements).toBeNull();
        expect(unread.unavailable).toContainEqual({
          section: 'statements',
          reason: 'missing',
          hint: STATEMENTS_PRELOAD_HINT
        });
        // pg_monitor reads the preload list, which does not name it.
        const monitor = await profile(server, 'monitor', 'read-only');
        const read = await pgSnapshot({
          connectionId: monitor,
          sections: 'slow'
        });
        expect(read.unavailable).toContainEqual({
          section: 'statements',
          reason: 'missing',
          hint: STATEMENTS_PRELOAD_HINT
        });
        // A role that may not use the extension's schema is refused, as privilege.
        await admin(server, (client) =>
          client.query('REVOKE USAGE ON SCHEMA mon03_pgss FROM PUBLIC')
        );
        // A disconnect closes the generation, so the monitor drops its kept answer.
        await app.caller.providerProfiles.disconnect({ connectionId: plain });
        const refused = await pgSnapshot({
          connectionId: plain,
          sections: 'slow'
        });
        expect(refused.unavailable).toContainEqual({
          section: 'statements',
          reason: 'privilege',
          hint: STATEMENTS_DENIED_HINT
        });
        expect(refused.server).not.toBeNull();
      } finally {
        await admin(server, (client) => client.query('DROP SCHEMA IF EXISTS mon03_pgss CASCADE'));
      }
    });
  }
});

describe.skipIf(!up)("the Operations view's Live list on the fixture", () => {
  for (const server of SERVERS) {
    it(`${server}: a blocking pair, a session idle in a transaction, and the filters`, async () => {
      const connectionId = await profile(server, 'monitor', 'read-only');
      const plain = await profile(server, 'plain', 'read-only');
      const holder = new pg.Client(fixtureConfig(server, 'admin'));
      const waiter = new pg.Client(fixtureConfig(server, 'admin'));
      await holder.connect();
      await waiter.connect();
      try {
        await holder.query('BEGIN');
        await holder.query('LOCK TABLE mon03_monitor.held IN ACCESS EXCLUSIVE MODE');
        const holderPid = Number(
          (await holder.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
        );
        const waiterPid = Number(
          (await waiter.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
        );
        const waiting = waiter.query('SELECT count(*) FROM mon03_monitor.held');
        await admin(server, (control) => waitUntilActive(control, waiterPid));
        await admin(server, async (control) => {
          const deadline = Date.now() + 5000;
          for (;;) {
            const { rows } = await control.query(
              'SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1',
              [waiterPid]
            );
            if (rows[0]?.wait_event_type === 'Lock' || Date.now() > deadline) return;
            await Bun.sleep(20);
          }
        });

        // A pg_monitor role sees both, the waiter blocked by the holder.
        const list = await pgOperations({ connectionId });
        expect(list.seesAllSessions).toBe(true);
        expect(list.truncated).toBe(false);
        const blocked = list.sessions.find((s) => s.pid === waiterPid);
        expect(blocked).toMatchObject({
          state: 'active',
          waitEventType: 'Lock',
          database: FIXTURE_DATABASE,
          blockedBy: [holderPid]
        });
        expect(blocked?.query).toBe('SELECT count(*) FROM mon03_monitor.held');
        expect(blocked?.backendStart).toMatch(/^\d{4}-\d\d-\d\dT/);
        const idle = list.sessions.find((s) => s.pid === holderPid);
        expect(idle?.state).toBe('idle in transaction');
        expect(idle?.blockedBy).toEqual([]);
        expect(idle?.durationSeconds).toBeGreaterThanOrEqual(0);
        // The monitor's own reads are not in the list.
        expect(list.sessions.some((s) => s.application?.startsWith('Monghoul Monitor'))).toBe(
          false
        );

        // The filters: no idle in transaction, and a minimum duration nobody reaches.
        const active = await pgOperations({
          connectionId,
          includeIdleInTransaction: false
        });
        expect(active.sessions.some((s) => s.pid === holderPid)).toBe(false);
        expect(active.sessions.some((s) => s.pid === waiterPid)).toBe(true);
        const long = await pgOperations({
          connectionId,
          minDurationSecs: 3600
        });
        expect(long.sessions.some((s) => s.pid === waiterPid)).toBe(false);

        // A plain role sees its own sessions only, and counts the others as hidden.
        const own = await pgOperations({ connectionId: plain });
        expect(own.seesAllSessions).toBe(false);
        expect(own.hidden).toBeGreaterThanOrEqual(2);
        expect(own.sessions.some((s) => s.pid === waiterPid || s.pid === holderPid)).toBe(false);

        await holder.query('ROLLBACK');
        await waiting;
      } finally {
        await holder.end();
        await waiter.end();
      }
    });
  }
});

describe.skipIf(!up)('the Live list edge cases on the fixture', () => {
  for (const server of SERVERS) {
    it(`${server}: a user session named Monghoul Monitor stays in the Live list`, async () => {
      const connectionId = await profile(server, 'monitor', 'read-only');
      const named = new pg.Client({
        ...fixtureConfig(server, 'admin'),
        application_name: 'Monghoul Monitor'
      });
      await named.connect();
      try {
        const pid = Number((await named.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
        const running = named.query('SELECT pg_sleep(3)');
        await admin(server, (control) => waitUntilActive(control, pid));
        const list = await pgOperations({ connectionId });
        expect(list.sessions.find((s) => s.pid === pid)).toMatchObject({
          application: 'Monghoul Monitor',
          state: 'active'
        });
        await running;
      } finally {
        await named.end();
      }
    });
  }
});

describe.skipIf(!up)('Cancel and Terminate on the fixture', () => {
  /** A login role with pg_signal_backend, made for these cases and dropped after them. */
  const SIGNAL_ROLE = { user: 'monghoul_mon06_signal', password: 'monghoul-fixture-mon06' };

  beforeAll(async () => {
    for (const server of SERVERS) {
      await admin(server, async (client) => {
        await client.query(`DROP ROLE IF EXISTS ${SIGNAL_ROLE.user}`);
        await client.query(
          `CREATE ROLE ${SIGNAL_ROLE.user} LOGIN PASSWORD '${SIGNAL_ROLE.password}' IN ROLE pg_signal_backend, pg_monitor`
        );
      });
    }
  });
  afterAll(async () => {
    for (const server of SERVERS) {
      await admin(server, (client) => client.query(`DROP ROLE IF EXISTS ${SIGNAL_ROLE.user}`));
    }
  });

  async function signalProfile(
    server: Server,
    login: { user: string; password: string },
    options: { accessMode?: PostgresqlConfig['accessMode']; writeProtection?: boolean } = {}
  ): Promise<string> {
    const { id } = await app.caller.providerProfiles.create({
      profile: {
        providerId: 'postgresql',
        name: `signal-${server}-${login.user}-${options.accessMode ?? 'rw'}-${options.writeProtection ? 'wp' : 'open'}`,
        color: null,
        storeResultDocs: null,
        writeProtection: options.writeProtection ? { enabled: true } : null,
        savePassword: true,
        config: {
          version: 1,
          host: '127.0.0.1',
          port: FIXTURE_SERVERS[server].port,
          database: FIXTURE_DATABASE,
          username: login.user,
          tls: { mode: 'disable' },
          connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
          queryTimeoutMs: 30_000,
          resultCap: 1000,
          accessMode: options.accessMode ?? 'read-write'
        },
        secrets: {
          password: { action: 'set', value: login.password, persist: true },
          sshPassword: { action: 'keep' }
        }
      }
    });
    return id;
  }

  /** A session of `role` that sleeps, with its pid. */
  async function sleeper(server: Server, role: 'reader' | 'writer') {
    const client = new pg.Client(fixtureConfig(server, role));
    await client.connect();
    const pid = Number((await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
    const sleeping = client.query('SELECT pg_sleep(30)').then(
      () => null,
      (error: { code?: string }) => error
    );
    await admin(server, (control) => waitUntilActive(control, pid));
    return { client, pid, sleeping };
  }

  /** The session's start, as the Live list shows it. */
  async function startOf(connectionId: string, pid: number): Promise<string> {
    const list = await pgOperations({ connectionId });
    const row = list.sessions.find((s) => s.pid === pid);
    if (!row?.backendStart) throw new Error(`Session ${pid} is not in the Live list.`);
    return row.backendStart;
  }

  for (const server of SERVERS) {
    it(`${server}: Cancel stops the statement of a session of another role and keeps the session`, async () => {
      const connectionId = await signalProfile(server, SIGNAL_ROLE);
      const s = await sleeper(server, 'reader');
      try {
        const backendStart = await startOf(connectionId, s.pid);
        expect(
          await app.caller.monitoring.cancelOperation({
            connectionId,
            pid: s.pid,
            backendStart,
            action: 'cancel'
          })
        ).toEqual({ outcome: 'requested' });
        expect((await s.sleeping)?.code).toBe('57014');
        // The session lives on.
        expect((await s.client.query('SELECT 1 AS one')).rows[0].one).toBe(1);
        // A start that does not match is a session that ended.
        expect(
          await app.caller.monitoring.cancelOperation({
            connectionId,
            pid: s.pid,
            backendStart: '2001-01-01T00:00:00.000Z',
            action: 'cancel'
          })
        ).toEqual({ outcome: 'ended' });
      } finally {
        await s.client.end();
      }
    });

    it(`${server}: Terminate ends a session idle in a transaction`, async () => {
      const connectionId = await signalProfile(server, SIGNAL_ROLE);
      const client = new pg.Client(fixtureConfig(server, 'reader'));
      client.on('error', () => {});
      await client.connect();
      const pid = Number((await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
      await client.query('BEGIN');
      await client.query('SELECT 1');
      try {
        const backendStart = await startOf(connectionId, pid);
        expect(
          await app.caller.monitoring.cancelOperation({
            connectionId,
            pid,
            backendStart,
            action: 'terminate'
          })
        ).toEqual({ outcome: 'requested' });
        await admin(server, async (control) => {
          const deadline = Date.now() + 5000;
          for (;;) {
            const { rows } = await control.query('SELECT 1 FROM pg_stat_activity WHERE pid = $1', [
              pid
            ]);
            if (rows.length === 0) return;
            if (Date.now() > deadline) throw new Error(`Session ${pid} did not end.`);
            await Bun.sleep(20);
          }
        });
      } finally {
        await client.end().catch(() => {});
      }
    });

    it(`${server}: refused for a read-only profile, a plain role, and write protection without the confirm`, async () => {
      const s = await sleeper(server, 'writer');
      try {
        const signalId = await signalProfile(server, SIGNAL_ROLE);
        const backendStart = await startOf(signalId, s.pid);
        const ask = (connectionId: string, bypass = false) =>
          app.caller.monitoring.cancelOperation({
            connectionId,
            pid: s.pid,
            backendStart,
            action: 'cancel',
            ...(bypass ? { bypassWriteProtection: true as const } : {})
          });
        const readOnly = await rejection<Error & { code: string }>(
          ask(await signalProfile(server, SIGNAL_ROLE, { accessMode: 'read-only' }))
        );
        expect(readOnly.message).toBe(
          'This connection is read-only. Cancel and Terminate need a connection that may write.'
        );
        // The reader may not signal the session of the writer: no pg_signal_backend.
        const plain = await rejection<Error & { code: string }>(
          ask(await signalProfile(server, FIXTURE_ROLES.reader))
        );
        expect(plain.message).toContain(`cannot signal session ${s.pid}`);
        expect(plain.message).toContain('pg_signal_backend');
        const protectedId = await signalProfile(server, SIGNAL_ROLE, { writeProtection: true });
        const protectedError = await rejection<Error & { code: string }>(ask(protectedId));
        expect(protectedError.message).toBe(
          `Write protection blocked: cancel query on "${FIXTURE_DATABASE}". Connection "signal-${server}-${SIGNAL_ROLE.user}-rw-wp" is write-protected.`
        );
        // Still sleeping: none of the three sent a signal.
        expect(await startOf(signalId, s.pid)).toBe(backendStart);
        expect(await ask(protectedId, true)).toEqual({ outcome: 'requested' });
        expect((await s.sleeping)?.code).toBe('57014');
      } finally {
        await s.client.end();
      }
    });
  }
});
