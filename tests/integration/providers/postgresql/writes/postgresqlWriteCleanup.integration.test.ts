import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { SSHTunnelService } from '@sidecar/platform/sshTunnelService';
import { connections } from '@sidecar/platform/storage/schema';
import { PostgresqlContexts } from '@sidecar/providers/postgresql/client/postgresqlContexts';
import { PostgresqlLeases } from '@sidecar/providers/postgresql/client/postgresqlLeases';
import {
  type PostgresqlWriteRun,
  PostgresqlWrites
} from '@sidecar/providers/postgresql/writes/postgresqlWrites';
import { ProviderWriteReceiptsModel } from '@sidecar/providers/writes/providerWriteReceiptsModel';
import { ProviderWriteReceiptsRepository } from '@sidecar/providers/writes/providerWriteReceiptsRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  type FixtureServer,
  fixtureConfig,
  fixtureHost,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import pg from 'pg';

/**
 * What a write's transaction leaves on its session. The advisory unlock before COMMIT: a deferred
 * trigger reads, inside COMMIT, the advisory locks its own backend still holds. A session lock that
 * lasted past COMMIT would stay on a PgBouncer server that DISCARD ALL never reaches. DISCARD ALL
 * after COMMIT: a session setting the write's statement makes is gone for the next write on the
 * same backend. The admin role makes the schema of this run and drops it after.
 */

const up = await postgresFixtureUp();
const WRITER = FIXTURE_ROLES.writer;
const RUN = crypto.randomUUID().slice(0, 8);
const SCHEMA = `nc_cleanup_${RUN}`;
/** This run's advisory lock key: no other run takes it. */
const KEY = 1_000_000 + Math.floor(Math.random() * 1_000_000_000);
const TARGETS = ['pg15', 'pg18', 'pgbouncer'] as const;
/** The rows of each target: PgBouncer reaches the database of pg18. */
const BASE: Record<FixtureServer, number> = { pg15: 100, pg18: 200, pgbouncer: 300 };

const tunnels = new SSHTunnelService();
const made: PostgresqlContexts[] = [];

async function admin<T>(server: FixtureServer, run: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client(fixtureConfig(server === 'pgbouncer' ? 'pg18' : server, 'admin'));
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

const observe = (server: FixtureServer, sql: string, values: unknown[] = []) =>
  admin(server, async (client) => (await client.query(sql, values)).rows);

const SETUP = `
CREATE SCHEMA ${SCHEMA};
CREATE TABLE ${SCHEMA}.items (id integer PRIMARY KEY, note text, pid integer NOT NULL);
CREATE TABLE ${SCHEMA}.seen (id integer NOT NULL, held integer NOT NULL);
CREATE FUNCTION ${SCHEMA}.locks_at_commit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO ${SCHEMA}.seen
    SELECT NEW.id, count(*)::int FROM pg_catalog.pg_locks
     WHERE locktype = 'advisory' AND pid = pg_catalog.pg_backend_pid() AND objid::bigint = ${KEY};
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER locks_at_commit AFTER INSERT ON ${SCHEMA}.items
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ${SCHEMA}.locks_at_commit();
GRANT USAGE ON SCHEMA ${SCHEMA} TO ${WRITER.user};
GRANT SELECT, INSERT ON ALL TABLES IN SCHEMA ${SCHEMA} TO ${WRITER.user};
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA ${SCHEMA} TO ${WRITER.user};
`;

beforeAll(async () => {
  if (!up) return;
  for (const server of ['pg15', 'pg18'] as const) await admin(server, (c) => c.query(SETUP));
});

afterAll(async () => {
  await tunnels.closeAllTunnels();
  if (!up) return;
  for (const server of ['pg15', 'pg18'] as const) {
    await admin(server, (c) => c.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`));
  }
});

let store: ReturnType<typeof createTestDatabase>;
let receipts: ProviderWriteReceiptsModel;
beforeEach(() => {
  store = createTestDatabase('pg-write-cleanup');
  const now = new Date();
  store.db
    .insert(connections)
    .values({
      id: 'pg-cleanup',
      name: 'pg',
      uri: 'mongodb://unused',
      createdAt: now,
      updatedAt: now
    })
    .run();
  receipts = new ProviderWriteReceiptsModel(new ProviderWriteReceiptsRepository(store.db));
});
afterEach(async () => {
  for (const contexts of made.splice(0)) await contexts.closeAll();
  await tunnels.closeAllTunnels();
  store.sqlite.close();
  cleanupTestDatabase(store.path);
});

function writes() {
  const contexts = new PostgresqlContexts(tunnels);
  made.push(contexts);
  return new PostgresqlWrites(new PostgresqlLeases(contexts));
}

let operations = 0;

/** A run with its receipt registered, as the coordinator registers it. */
function writeRun(server: FixtureServer, text: string): PostgresqlWriteRun {
  const operationId = `op-cleanup-${RUN}-${++operations}`;
  receipts.register({
    operationId,
    connectionId: 'pg-cleanup',
    providerId: 'postgresql',
    requestDigest: 'digest',
    submittedDigest: 'digest',
    modifiedByUser: false,
    requesterId: 'user',
    targetConnectionId: 'pg-cleanup',
    configRevision: 1,
    targetDatabase: FIXTURE_DATABASE,
    sourceTabId: null,
    origin: 'user'
  });
  return {
    operationId,
    requestDigest: 'digest',
    target: {
      connectionId: `pg-cleanup-${server}`,
      revision: 1,
      config: {
        version: 1,
        host: fixtureHost(),
        port: FIXTURE_SERVERS[server].port,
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
    },
    database: FIXTURE_DATABASE,
    schema: SCHEMA,
    text,
    statementClass: 'dml',
    command: 'INSERT',
    resultLimit: 1000,
    deadlineAt: Date.now() + 60_000,
    signal: new AbortController().signal,
    receipt: {
      markExecuting: () => receipts.markExecuting(operationId),
      markCommitPending: () => receipts.markCommitPending(operationId),
      settle: (outcome, facts) => receipts.settle(operationId, outcome, facts)
    }
  };
}

describe.skipIf(!up)('what a write leaves on its session', () => {
  for (const server of TARGETS) {
    it(`${server}: the advisory locks go before COMMIT`, async () => {
      const id = BASE[server] + 1;
      const run = writeRun(
        server,
        `INSERT INTO items (id, note, pid) SELECT ${id}, 'lock', pg_backend_pid() FROM (SELECT pg_advisory_lock(${KEY})) AS l`
      );
      expect(await writes().run(run)).toMatchObject({
        status: 'success',
        writeOutcome: 'committed'
      });
      // Inside COMMIT the backend held none of this run's locks.
      expect(await observe(server, `SELECT held FROM ${SCHEMA}.seen WHERE id = $1`, [id])).toEqual([
        { held: 0 }
      ]);
      expect(
        await observe(
          server,
          `SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND objid::bigint = ${KEY}`
        )
      ).toEqual([{ n: 0 }]);
    });
  }

  for (const server of ['pg15', 'pg18'] as const) {
    it(`${server}: DISCARD ALL after COMMIT clears a session setting the statement made`, async () => {
      const w = writes();
      const first = BASE[server] + 2;
      const second = BASE[server] + 3;
      expect(
        await w.run(
          writeRun(
            server,
            `INSERT INTO items (id, note, pid) SELECT ${first}, set_config('monghoul_nc.mark', 'set', false), pg_backend_pid()`
          )
        )
      ).toMatchObject({ writeOutcome: 'committed' });
      // The next write takes the idle client the first one gave back: the same backend.
      expect(
        await w.run(
          writeRun(
            server,
            `INSERT INTO items (id, note, pid) SELECT ${second}, coalesce(current_setting('monghoul_nc.mark', true), ''), pg_backend_pid()`
          )
        )
      ).toMatchObject({ writeOutcome: 'committed' });
      const rows = (await observe(
        server,
        `SELECT id, note, pid FROM ${SCHEMA}.items WHERE id IN ($1, $2) ORDER BY id`,
        [first, second]
      )) as { id: number; note: string; pid: number }[];
      expect(rows.map((row) => row.note)).toEqual(['set', '']);
      expect(rows[1]?.pid).toBe(rows[0]?.pid as number);
    });
  }
});
