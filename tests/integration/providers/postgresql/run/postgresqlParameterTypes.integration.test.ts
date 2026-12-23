import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { type AddressInfo, connect, createServer, type Socket } from 'node:net';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import type { SqlParameterTypesAnswer } from '@shared/providers/sql/sqlParameterTypes';
import {
  DESCRIBE_DEADLINE_MS,
  DESCRIBE_STOPPED_TEXT
} from '@sidecar/providers/postgresql/run/postgresqlParameterTypes';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  type FixtureServer,
  fixtureConfig,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import pg from 'pg';

/**
 * The types PostgreSQL gives a draft's `$n`, through `providerTabs.describeParameters` on 15, 18
 * and the pooler: a timestamp, an integer, a numeric, a text, an array, a boolean and an enum; a
 * statement the server cannot prepare; and writes, which must not run. The profile is the admin's,
 * which may write, so only the describe's own rules keep the rows.
 */

const up = await postgresFixtureUp();
const SCHEMA = `ptypes_${crypto.randomUUID().slice(0, 8)}`;
const SERVERS: FixtureServer[] = ['pg15', 'pg18', 'pgbouncer'];

const SETUP = `
CREATE SCHEMA ${SCHEMA};
CREATE TYPE ${SCHEMA}.mood AS ENUM ('sad', 'ok', 'happy');
CREATE TABLE ${SCHEMA}.events (
  id integer PRIMARY KEY,
  at timestamptz NOT NULL,
  amount numeric(10, 2),
  note text,
  tags integer[],
  done boolean,
  mood ${SCHEMA}.mood
);
INSERT INTO ${SCHEMA}.events VALUES (1, '2026-10-28 10:00+00', 1.50, 'one', '{1,2}', true, 'ok');
`;

const admin = (server: FixtureServer) => new pg.Client(fixtureConfig(server, 'admin'));

beforeAll(async () => {
  if (!up) return;
  // pg18 and the pooler share one server; the schema goes on each server once.
  for (const server of ['pg15', 'pg18'] as const) {
    const client = admin(server);
    await client.connect();
    await client.query(SETUP);
    await client.end();
  }
});

afterAll(async () => {
  if (!up) return;
  for (const server of ['pg15', 'pg18'] as const) {
    const client = admin(server);
    await client.connect();
    await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await client.end();
  }
});

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-ptypes-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

/**
 * A TCP proxy in front of `server` that holds each new connection for `delayMs` before it dials
 * the server: a slow network, as the describe meets it on its first connect.
 */
async function slowProxy(server: FixtureServer, delayMs: number) {
  const sockets = new Set<Socket>();
  const proxy = createServer((socket) => {
    sockets.add(socket);
    socket.pause();
    const timer = setTimeout(() => {
      const upstream = connect(FIXTURE_SERVERS[server].port, '127.0.0.1', () => socket.resume());
      sockets.add(upstream);
      socket.pipe(upstream).pipe(socket);
      upstream.on('error', () => socket.destroy());
      socket.on('error', () => upstream.destroy());
    }, delayMs);
    socket.on('close', () => clearTimeout(timer));
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  const { port } = proxy.address() as AddressInfo;
  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        proxy.close(() => resolve());
      })
  };
}

/** A draft on `server` in the test schema, and its describe of `text`. */
async function describeOn(
  server: FixtureServer,
  text: string,
  port: number = FIXTURE_SERVERS[server].port
): Promise<SqlParameterTypesAnswer> {
  const config: PostgresqlConfig = {
    version: 1,
    host: '127.0.0.1',
    port,
    database: FIXTURE_DATABASE,
    username: FIXTURE_ROLES.admin.user,
    tls: { mode: 'disable' },
    connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-write'
  };
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `ptypes-${Math.random().toString(36).slice(2, 6)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config,
      secrets: {
        password: { action: 'set', value: FIXTURE_ROLES.admin.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  const tab = await app.caller.providerTabs.create({
    connectionId: id,
    request: {
      version: 1,
      providerId: 'postgresql',
      kind: 'sql',
      database: FIXTURE_DATABASE,
      schema: SCHEMA,
      text,
      parameters: []
    }
  });
  return app.caller.providerTabs.describeParameters({ tabId: tab.id, text });
}

/** The answer without the target it names, which its own case checks. */
const typesOf = ({ target: _target, ...answer }: SqlParameterTypesAnswer) => answer;

/** The rows of the test table, read by the admin on its own client. */
async function rowsOf(server: FixtureServer): Promise<unknown[]> {
  const client = admin(server);
  await client.connect();
  try {
    return (await client.query(`SELECT * FROM ${SCHEMA}.events ORDER BY id`)).rows;
  } finally {
    await client.end();
  }
}

for (const server of SERVERS) {
  describe.skipIf(!up)(`parameter types on ${server}`, () => {
    it('a timestamp, an integer, a numeric, a text, an array, a boolean and an enum', async () => {
      const answer = await describeOn(
        server,
        // No schema in the names: the draft's schema is the search path, as for a run.
        `SELECT * FROM events
          WHERE at >= $1 AND id = $2 AND amount > $3 AND note = $4
            AND tags && $5 AND done = $6 AND mood = $7`
      );
      expect(typesOf(answer)).toEqual({
        state: 'described',
        types: {
          '1': {
            type: 'timestamp with time zone',
            base: 'timestamp with time zone',
            category: 'D'
          },
          '2': { type: 'integer', base: 'integer', category: 'N' },
          '3': { type: 'numeric', base: 'numeric', category: 'N' },
          '4': { type: 'text', base: 'text', category: 'S' },
          '5': { type: 'integer[]', base: 'integer[]', category: 'A' },
          '6': { type: 'boolean', base: 'boolean', category: 'B' },
          // The catalog read's search path is pg_catalog: a type of another schema is qualified.
          '7': {
            type: `${SCHEMA}.mood`,
            base: `${SCHEMA}.mood`,
            category: 'E',
            labels: ['sad', 'ok', 'happy']
          }
        },
        unknown: {}
      });
    });

    it('a statement the server cannot prepare gives a reason; the others keep their types', async () => {
      const answer = await describeOn(
        server,
        // The third statement uses $3 alone: the gap is declared, so it still prepares.
        'SELECT $1 IS NULL;\nSELECT * FROM nowhere WHERE id = $2;\nSELECT id FROM events WHERE id = $3'
      );
      expect(typesOf(answer)).toEqual({
        state: 'described',
        types: { '3': { type: 'integer', base: 'integer', category: 'N' } },
        unknown: {
          '1': 'could not determine data type of parameter $1',
          '2': 'relation "nowhere" does not exist'
        }
      });
    });

    it('a bare $1 in a select list is text', async () => {
      const answer = await describeOn(server, 'SELECT $1 AS label');
      expect(typesOf(answer)).toEqual({
        state: 'described',
        types: { '1': { type: 'text', base: 'text', category: 'S' } },
        unknown: {}
      });
    });

    it('a write is only prepared: no row changes, and its types come back', async () => {
      const before = await rowsOf(server);
      const answer = await describeOn(
        server,
        [
          'INSERT INTO events (id, at, note) VALUES ($1, $2, $3)',
          'UPDATE events SET note = $3 WHERE id = $1',
          'DELETE FROM events WHERE id = $1',
          'WITH gone AS (DELETE FROM events RETURNING id) SELECT count(*) FROM gone WHERE $4::int > 0'
        ].join(';\n')
      );
      expect(answer.state).toBe('described');
      if (answer.state !== 'described') return;
      expect(Object.keys(answer.types).sort()).toEqual(['1', '2', '3', '4']);
      expect(answer.unknown).toEqual({});
      expect(await rowsOf(server)).toEqual(before);
    });

    it('a second statement after a `;` in one PREPARE cannot run', async () => {
      const before = await rowsOf(server);
      // The parser splits the text, so each statement is prepared alone; a function call is
      // planned at EXECUTE, which never comes.
      const answer = await describeOn(
        server,
        `SELECT pg_catalog.pg_terminate_backend(pg_catalog.pg_backend_pid()) WHERE $1::int > 0;
         DELETE FROM events WHERE id = $1`
      );
      expect(answer.state).toBe('described');
      expect(await rowsOf(server)).toEqual(before);
    });

    it('the answer names the target it read', async () => {
      const answer = await describeOn(server, 'SELECT id FROM events WHERE id = $1');
      expect(answer.target).toMatchObject({ database: FIXTURE_DATABASE, schema: SCHEMA });
      expect(answer.target.revision).toBeGreaterThan(0);
    });

    it('a number over $100 is refused with no PREPARE', async () => {
      const started = Date.now();
      const answer = await describeOn(server, 'SELECT $1::int, $100000::int');
      expect(answer).toMatchObject({
        state: 'described',
        types: {},
        unknown: { '1': 'The statement uses $100000. A statement takes at most 100 parameters.' }
      });
      expect(Date.now() - started).toBeLessThan(2000);
    });

    it('a table another session locks stops the describe in its lock limit', async () => {
      const holder = admin(server);
      await holder.connect();
      try {
        await holder.query('BEGIN');
        await holder.query(`LOCK TABLE ${SCHEMA}.events IN ACCESS EXCLUSIVE MODE`);
        const started = Date.now();
        const answer = await describeOn(
          server,
          [
            'SELECT id FROM events WHERE id = $1',
            'SELECT note FROM events WHERE note = $2',
            'SELECT done FROM events WHERE done = $3'
          ].join(';\n')
        );
        const took = Date.now() - started;
        expect(answer.state).toBe('described');
        if (answer.state !== 'described') return;
        expect(answer.types).toEqual({});
        expect(answer.unknown['1']).toContain('lock timeout');
        expect(answer.unknown['2']).toBe(DESCRIBE_STOPPED_TEXT);
        expect(answer.unknown['3']).toBe(DESCRIBE_STOPPED_TEXT);
        // One lock wait, not three statement limits.
        expect(took).toBeLessThan(DESCRIBE_DEADLINE_MS);
      } finally {
        await holder.query('ROLLBACK').catch(() => {});
        await holder.end();
      }
      // A stopped answer is not kept: with the lock gone, the next describe gives the types.
      const again = await describeOn(server, 'SELECT id FROM events WHERE id = $1');
      expect(again.state === 'described' && again.types['1']?.type).toBe('integer');
    });

    it("an INSERT's RowExclusiveLock ends with the describe's rollback", async () => {
      await describeOn(server, 'INSERT INTO events (id, at) VALUES ($1, $2)');
      const client = admin(server);
      await client.connect();
      try {
        const { rows } = await client.query(
          `SELECT count(*)::int AS held FROM pg_catalog.pg_locks
            WHERE relation = '${SCHEMA}.events'::regclass AND pid <> pg_catalog.pg_backend_pid()`
        );
        expect(rows[0]?.held).toBe(0);
      } finally {
        await client.end();
      }
    });
  });
}

describe.skipIf(!up)('a slow connect', () => {
  it(
    'does not spend the describe deadline: the profile connect timeout bounds it',
    async () => {
      // The connect takes longer than the whole describe deadline and its grace. The profile's
      // connect timeout (30 s) allows it, so the types still come back.
      const proxy = await slowProxy('pg18', DESCRIBE_DEADLINE_MS + 3000);
      try {
        const answer = await describeOn('pg18', 'SELECT id FROM events WHERE id = $1', proxy.port);
        expect(typesOf(answer)).toEqual({
          state: 'described',
          types: { '1': { type: 'integer', base: 'integer', category: 'N' } },
          unknown: {}
        });
      } finally {
        await proxy.close();
      }
    },
    { timeout: 30_000 }
  );
});
