import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import {
  type SqlResult,
  tabularOf,
  WRITE_OUTCOME_UNKNOWN_TEXT
} from '@shared/providers/sql/sqlResult';
import { SSHTunnelService } from '@sidecar/platform/sshTunnelService';
import { connections } from '@sidecar/platform/storage/schema';
import {
  PostgresqlContexts,
  type PostgresqlTarget
} from '@sidecar/providers/postgresql/client/postgresqlContexts';
import { PostgresqlLeases } from '@sidecar/providers/postgresql/client/postgresqlLeases';
import { postgresqlResultSchema } from '@sidecar/providers/postgresql/contract/postgresqlResult';
import {
  type PostgresqlWriteRun,
  PostgresqlWrites,
  RECEIPT_AFTER_COMMIT_TEXT
} from '@sidecar/providers/postgresql/writes/postgresqlWrites';
import {
  ProviderWriteReceiptsModel,
  type ReceiptStep
} from '@sidecar/providers/writes/providerWriteReceiptsModel';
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
import { startCommitDropProxy } from '../../../../../scripts/lib/fixtures/commitDropProxy';

/**
 * The write executor over the fixture, with its commit outcomes. The admin role makes the schema
 * `sd_writes` and drops it after; the writer role runs every case. A fresh admin connection, the
 * observer, proves what the database holds. The receipts are the real model over a test store.
 */

const up = await postgresFixtureUp();
const WRITER = FIXTURE_ROLES.writer;
const SERVERS = ['pg15', 'pg18'] as const;

/** The server of the case that runs: `onEachServer` sets it, `writeRun` and the cases read it. */
let current: 'pg15' | 'pg18' = 'pg18';

/** Every write case runs on both servers: the block runs once per server. */
function onEachServer(body: () => void): void {
  for (const server of SERVERS) {
    describe(server, () => {
      beforeEach(() => {
        current = server;
      });
      body();
    });
  }
}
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

/** What the observer reads: a fresh session, after the run. */
const observe = (server: FixtureServer, sql: string, values: unknown[] = []) =>
  admin(server, async (client) => (await client.query(sql, values)).rows);

const SETUP = `
DROP SCHEMA IF EXISTS sd_writes CASCADE;
CREATE SCHEMA sd_writes;
CREATE TABLE sd_writes.items (id integer PRIMARY KEY, v bigint NOT NULL, note text);
CREATE TABLE sd_writes.big (id integer PRIMARY KEY, v integer NOT NULL);
INSERT INTO sd_writes.big SELECT g, g FROM generate_series(1, 50000) AS g;
CREATE TABLE sd_writes.parent (id integer PRIMARY KEY);
CREATE TABLE sd_writes.child (
  id integer PRIMARY KEY,
  parent_id integer NOT NULL REFERENCES sd_writes.parent (id) DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE sd_writes.slow (id integer PRIMARY KEY);
CREATE FUNCTION sd_writes.wait_at_commit() RETURNS trigger LANGUAGE plpgsql AS
  $$ BEGIN PERFORM pg_sleep(1); RETURN NULL; END $$;
CREATE CONSTRAINT TRIGGER slow_commit AFTER INSERT ON sd_writes.slow
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sd_writes.wait_at_commit();
CREATE TABLE sd_writes.merge_target (id integer PRIMARY KEY, v integer NOT NULL);
CREATE TABLE sd_writes.merge_source (id integer PRIMARY KEY, v integer NOT NULL);
INSERT INTO sd_writes.merge_target VALUES (1, 10), (2, 20);
INSERT INTO sd_writes.merge_source VALUES (1, 11), (3, 33);
GRANT USAGE, CREATE ON SCHEMA sd_writes TO ${WRITER.user};
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA sd_writes TO ${WRITER.user};
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA sd_writes TO ${WRITER.user};
CREATE TABLE sd_writes.locked (id integer PRIMARY KEY);
`;

beforeAll(async () => {
  if (!up) return;
  for (const server of SERVERS) await admin(server, (client) => client.query(SETUP));
});

afterAll(async () => {
  await tunnels.closeAllTunnels();
  if (!up) return;
  for (const server of SERVERS) {
    await admin(server, (client) => client.query('DROP SCHEMA IF EXISTS sd_writes CASCADE'));
  }
});

let store: ReturnType<typeof createTestDatabase>;
let failOn: ReceiptStep | null;
let receipts: ProviderWriteReceiptsModel;
beforeEach(() => {
  store = createTestDatabase('pg-writes');
  const now = new Date();
  store.db
    .insert(connections)
    .values({
      id: 'pg-writes',
      name: 'pg',
      uri: 'mongodb://unused',
      createdAt: now,
      updatedAt: now
    })
    .run();
  failOn = null;
  receipts = new ProviderWriteReceiptsModel(new ProviderWriteReceiptsRepository(store.db), {
    fault: (step) => {
      if (step === failOn) throw new Error(`receipt store failed at ${step}`);
    }
  });
});
afterEach(async () => {
  for (const contexts of made.splice(0)) await contexts.closeAll();
  await Bun.sleep(50);
  await tunnels.closeAllTunnels();
  store.sqlite.close();
  cleanupTestDatabase(store.path);
});

function target(
  server: FixtureServer,
  port: number = FIXTURE_SERVERS[server].port
): PostgresqlTarget {
  return {
    connectionId: `pg-writes-${server}`,
    revision: 1,
    config: {
      version: 1,
      host: fixtureHost(),
      port,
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
}

function writes() {
  const contexts = new PostgresqlContexts(tunnels);
  made.push(contexts);
  return new PostgresqlWrites(new PostgresqlLeases(contexts));
}

let operations = 0;

/** A run with its receipt registered, as the coordinator registers it before acceptance. */
function writeRun(
  text: string,
  over: Partial<PostgresqlWriteRun> & { server?: FixtureServer; port?: number } = {}
): PostgresqlWriteRun {
  const { server = current, port, ...rest } = over;
  const operationId = `op-writes-${++operations}`;
  receipts.register({
    operationId,
    connectionId: 'pg-writes',
    providerId: 'postgresql',
    requestDigest: 'digest',
    submittedDigest: 'digest',
    modifiedByUser: false,
    requesterId: 'user',
    targetConnectionId: 'pg-writes',
    configRevision: 1,
    targetDatabase: FIXTURE_DATABASE,
    sourceTabId: null,
    origin: 'user'
  });
  return {
    operationId,
    requestDigest: 'digest',
    target: target(server, port),
    database: FIXTURE_DATABASE,
    schema: 'sd_writes',
    text,
    statementClass: 'dml',
    command: text.trim().split(/\s+/)[0]!.toUpperCase(),
    resultLimit: 1000,
    deadlineAt: Date.now() + 60_000,
    signal: new AbortController().signal,
    receipt: {
      markExecuting: () => receipts.markExecuting(operationId),
      markCommitPending: () => receipts.markCommitPending(operationId),
      settle: (outcome, facts) => receipts.settle(operationId, outcome, facts)
    },
    ...rest
  };
}

const phaseOf = (run: PostgresqlWriteRun) => receipts.get(run.operationId)?.phase;

function valid(result: SqlResult): SqlResult {
  const parsed = postgresqlResultSchema.safeParse(result);
  if (!parsed.success) throw new Error(JSON.stringify(parsed.error.issues));
  return result;
}

describe.skipIf(!up)('a write commits once, with its output', () => {
  for (const server of SERVERS) {
    it(`${server}: INSERT, UPDATE RETURNING, zero-row DELETE RETURNING, and DDL`, async () => {
      const w = writes();
      const key = server === 'pg15' ? 100 : 200;
      const insert = writeRun(
        `INSERT INTO items (id, v, note) VALUES (${key}, 1, 'a'), (${key + 1}, 2, NULL)`,
        { server }
      );
      const inserted = valid(await w.run(insert));
      expect(inserted).toMatchObject({
        status: 'success',
        statementClass: 'dml',
        command: 'INSERT',
        writeOutcome: 'committed',
        affectedRows: '2',
        payload: { kind: 'command', command: 'INSERT', affectedRows: '2' }
      });
      expect(inserted.commitAcknowledgedAt).toBeString();
      expect(receipts.get(insert.operationId)).toMatchObject({
        phase: 'committed',
        command: 'INSERT',
        affectedRows: '2'
      });

      const update = writeRun(
        `UPDATE items SET v = v + 1000000000000000 WHERE id >= ${key} RETURNING id, v * 10 AS big, note`,
        { server }
      );
      const updated = valid(await w.run(update));
      expect(updated).toMatchObject({ command: 'UPDATE', affectedRows: '2' });
      // Exact values: a bigint past 2^53 keeps every digit; NULL stays NULL.
      expect(tabularOf(updated)?.rows).toEqual([
        [String(key), '10000000000000010', 'a'],
        [String(key + 1), '10000000000000020', null]
      ]);
      expect(tabularOf(updated)?.columns.map((c) => c.typeName)).toEqual(['int4', 'int8', 'text']);

      const none = writeRun(`DELETE FROM items WHERE id = -1 RETURNING id, note`, { server });
      const empty = valid(await w.run(none));
      expect(empty).toMatchObject({ affectedRows: '0', writeOutcome: 'committed' });
      // Zero-row RETURNING keeps its columns.
      expect(tabularOf(empty)?.columns.map((c) => c.name)).toEqual(['id', 'note']);
      expect(tabularOf(empty)?.rows).toEqual([]);

      const ddl = writeRun(`CREATE TABLE made_${server} (x integer)`, {
        server,
        statementClass: 'ddl'
      });
      expect(valid(await w.run(ddl))).toMatchObject({
        statementClass: 'ddl',
        command: 'CREATE',
        affectedRows: null,
        payload: { kind: 'command', command: 'CREATE', affectedRows: null }
      });
      expect(
        await observe(server, 'SELECT to_regclass($1) AS t', [`sd_writes.made_${server}`])
      ).toEqual([{ t: `sd_writes.made_${server}` }]);
      expect(
        await observe(server, 'SELECT count(*)::int AS n FROM sd_writes.items WHERE id >= $1', [
          key
        ])
      ).toEqual([{ n: 2 }]);
    });
  }

  onEachServer(() => {
    it('a 50,000-row UPDATE with a 1,000-row cap changes every row and keeps 1,000', async () => {
      const run = writeRun('UPDATE big SET v = v + 1 RETURNING id, v', { resultLimit: 1000 });
      const result = valid(await writes().run(run));
      expect(result).toMatchObject({ affectedRows: '50000', writeOutcome: 'committed' });
      const table = tabularOf(result)!;
      expect(table.rows).toHaveLength(1000);
      // Limited, and still no rerun: a repeat would be another write.
      expect(table.completeness).toMatchObject({
        rowsComplete: false,
        reason: 'row-limit',
        rerunRequired: false
      });
      expect(
        await observe(current, 'SELECT count(*)::int AS n FROM sd_writes.big WHERE v = id + 1')
      ).toEqual([{ n: 50000 }]);
    });

    it('a SELECT with a data-modifying CTE commits, and its count stays unknown', async () => {
      // The rows the first case wrote on this server: 100 on 15, 200 on 18.
      const key = current === 'pg15' ? 100 : 200;
      const run = writeRun(
        `WITH d AS (UPDATE items SET note = 'cte' WHERE id IN (${key}, ${key + 1}) RETURNING id) SELECT count(*) AS n FROM d`,
        { command: 'SELECT' }
      );
      const result = valid(await writes().run(run));
      expect(result).toMatchObject({
        command: 'SELECT',
        affectedRows: null,
        countUnavailable: true,
        writeOutcome: 'committed'
      });
      expect(tabularOf(result)?.rows).toEqual([['2']]);
      expect(
        await observe(current, "SELECT count(*)::int AS n FROM sd_writes.items WHERE note = 'cte'")
      ).toEqual([{ n: 2 }]);
    });
  });

  onEachServer(() => {
    it('UPDATE and DELETE with no RETURNING, and INSERT ON CONFLICT, give their counts', async () => {
      const insert = writeRun('INSERT INTO items (id, v) VALUES (800, 1), (801, 2), (802, 3)');
      expect(valid(await writes().run(insert))).toMatchObject({ affectedRows: '3' });
      const update = writeRun('UPDATE items SET v = v + 1 WHERE id IN (800, 801)');
      expect(valid(await writes().run(update))).toMatchObject({
        command: 'UPDATE',
        affectedRows: '2',
        writeOutcome: 'committed',
        payload: { kind: 'command', command: 'UPDATE', affectedRows: '2' }
      });
      // ON CONFLICT: the top-level count is the rows inserted or updated, not the rows sent.
      const upsert = writeRun(
        'INSERT INTO items (id, v) VALUES (802, 9), (803, 4) ON CONFLICT (id) DO UPDATE SET v = excluded.v'
      );
      expect(valid(await writes().run(upsert))).toMatchObject({ affectedRows: '2' });
      const skip = writeRun('INSERT INTO items (id, v) VALUES (800, 0) ON CONFLICT DO NOTHING');
      expect(valid(await writes().run(skip))).toMatchObject({ affectedRows: '0' });
      const remove = writeRun('DELETE FROM items WHERE id IN (800, 801, 802, 803)');
      expect(valid(await writes().run(remove))).toMatchObject({
        command: 'DELETE',
        affectedRows: '4',
        writeOutcome: 'committed'
      });
      expect(
        await observe(current, 'SELECT count(*)::int AS n FROM sd_writes.items WHERE id >= 800')
      ).toEqual([{ n: 0 }]);
    });

    it('a RETURNING cell over the value budget is cut, and the write still commits', async () => {
      const run = writeRun(
        "INSERT INTO items (id, v, note) VALUES (820, 1, repeat('x', 2097152)) RETURNING id, note"
      );
      const result = valid(await writes().run(run));
      expect(result).toMatchObject({ affectedRows: '1', writeOutcome: 'committed' });
      const table = tabularOf(result)!;
      expect(table.rows[0]?.[0]).toBe('820');
      expect(table.rows[0]?.[1]).toMatchObject({ kind: 'truncated', originalBytes: 2097152 });
      expect(table.completeness).toMatchObject({ valuesComplete: false, rerunRequired: false });
      expect(
        await observe(current, 'SELECT length(note) AS n FROM sd_writes.items WHERE id = 820')
      ).toEqual([{ n: 2097152 }]);
    });

    it('the allowed DDL forms commit through the write path', async () => {
      const ddl = (text: string) => writeRun(text, { statementClass: 'ddl' });
      const forms = [
        'CREATE TABLE ddl_forms (id integer PRIMARY KEY, a text)',
        'ALTER TABLE ddl_forms ADD COLUMN b integer',
        'ALTER TABLE ddl_forms RENAME COLUMN a TO c',
        'CREATE INDEX ddl_forms_b ON ddl_forms (b)',
        "COMMENT ON TABLE ddl_forms IS 'made by the DDL case'",
        'ALTER TABLE ddl_forms RENAME TO ddl_forms_renamed'
      ];
      for (const text of forms) {
        const run = ddl(text);
        expect(valid(await writes().run(run))).toMatchObject({
          status: 'success',
          writeOutcome: 'committed'
        });
        expect(phaseOf(run)).toBe('committed');
      }
      expect(
        await observe(
          current,
          "SELECT string_agg(attname, ',' ORDER BY attnum) AS cols FROM pg_attribute WHERE attrelid = 'sd_writes.ddl_forms_renamed'::regclass AND attnum > 0"
        )
      ).toEqual([{ cols: 'id,c,b' }]);
    });
  });

  it('MERGE gives the top-level count; MERGE RETURNING passes the gate on 18 only', async () => {
    const gate = (version: number) =>
      version < 170000 ? 'MERGE RETURNING needs PostgreSQL 17.' : null;
    for (const server of SERVERS) {
      const merge = writeRun(
        'MERGE INTO merge_target t USING merge_source s ON t.id = s.id WHEN MATCHED THEN UPDATE SET v = s.v WHEN NOT MATCHED THEN INSERT VALUES (s.id, s.v)',
        { server }
      );
      expect(valid(await writes().run(merge))).toMatchObject({
        command: 'MERGE',
        affectedRows: '2'
      });
      const returning = writeRun(
        'MERGE INTO merge_target t USING merge_source s ON t.id = s.id WHEN MATCHED THEN UPDATE SET v = s.v + 1 RETURNING t.id',
        { server, versionGate: gate }
      );
      const result = valid(await writes().run(returning));
      if (server === 'pg15') {
        expect(result).toMatchObject({
          status: 'error',
          writeOutcome: 'not-dispatched',
          error: { code: 'STATEMENT_NOT_SUPPORTED' }
        });
        expect(phaseOf(returning)).toBe('not-dispatched');
      } else {
        expect(result).toMatchObject({ status: 'success', affectedRows: '2' });
      }
    }
  });
});

describe.skipIf(!up)('a write that fails or stops rolls back', () => {
  onEachServer(() => {
    it('a syntax, a permission and a type error each roll back, with their SQLSTATE', async () => {
      const cases: Array<[string, string]> = [
        ['UPDATE items SET v = WHERE id = 1', '42601'],
        ['INSERT INTO locked (id) VALUES (1)', '42501'],
        ["INSERT INTO items (id, v) VALUES (310, 'not a number')", '22P02']
      ];
      for (const [text, sqlState] of cases) {
        const run = writeRun(text);
        expect(valid(await writes().run(run))).toMatchObject({
          status: 'error',
          writeOutcome: 'rolled-back',
          error: { sqlState, retryable: false }
        });
        expect(phaseOf(run)).toBe('rolled-back');
      }
      expect(await observe(current, 'SELECT count(*)::int AS n FROM sd_writes.locked')).toEqual([
        { n: 0 }
      ]);
    });

    it('a constraint error rolls back; a deferred foreign key fails at COMMIT and rolls back', async () => {
      const duplicate = writeRun('INSERT INTO items (id, v) VALUES (300, 1), (300, 2)');
      expect(valid(await writes().run(duplicate))).toMatchObject({
        status: 'error',
        writeOutcome: 'rolled-back',
        error: { sqlState: '23505', retryable: false }
      });
      expect(phaseOf(duplicate)).toBe('rolled-back');
      const orphan = writeRun('INSERT INTO child (id, parent_id) VALUES (1, 999)');
      expect(valid(await writes().run(orphan))).toMatchObject({
        status: 'error',
        writeOutcome: 'rolled-back',
        error: { sqlState: '23503' }
      });
      expect(phaseOf(orphan)).toBe('rolled-back');
      expect(await observe(current, 'SELECT count(*)::int AS n FROM sd_writes.child')).toEqual([
        { n: 0 }
      ]);
      expect(
        await observe(current, 'SELECT count(*)::int AS n FROM sd_writes.items WHERE id = 300')
      ).toEqual([{ n: 0 }]);
    });

    it('a stop before dispatch sends nothing; a stop during the statement rolls back', async () => {
      const before = new AbortController();
      before.abort();
      const early = writeRun('INSERT INTO items (id, v) VALUES (400, 1)', {
        signal: before.signal
      });
      expect(valid(await writes().run(early))).toMatchObject({
        status: 'cancelled',
        writeOutcome: 'not-dispatched',
        cancellation: { confirmation: 'not-dispatched' }
      });
      expect(phaseOf(early)).toBe('not-dispatched');

      const stop = new AbortController();
      const during = writeRun(
        'INSERT INTO items (id, v) SELECT 401, 1 FROM (SELECT pg_sleep(5)) AS s',
        { signal: stop.signal }
      );
      const running = writes().run(during);
      await Bun.sleep(500);
      stop.abort();
      expect(valid(await running)).toMatchObject({
        status: 'cancelled',
        writeOutcome: 'rolled-back',
        cancellation: { confirmation: 'server-confirmed' }
      });
      expect(phaseOf(during)).toBe('rolled-back');
      expect(
        await observe(
          current,
          'SELECT count(*)::int AS n FROM sd_writes.items WHERE id IN (400, 401)'
        )
      ).toEqual([{ n: 0 }]);
    });

    it('a failed final recheck rolls back before COMMIT', async () => {
      const run = writeRun('INSERT INTO items (id, v) VALUES (402, 1)', {
        beforeCommit: () => 'Write protection was turned on for this connection.'
      });
      expect(valid(await writes().run(run))).toMatchObject({
        status: 'error',
        writeOutcome: 'rolled-back',
        error: {
          code: 'WRITE_NOT_COMMITTED',
          message: 'Write protection was turned on for this connection.'
        }
      });
      expect(phaseOf(run)).toBe('rolled-back');
      expect(
        await observe(current, 'SELECT count(*)::int AS n FROM sd_writes.items WHERE id = 402')
      ).toEqual([{ n: 0 }]);
    });

    it('the time limit before COMMIT rolls back, and is not retryable', async () => {
      const run = writeRun(
        'INSERT INTO items (id, v) SELECT 403, 1 FROM (SELECT pg_sleep(3)) AS s',
        {
          deadlineAt: Date.now() + 700
        }
      );
      const result = valid(await writes().run(run));
      expect(result).toMatchObject({
        status: 'error',
        writeOutcome: 'rolled-back',
        error: { retryable: false }
      });
      expect(['QUERY_TIMEOUT', 'QUERY_CANCELLED']).toContain(result.error!.code);
      expect(
        await observe(current, 'SELECT count(*)::int AS n FROM sd_writes.items WHERE id = 403')
      ).toEqual([{ n: 0 }]);
    });

    it('advisory locks a write took are released in the run, also when it fails', async () => {
      const ok = writeRun(
        'WITH l AS (SELECT pg_advisory_lock(424242)) INSERT INTO items (id, v) SELECT 404, 1 FROM l'
      );
      expect(valid(await writes().run(ok))).toMatchObject({ writeOutcome: 'committed' });
      const failing = writeRun(
        'WITH l AS (SELECT pg_advisory_lock(424243)) INSERT INTO items (id, v) SELECT 404, 1 FROM l'
      );
      expect(valid(await writes().run(failing))).toMatchObject({ writeOutcome: 'rolled-back' });
      expect(
        await observe(
          current,
          "SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND objid IN (424242, 424243)"
        )
      ).toEqual([{ n: 0 }]);
    });
  });
});

describe.skipIf(!up)('the commit boundary', () => {
  onEachServer(() => {
    it('a stop after COMMIT went out sends no cancel: the write stays committed', async () => {
      const stop = new AbortController();
      const run = writeRun('INSERT INTO slow (id) VALUES (1)', { signal: stop.signal });
      // The stop comes the moment the commit intent is written: COMMIT is about to go out, and a
      // deferred trigger keeps it running for a second.
      const pending = run.receipt.markCommitPending;
      run.receipt.markCommitPending = () => {
        const ok = pending();
        setTimeout(() => stop.abort(), 100);
        return ok;
      };
      const result = valid(await writes().run(run));
      expect(result).toMatchObject({ status: 'success', writeOutcome: 'committed' });
      expect(phaseOf(run)).toBe('committed');
      expect(await observe(current, 'SELECT count(*)::int AS n FROM sd_writes.slow')).toEqual([
        { n: 1 }
      ]);
    });

    it('a lost COMMIT reply is unknown; the observer proves the commit; nothing retries', async () => {
      const proxy = await startCommitDropProxy({
        host: fixtureHost(),
        port: FIXTURE_SERVERS[current].port
      });
      try {
        const run = writeRun('INSERT INTO items (id, v) VALUES (500, 1)', { port: proxy.port });
        const result = valid(await writes().run(run));
        expect(proxy.dropped()).toBe(true);
        expect(result).toMatchObject({
          status: 'unknown',
          writeOutcome: 'unknown',
          error: {
            code: 'WRITE_OUTCOME_UNKNOWN',
            message: WRITE_OUTCOME_UNKNOWN_TEXT,
            retryable: false
          }
        });
        expect(result.payload).toBeUndefined();
        expect(phaseOf(run)).toBe('unknown');
        // The database did commit; the app says it does not know, and runs nothing again.
        expect(
          await observe(current, 'SELECT count(*)::int AS n FROM sd_writes.items WHERE id = 500')
        ).toEqual([{ n: 1 }]);
      } finally {
        await proxy.close();
      }
    });

    it('a receipt that cannot be written before COMMIT stops the write', async () => {
      failOn = 'executing';
      const early = writeRun('INSERT INTO items (id, v) VALUES (600, 1)');
      expect(valid(await writes().run(early))).toMatchObject({
        status: 'error',
        writeOutcome: 'not-dispatched',
        error: { code: 'WRITE_NOT_RECORDED' }
      });
      failOn = 'commit-pending';
      const late = writeRun('INSERT INTO items (id, v) VALUES (601, 1)');
      expect(valid(await writes().run(late))).toMatchObject({
        status: 'error',
        writeOutcome: 'rolled-back',
        error: { code: 'WRITE_NOT_RECORDED' }
      });
      expect(phaseOf(late)).toBe('rolled-back');
      expect(
        await observe(
          current,
          'SELECT count(*)::int AS n FROM sd_writes.items WHERE id IN (600, 601)'
        )
      ).toEqual([{ n: 0 }]);
    });

    it('a receipt that cannot be written after COMMIT keeps the committed outcome, with a notice', async () => {
      failOn = 'settle';
      const run = writeRun('INSERT INTO items (id, v) VALUES (602, 1)');
      const result = valid(await writes().run(run));
      expect(result).toMatchObject({ status: 'success', writeOutcome: 'committed' });
      expect(result.notices).toContainEqual({
        severity: 'WARNING',
        message: RECEIPT_AFTER_COMMIT_TEXT
      });
      expect(
        await observe(current, 'SELECT count(*)::int AS n FROM sd_writes.items WHERE id = 602')
      ).toEqual([{ n: 1 }]);
    });
  });
});

describe.skipIf(!up)('through the pooler', () => {
  it('a write commits once through PgBouncer in transaction mode', async () => {
    const run = writeRun('INSERT INTO items (id, v) VALUES (700, 7) RETURNING v', {
      server: 'pgbouncer'
    });
    const result = valid(await writes().run(run));
    expect(result).toMatchObject({ writeOutcome: 'committed', affectedRows: '1' });
    expect(tabularOf(result)?.rows).toEqual([['7']]);
    expect(
      await observe('pg18', 'SELECT count(*)::int AS n FROM sd_writes.items WHERE id = 700')
    ).toEqual([{ n: 1 }]);
  });
});
