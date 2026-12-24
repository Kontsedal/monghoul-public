import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type {
  PostgresqlOperations,
  PostgresqlSnapshot,
  PostgresqlStatementList
} from '@shared/providers/monitor/monitorWire';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import {
  STATEMENTS_PRELOAD_HINT,
  STATEMENTS_STEPS_HINT
} from '@sidecar/providers/postgresql/monitor/postgresqlMonitorRows';
import {
  MONITOR_SESSION_LIMITS_SQL,
  MONITOR_STATEMENT_MARK
} from '@sidecar/providers/postgresql/monitor/postgresqlMonitorSql';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  fixtureConfig,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { freePort, PrivateContainers, waitUntil } from '@tests/helpers/servers/privateContainers';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import pg from 'pg';

/**
 * The Statements mode on live servers.
 *
 * Off: the fixture's PostgreSQL 15 and 18 do not preload pg_stat_statements, so the mode shows
 * the steps, and a created extension that the server does not load shows the preload step.
 *
 * On: this file starts its own PostgreSQL 15 and 18 that preload pg_stat_statements, from the
 * fixture's pinned images, with names and free ports of its own, and removes those containers only,
 * also after a start that failed half way (`PrivateContainers`). The shared fixture keeps its
 * settings. The list reads the statements of every role, hides the text of another role from a role
 * with no pg_read_all_stats, leaves out the monitor's own statements, cuts by the asked order, and
 * never resets the statistics. The last cases show that the mark is a heuristic: the first writer
 * of a statement's structure decides its entry's text.
 */

const up = await postgresFixtureUp();
const SERVERS = ['pg15', 'pg18'] as const;
type Server = (typeof SERVERS)[number];

/** The servers this file starts: the fixture's images, with pg_stat_statements preloaded. */
const PRELOADED = {
  pg15: {
    image: 'postgres:15.19@sha256:7e2070cf6ad06fb3cbbd141b1bafbb7fd5bb63e2b6001e6daf34448eb555e4b3',
    data: '/var/lib/postgresql/data',
    extension: '1.10'
  },
  pg18: {
    image: 'postgres:18.6@sha256:fc973eb97c9fd04bfa1840e0f510719a584ccb3be8debfe6a4144637a9dfe8cf',
    data: '/var/lib/postgresql',
    extension: '1.12'
  }
} as const;

const ADMIN = { user: 'monghoul_mon07_admin', password: 'monghoul-fixture-mon07' };
/** A role with no pg_read_all_stats on the servers this file starts. */
const PLAIN = { user: 'monghoul_mon07_plain', password: 'monghoul-fixture-mon07-plain' };

const containers = new PrivateContainers();
/** The loopback port of each server this file started. */
const ports: Record<Server, number> = { pg15: 0, pg18: 0 };

/** A client of a server this file started. */
async function preloaded<T>(
  server: Server,
  login: { user: string; password: string },
  run: (client: pg.Client) => Promise<T>
): Promise<T> {
  const client = new pg.Client({
    host: '127.0.0.1',
    port: ports[server],
    database: FIXTURE_DATABASE,
    user: login.user,
    password: login.password,
    connectionTimeoutMillis: 5_000
  });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

async function fixture<T>(server: Server, run: (client: pg.Client) => Promise<T>): Promise<T> {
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
  // What a killed run left behind; a run that goes on is younger.
  containers.sweepStale();
  for (const server of SERVERS) {
    const { image, data } = PRELOADED[server];
    ports[server] = await freePort();
    containers.start({
      image,
      name: `mon07-pgss-${server}`,
      env: {
        POSTGRES_USER: ADMIN.user,
        POSTGRES_PASSWORD: ADMIN.password,
        POSTGRES_DB: FIXTURE_DATABASE
      },
      ports: { [ports[server]]: 5432 },
      tmpfs: [data],
      command: ['-c', 'shared_preload_libraries=pg_stat_statements']
    });
  }
  for (const server of SERVERS) {
    // A TCP answer means the image's first start is over.
    await waitUntil(() => preloaded(server, ADMIN, (client) => client.query('SELECT 1')));
    await preloaded(server, ADMIN, async (client) => {
      await client.query('CREATE EXTENSION pg_stat_statements');
      await client.query(`CREATE ROLE ${PLAIN.user} LOGIN PASSWORD '${PLAIN.password}'`);
    });
  }
}, 180_000);

afterAll(async () => {
  await containers.removeAll();
  // A case that timed out never reached its own DROP. The extension it left would make the
  // next file's CREATE EXTENSION fail, and its schema would show in other files' listings.
  if (!up) return;
  for (const server of SERVERS) {
    await fixture(server, (client) => client.query('DROP SCHEMA IF EXISTS mon07_pgss CASCADE'));
  }
});

let app: TestApp;
/** `monitoring.snapshot` of a PostgreSQL profile: the PostgreSQL answer of the union. */
const pgSnapshot = async (input: Parameters<TestApp['caller']['monitoring']['snapshot']>[0]) =>
  (await app.caller.monitoring.snapshot(input)) as PostgresqlSnapshot;
/** `monitoring.operations` of a PostgreSQL profile: the PostgreSQL answer of the union. */
const pgOperations = async (input: Parameters<TestApp['caller']['monitoring']['operations']>[0]) =>
  (await app.caller.monitoring.operations(input)) as PostgresqlOperations;
/** `monitoring.statements` of a PostgreSQL profile: the PostgreSQL answer of the union. */
const pgStatements = async (input: Parameters<TestApp['caller']['monitoring']['statements']>[0]) =>
  (await app.caller.monitoring.statements(input)) as PostgresqlStatementList;
beforeEach(async () => {
  app = await createTestApp(`pg-statements-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

async function profile(
  port: number,
  login: { user: string; password: string },
  name: string
): Promise<string> {
  const config: PostgresqlConfig = {
    version: 1,
    host: '127.0.0.1',
    port,
    database: FIXTURE_DATABASE,
    username: login.user,
    tls: { mode: 'disable' },
    connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-only'
  };
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name,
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

describe.skipIf(!up)('the Statements mode, pg_stat_statements off', () => {
  for (const server of SERVERS) {
    it(`${server}: not preloaded and not created: the steps, and no statement`, async () => {
      const id = await profile(
        FIXTURE_SERVERS[server].port,
        FIXTURE_ROLES.reader,
        `statements-off-${server}`
      );
      const list = await pgStatements({ connectionId: id });
      expect(list).toMatchObject({
        provider: 'postgresql',
        extension: null,
        statements: [],
        hidden: 0,
        unavailable: { section: 'statements', reason: 'missing', hint: STATEMENTS_STEPS_HINT }
      });
    });

    it(`${server}: created but not preloaded: the preload step`, async () => {
      await fixture(server, async (client) => {
        await client.query('DROP SCHEMA IF EXISTS mon07_pgss CASCADE');
        await client.query('CREATE SCHEMA mon07_pgss');
        await client.query('CREATE EXTENSION pg_stat_statements SCHEMA mon07_pgss');
        await client.query('GRANT USAGE ON SCHEMA mon07_pgss TO PUBLIC');
      });
      try {
        const id = await profile(
          FIXTURE_SERVERS[server].port,
          FIXTURE_ROLES.reader,
          `statements-unloaded-${server}`
        );
        const list = await pgStatements({ connectionId: id });
        expect(list.statements).toEqual([]);
        expect(list.unavailable).toEqual({
          section: 'statements',
          reason: 'missing',
          hint: STATEMENTS_PRELOAD_HINT
        });
      } finally {
        await fixture(server, (client) => client.query('DROP SCHEMA IF EXISTS mon07_pgss CASCADE'));
      }
    });
  }
});

describe.skipIf(!up)('the Statements mode, pg_stat_statements on', () => {
  for (const server of SERVERS) {
    const { extension } = PRELOADED[server];
    const port = () => ports[server];

    it(`${server}: every role's statements, the asked order, and the monitor's own left out`, async () => {
      const resetBefore = await preloaded(server, ADMIN, async (client) => {
        const { rows } = await client.query(
          'SELECT stats_reset::text AS at FROM pg_stat_statements_info'
        );
        return rows[0].at as string;
      });
      // The plain role runs one statement many times; the admin runs a slow one twice.
      await preloaded(server, PLAIN, async (client) => {
        for (let i = 0; i < 25; i++) await client.query('SELECT $1::int + 7 AS mon07_calls', [i]);
      });
      await preloaded(server, ADMIN, async (client) => {
        for (let i = 0; i < 2; i++) await client.query('SELECT pg_sleep(0.2) AS mon07_slow');
      });

      const id = await profile(port(), ADMIN, `statements-on-${server}`);
      // The monitor's own reads go into pg_stat_statements too, with the mark.
      await pgSnapshot({ connectionId: id, sections: 'slow' });
      await pgOperations({ connectionId: id });
      await pgStatements({ connectionId: id });

      const byTotal = await pgStatements({ connectionId: id });
      expect(byTotal.unavailable).toBeNull();
      expect(byTotal.extension).toMatchObject({ version: extension, schema: 'public' });
      expect(byTotal.hidden).toBe(0);
      const slow = byTotal.statements.find((s) => s.query?.includes('mon07_slow'));
      const calls = byTotal.statements.find((s) => s.query?.includes('mon07_calls'));
      expect(slow).toMatchObject({ calls: 2, user: ADMIN.user, database: FIXTURE_DATABASE });
      expect(slow?.totalTimeMs).toBeGreaterThan(350);
      expect(slow?.meanTimeMs).toBeGreaterThan(150);
      expect(typeof slow?.blockReadTimeMs).toBe('number');
      expect(calls).toMatchObject({ calls: 25, rows: 25, user: PLAIN.user });
      // The text is normalized: the constant is a parameter.
      expect(calls?.query).toContain('$1');
      const totals = byTotal.statements.map((s) => s.totalTimeMs);
      expect(totals).toEqual([...totals].sort((a, b) => b - a));
      // No statement of the monitor is in the list: each one carries the mark.
      for (const statement of byTotal.statements) {
        expect(statement.query?.includes(MONITOR_STATEMENT_MARK) ?? false).toBe(false);
        expect(statement.query ?? '').not.toContain('pg_blocking_pids');
      }
      // ...but pg_stat_statements has them.
      const marked = await preloaded(server, ADMIN, async (client) => {
        const { rows } = await client.query(
          'SELECT count(*)::int AS n FROM pg_stat_statements WHERE strpos(query, $1) > 0',
          [MONITOR_STATEMENT_MARK]
        );
        return rows[0].n as number;
      });
      expect(marked).toBeGreaterThan(3);

      const byCalls = await pgStatements({ connectionId: id, sort: 'calls' });
      const counts = byCalls.statements.map((s) => s.calls);
      expect(counts).toEqual([...counts].sort((a, b) => b - a));

      // The mode never resets the statistics.
      const resetAfter = await preloaded(server, ADMIN, async (client) => {
        const { rows } = await client.query(
          'SELECT stats_reset::text AS at FROM pg_stat_statements_info'
        );
        return rows[0].at as string;
      });
      expect(resetAfter).toBe(resetBefore);
    });

    it(`${server}: a role with no pg_read_all_stats reads no text of another role`, async () => {
      await preloaded(server, ADMIN, (client) => client.query('SELECT 42 AS mon07_admin_only'));
      await preloaded(server, PLAIN, (client) => client.query('SELECT 43 AS mon07_plain_own'));
      const id = await profile(port(), PLAIN, `statements-plain-${server}`);
      const list = await pgStatements({ connectionId: id, sort: 'calls' });
      expect(list.unavailable).toBeNull();
      expect(list.hidden).toBeGreaterThan(0);
      const texts = list.statements.map((s) => s.query ?? '');
      expect(texts.some((text) => text.includes('mon07_plain_own'))).toBe(true);
      expect(texts.some((text) => text.includes('mon07_admin_only'))).toBe(false);
      const hidden = list.statements.filter((s) => s.query === null);
      expect(hidden.length).toBe(list.hidden);
      expect(hidden.every((s) => s.queryId === null && s.calls > 0)).toBe(true);
    });
    describe('the mark is a heuristic, decided by the first writer', () => {
      /** The limits statement with the monitor's parameter, as a user could send it. */
      // The same structure as the monitor's: the same text with a parameter, so one entry.
      const userCopy = async (client: pg.Client) => {
        await client.query('BEGIN');
        await client.query(MONITOR_SESSION_LIMITS_SQL, ['mine']);
        await client.query('COMMIT');
      };
      const listed = async (id: string) =>
        (await pgStatements({ connectionId: id, sort: 'calls' })).statements.map(
          (s) => s.query ?? ''
        );

      it(`${server}: a user first: the monitor's runs add to the user's entry, which is listed`, async () => {
        await preloaded(server, ADMIN, async (client) => {
          await client.query('SELECT pg_stat_statements_reset()');
          await userCopy(client);
        });
        const id = await profile(port(), ADMIN, `statements-user-first-${server}`);
        await pgSnapshot({ connectionId: id });
        const texts = await listed(id);
        expect(
          texts.some(
            (text) => text.includes("set_config('lock_timeout'") || text.includes('set_config($')
          )
        ).toBe(true);
      });

      it(`${server}: the monitor first: the user's runs add to the marked entry, which is not listed`, async () => {
        await preloaded(server, ADMIN, (client) =>
          client.query('SELECT pg_stat_statements_reset()')
        );
        const id = await profile(port(), ADMIN, `statements-monitor-first-${server}`);
        await pgSnapshot({ connectionId: id });
        await preloaded(server, ADMIN, userCopy);
        const texts = await listed(id);
        expect(texts.some((text) => text.includes('set_config'))).toBe(false);
        // The transaction's own BEGIN, SET and COMMIT carry the mark too: none is listed.
        expect(
          texts.some(
            (text) =>
              text.startsWith('BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY') ||
              text.startsWith('SET LOCAL statement_timeout')
          )
        ).toBe(false);
        const marked = await preloaded(server, ADMIN, async (client) => {
          const { rows } = await client.query(
            "SELECT count(*)::int AS n FROM pg_stat_statements WHERE query LIKE 'BEGIN /* Monghoul Monitor */%' OR query LIKE 'SET /* Monghoul Monitor */%'"
          );
          return rows[0].n as number;
        });
        expect(marked).toBeGreaterThan(0);
      });
    });
  }
});
