import { afterAll, describe, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import {
  identityTypes,
  openCursor,
  runWriteCollector
} from '@sidecar/providers/postgresql/client/postgresqlDriver';
import {
  beginRunSession,
  cancelRun,
  runLabelOf
} from '@sidecar/providers/postgresql/run/postgresqlRunIdentity';
import { rejection } from '@tests/helpers/rejection';
import {
  type FixtureRole,
  fixtureConfig,
  postgresFixtureUp,
  waitUntilActive
} from '@tests/helpers/servers/postgresFixture';
import pg from 'pg';
import Cursor from 'pg-cursor';
import { startCommitDropProxy } from '../../../../../scripts/lib/fixtures/commitDropProxy';

/**
 * The driver contract on PostgreSQL 15 and 18. Each case that writes runs in a transaction it
 * rolls back, or writes its own `commit_log` key, so a rerun finds the seed as it was.
 */

const up = await postgresFixtureUp();
const clients: pg.Client[] = [];
/**
 * The `error` events a client got with no query to give them to. `pg` emits one for an
 * ErrorResponse that arrives when no query is active, and with no listener the process dies (CI run
 * 39600663029, attempt 1). The listener keeps the run alive, and the cancel case fails with the
 * event's text, which names the path.
 */
const strayErrors = new Map<pg.Client, string[]>();

async function connect(server: 'pg15' | 'pg18', role: FixtureRole = 'admin'): Promise<pg.Client> {
  const client = new pg.Client(fixtureConfig(server, role));
  const stray: string[] = [];
  strayErrors.set(client, stray);
  client.on('error', (error) => {
    const code = (error as { code?: string }).code ?? '';
    stray.push(`${server} ${role}: ${code} ${error.message}`);
  });
  clients.push(client);
  await client.connect();
  return client;
}

afterAll(async () => {
  await Promise.all(clients.map((client) => client.end().catch(() => {})));
});

/** Every value with the run's formats: the server text, exact. */
const EXACT_SQL = `SELECT
  9223372036854775807::int8 AS int8_max,
  (-9223372036854775808)::int8 AS int8_min,
  12345678901234567890.123456789012345678::numeric AS numeric_38,
  'NaN'::numeric AS numeric_nan,
  'Infinity'::numeric AS numeric_inf,
  '-Infinity'::float8 AS float8_ninf,
  0.1::float8 AS float8_tenth,
  '{"id": 12345678901234567890123, "f": 1.10}'::json AS json_big,
  '{"id": 12345678901234567890123, "f": 1.10}'::jsonb AS jsonb_big,
  '\\xdeadbeef00'::bytea AS bytea_hex,
  ARRAY[1, NULL, 3]::int8[] AS int8_arr,
  ARRAY[['a', NULL], ['NULL', 'x,y']]::text[] AS text_arr_2d,
  'infinity'::timestamptz AS tstz_inf,
  '-infinity'::timestamp AS ts_ninf,
  '0044-03-15 BC'::date AS bc_date,
  '2024-02-29 07:04:56.123456+00'::timestamptz AS tstz_micro,
  '1 year 2 mons 3 days 04:05:06.789'::interval AS iv,
  ''::text AS empty_text,
  NULL::text AS null_text,
  'null'::text AS null_word,
  true AS bool_t,
  'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'::uuid AS uuid`;

const EXACT_VALUES = [
  '9223372036854775807',
  '-9223372036854775808',
  '12345678901234567890.123456789012345678',
  'NaN',
  'Infinity',
  '-Infinity',
  '0.1',
  '{"id": 12345678901234567890123, "f": 1.10}',
  '{"f": 1.10, "id": 12345678901234567890123}',
  '\\xdeadbeef00',
  '{1,NULL,3}',
  '{{a,NULL},{"NULL","x,y"}}',
  'infinity',
  '-infinity',
  '0044-03-15 BC',
  '2024-02-29 07:04:56.123456+00',
  'P1Y2M3DT4H5M6.789S',
  '',
  null,
  'null',
  't',
  'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'
];

for (const server of ['pg15', 'pg18'] as const) {
  describe.skipIf(!up)(`the driver contract on ${server}`, () => {
    it('duplicate names keep their order and values; zero rows keep the fields', async () => {
      const client = await connect(server);
      const cursor = openCursor(
        client,
        `SELECT 1::int8 AS a, 'x'::text AS a, NULL::int4 AS "A", 2 AS a`
      );
      const first = await cursor.readBatch(10);
      expect(first.fields.map((field) => [field.name, field.dataTypeID])).toEqual([
        ['a', 20],
        ['a', 25],
        ['A', 23],
        ['a', 23]
      ]);
      expect(first.rows).toEqual([['1', 'x', null, '2']]);
      // After the end, the driver passes no result, and the adapter keeps the fields.
      const second = await cursor.readBatch(10);
      expect(second.rows).toEqual([]);
      expect(second.fields.map((field) => field.name)).toEqual(['a', 'a', 'A', 'a']);
      await cursor.close();

      const empty = openCursor(client, `SELECT 1::int8 AS id, 'x'::text AS a, 2 AS a WHERE false`);
      const none = await empty.readBatch(10);
      expect(none.rows).toEqual([]);
      expect(none.fields.map((field) => `${field.name}:${field.dataTypeID}`)).toEqual([
        'id:20',
        'a:25',
        'a:23'
      ]);
      await empty.close();
    });

    it('pins the pg-cursor behavior the adapter relies on', async () => {
      const client = await connect(server);
      const cursor = client.query(new Cursor('SELECT 1 AS a', [], { rowMode: 'array' }));
      const read = () =>
        new Promise<{ rows: unknown[]; hasResult: boolean }>((resolve, reject) =>
          cursor.read(5, (error, rows, result) =>
            error ? reject(error) : resolve({ rows, hasResult: result !== undefined })
          )
        );
      expect(await read()).toEqual({ rows: [[1]], hasResult: true });
      expect(await read()).toEqual({ rows: [], hasResult: false });
      await cursor.close();
      // The promise form answers rows only.
      const promised = client.query(
        new Cursor('SELECT 1 AS a WHERE false', [], { rowMode: 'array' })
      );
      expect(await promised.read(5)).toEqual([]);
      await promised.close();
    });

    it('every value arrives as the exact server text with the run formats', async () => {
      const client = await connect(server);
      await client.query('BEGIN');
      await beginRunSession(client, runLabelOf(`exact-${server}`));
      const cursor = openCursor(client, EXACT_SQL);
      const { rows, fields } = await cursor.readBatch(5);
      await cursor.close();
      await client.query('ROLLBACK');
      expect(fields).toHaveLength(EXACT_VALUES.length);
      expect(rows).toEqual([EXACT_VALUES]);
      // The control: the default parsers convert, and lose digits.
      const plain = await client.query(
        `SELECT '{"id": 12345678901234567890123}'::json AS j, 0.1::float8 AS f`
      );
      expect(plain.rows[0]).toEqual({ j: { id: 1.2345678901234568e22 }, f: 0.1 });
      // The identity parsers are per query: the client's own parsers did not change.
      expect(identityTypes.getTypeParser(20)('9223372036854775807')).toBe('9223372036854775807');
      expect((await client.query('SELECT 1::int8 AS n')).rows[0]).toEqual({ n: '1' });
    });

    it('reads a large result in batches, closes early, and runs the next query', async () => {
      const client = await connect(server);
      const observer = await connect(server);
      const pid = (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!
        .pid;
      // A set-returning function in the select list streams its rows (no materialized result),
      // so a close that read to the end would take minutes.
      const cursor = openCursor(client, 'SELECT generate_series(1, 1000000000) AS g');
      let read = 0;
      for (let batch = 0; batch < 5; batch++) read += (await cursor.readBatch(1000)).rows.length;
      expect(read).toBe(5000);
      const during = await observer.query(
        `SELECT backend_xid IS NULL AS no_xid, xact_start IS NOT NULL AS in_xact
           FROM pg_stat_activity WHERE pid = $1`,
        [pid]
      );
      expect(during.rows[0]).toEqual({ in_xact: true, no_xid: true });
      const started = performance.now();
      await cursor.close();
      expect(performance.now() - started).toBeLessThan(1000);
      const after = await observer.query(
        'SELECT state, xact_start IS NOT NULL AS in_xact FROM pg_stat_activity WHERE pid = $1',
        [pid]
      );
      expect(after.rows[0]).toEqual({ state: 'idle', in_xact: false });
      expect((await client.query('SELECT 42 AS n')).rows[0]).toEqual({ n: 42 });
    });

    it('a batch is a whole number of rows from 1', async () => {
      const client = await connect(server);
      const cursor = openCursor(client, 'SELECT 1 AS n');
      for (const count of [0, -1, 1.5, Number.NaN]) {
        const error = await rejection(cursor.readBatch(count));
        expect(error).toBeInstanceOf(RangeError);
      }
      expect((await cursor.readBatch(1)).rows).toEqual([['1']]);
      await cursor.close();
    });

    it('a cancelled read ends the cursor; close settles and the run rolls back', async () => {
      const client = await connect(server);
      const control = await connect(server);
      await client.query('BEGIN');
      const identity = await beginRunSession(client, runLabelOf(`cursor-${server}`));
      const cursor = openCursor(client, 'SELECT pg_sleep(30)');
      const read = cursor.readBatch(10);
      // The handler is on the read from its start: the 57014 can reach it before `cancelRun`
      // answers, and a rejection with no handler yet fails the case as unhandled (seen on pg15, at
      // 13 ms).
      const settled = rejection<pg.DatabaseError>(read);
      await waitUntilActive(control, identity.pid);
      expect(await cancelRun(control, identity)).toBe('signal-sent');
      // A bounded wait: when the 57014 goes to a stray event, the read never settles, and the
      // case fails here with the event's text, not at the test timeout.
      const error = await Promise.race([
        settled,
        Bun.sleep(5000).then(() => {
          const stray = [...strayErrors.get(client)!, ...strayErrors.get(control)!];
          throw new Error(`The read did not settle within 5 s. Stray events: ${stray.join('; ')}`);
        })
      ]);
      expect(error.code).toBe('57014');
      await Bun.sleep(50);
      const started = performance.now();
      await cursor.close();
      expect(performance.now() - started).toBeLessThan(1000);
      // A later read answers the same error; it never reaches the server.
      expect(await rejection<pg.DatabaseError>(cursor.readBatch(10))).toBe(error);
      expect((await client.query('ROLLBACK')).command).toBe('ROLLBACK');
      expect((await client.query('SELECT 1 AS n')).rows[0]).toEqual({ n: 1 });
      // The cancel's 57014 reached the read, and no client got it as a stray event.
      expect([...strayErrors.get(client)!, ...strayErrors.get(control)!]).toEqual([]);
    });

    it('fields name their table and column', async () => {
      const client = await connect(server);
      const cursor = openCursor(client, 'SELECT v, id, 1 AS lit FROM write_target LIMIT 1');
      const { fields } = await cursor.readBatch(1);
      await cursor.close();
      const oid = Number(
        (await client.query(`SELECT 'write_target'::regclass::oid AS oid`)).rows[0].oid
      );
      expect(fields.map((field) => [field.name, field.tableID, field.columnID])).toEqual([
        ['v', oid, 2],
        ['id', oid, 1],
        ['lit', 0, 0]
      ]);
    });

    it('keeps 1,000 of 50,000 returned rows, and pg keeps none', async () => {
      const client = await connect(server, 'writer');
      await client.query('BEGIN');
      const update = await runWriteCollector(
        client,
        'UPDATE write_target SET v = v + 1 RETURNING id, v, pad',
        [],
        1000
      );
      expect({
        ...update,
        rows: update.rows.length,
        fields: update.fields.map((f) => f.name)
      }).toEqual({
        command: 'UPDATE',
        rowCount: 50000,
        fields: ['id', 'v', 'pad'],
        rows: 1000,
        returnedRows: 50000,
        driverRows: 0
      });
      expect(update.rows[0]![0]).toBe('1');
      const zero = await runWriteCollector(
        client,
        'UPDATE write_target SET v = v WHERE false RETURNING id, v',
        [],
        10
      );
      expect({ ...zero, fields: zero.fields.map((f) => f.name) }).toEqual({
        command: 'UPDATE',
        rowCount: 0,
        fields: ['id', 'v'],
        rows: [],
        returnedRows: 0,
        driverRows: 0
      });
      const plain = await runWriteCollector(
        client,
        'UPDATE write_target SET v = v WHERE id <= $1',
        [10],
        10
      );
      expect([plain.command, plain.rowCount, plain.fields, plain.returnedRows]).toEqual([
        'UPDATE',
        10,
        [],
        0
      ]);
      const inserted = await runWriteCollector(
        client,
        'INSERT INTO write_target SELECT id + 100000, v, pad FROM write_target RETURNING id',
        [],
        100
      );
      expect([
        inserted.command,
        inserted.rowCount,
        inserted.rows.length,
        inserted.returnedRows
      ]).toEqual(['INSERT', 50000, 100, 50000]);
      const deleted = await runWriteCollector(
        client,
        'DELETE FROM write_target WHERE id > 100000 RETURNING id',
        [],
        100
      );
      expect([deleted.command, deleted.rowCount, deleted.rows.length, deleted.driverRows]).toEqual([
        'DELETE',
        50000,
        100,
        0
      ]);
      // A data-modifying CTE: the tag is the outer SELECT's; the UPDATE's count is not reported.
      const cte = await runWriteCollector(
        client,
        'WITH u AS (UPDATE write_target SET v = v WHERE id <= 3 RETURNING id) SELECT count(*) FROM u',
        [],
        10
      );
      expect([cte.command, cte.rowCount, cte.rows]).toEqual(['SELECT', 1, [['3']]]);
      await client.query('ROLLBACK');
    });

    it('the collector refuses a text with two statements, and nothing runs', async () => {
      const client = await connect(server, 'writer');
      await client.query('BEGIN');
      const error = await rejection<pg.DatabaseError>(
        runWriteCollector(
          client,
          'UPDATE write_target SET v = v + 1 WHERE id = 1; DELETE FROM write_target',
          [],
          10
        )
      );
      expect(error.code).toBe('42601');
      await client.query('ROLLBACK');
      expect((await client.query('SELECT count(*)::int AS n FROM write_target')).rows[0]).toEqual({
        n: 50000
      });
    });

    it('a write that fails rejects the collector, and the client rolls back', async () => {
      const client = await connect(server, 'writer');
      await client.query('BEGIN');
      const error = await rejection<pg.DatabaseError>(
        runWriteCollector(client, 'UPDATE write_target SET v = v / 0 RETURNING id', [], 10)
      );
      expect(error.code).toBe('22012');
      await client.query('ROLLBACK');
      expect((await client.query('SELECT 1 AS n')).rows[0]).toEqual({ n: 1 });
    });

    it('commits, rolls back, and answers ROLLBACK to the COMMIT of a failed transaction', async () => {
      const client = await connect(server, 'writer');
      const observer = await connect(server, 'reader');
      const committed = `commit-${server}-${randomUUID()}`;
      await client.query('BEGIN');
      await client.query('INSERT INTO commit_log (id) VALUES ($1)', [committed]);
      expect((await client.query('COMMIT')).command).toBe('COMMIT');
      expect(
        (await observer.query('SELECT 1 FROM commit_log WHERE id = $1', [committed])).rowCount
      ).toBe(1);

      const rolled = `rollback-${server}-${randomUUID()}`;
      await client.query('BEGIN');
      await client.query('INSERT INTO commit_log (id) VALUES ($1)', [rolled]);
      await client.query('ROLLBACK');
      expect(
        (await observer.query('SELECT 1 FROM commit_log WHERE id = $1', [rolled])).rowCount
      ).toBe(0);

      await client.query('BEGIN');
      const duplicate = await rejection<pg.DatabaseError>(
        client.query('INSERT INTO commit_log (id) VALUES ($1)', [committed])
      );
      expect(duplicate.code).toBe('23505');
      // The server answers the COMMIT of a failed transaction with the tag ROLLBACK, not an error.
      expect((await client.query('COMMIT')).command).toBe('ROLLBACK');
    });

    it('commits an UPDATE, a MERGE and a DELETE, each seen by another session', async () => {
      const client = await connect(server, 'writer');
      const observer = await connect(server, 'reader');
      const key = `verbs-${server}-${randomUUID()}`;
      const seen = async () =>
        (
          await observer.query(`SELECT to_char(at, 'YYYY') AS year FROM commit_log WHERE id = $1`, [
            key
          ])
        ).rows;
      await client.query('INSERT INTO commit_log (id) VALUES ($1)', [key]);
      const steps: [string, string, unknown[]][] = [
        ['UPDATE', `UPDATE commit_log SET at = '2001-01-01' WHERE id = $1`, [{ year: '2001' }]],
        [
          'MERGE',
          `MERGE INTO commit_log t USING (SELECT $1::text AS id) s ON t.id = s.id
             WHEN MATCHED THEN UPDATE SET at = '2002-01-01'`,
          [{ year: '2002' }]
        ],
        ['DELETE', 'DELETE FROM commit_log WHERE id = $1', []]
      ];
      for (const [verb, sql, after] of steps) {
        await client.query('BEGIN');
        const result = await runWriteCollector(client, sql, [key], 10);
        expect([verb, result.command, result.rowCount]).toEqual([verb, verb, 1]);
        expect((await client.query('COMMIT')).command).toBe('COMMIT');
        expect({ verb, rows: await seen() }).toEqual({ verb, rows: after });
      }
    });

    it('a deferred constraint fails at COMMIT, and the client stays usable', async () => {
      const client = await connect(server, 'writer');
      await client.query('BEGIN');
      await client.query('INSERT INTO deferred_child (id, parent_id) VALUES (1, 999)');
      const error = await rejection<pg.DatabaseError>(client.query('COMMIT'));
      expect(error.code).toBe('23503');
      expect((await client.query('SELECT count(*)::int AS n FROM deferred_child')).rows[0]).toEqual(
        { n: 0 }
      );
    });

    it('a lost COMMIT reply: the client sees an error, the server committed', async () => {
      const proxy = await startCommitDropProxy({
        host: '127.0.0.1',
        port: fixtureConfig(server).port as number
      });
      const observer = await connect(server, 'admin');
      const client = new pg.Client({
        ...fixtureConfig(server, 'writer'),
        host: '127.0.0.1',
        port: proxy.port,
        ssl: false
      });
      // The lost socket also reaches the client as an `error` event.
      client.on('error', () => {});
      try {
        await client.connect();
        const key = `lost-${server}-${randomUUID()}`;
        await client.query('BEGIN');
        await client.query('INSERT INTO commit_log (id) VALUES ($1)', [key]);
        const { xid } = (
          await client.query<{ xid: string }>('SELECT pg_current_xact_id()::text AS xid')
        ).rows[0]!;
        const lost = await rejection(client.query('COMMIT'));
        expect(lost.message).toBe('Connection terminated unexpectedly');
        expect(proxy.dropped()).toBe(true);
        const status = await observer.query<{ status: string }>(
          'SELECT pg_xact_status($1::xid8) AS status',
          [xid]
        );
        expect(status.rows[0]).toEqual({ status: 'committed' });
        expect(
          (await observer.query('SELECT 1 FROM commit_log WHERE id = $1', [key])).rowCount
        ).toBe(1);
      } finally {
        await client.end().catch(() => {});
        await proxy.close();
      }
    });

    it('a connection lost before COMMIT leaves the transaction aborted', async () => {
      const proxy = await startCommitDropProxy({
        host: '127.0.0.1',
        port: fixtureConfig(server).port as number
      });
      const observer = await connect(server, 'admin');
      const client = new pg.Client({
        ...fixtureConfig(server, 'writer'),
        host: '127.0.0.1',
        port: proxy.port,
        ssl: false
      });
      client.on('error', () => {});
      await client.connect();
      const key = `cut-${server}-${randomUUID()}`;
      await client.query('BEGIN');
      await client.query('INSERT INTO commit_log (id) VALUES ($1)', [key]);
      const { xid } = (
        await client.query<{ xid: string }>('SELECT pg_current_xact_id()::text AS xid')
      ).rows[0]!;
      const pid = (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!
        .pid;
      // The link breaks before COMMIT is sent: the proxy closes both sockets.
      await proxy.close();
      expect(proxy.dropped()).toBe(false);
      // The status can read `aborted` before the backend's row leaves pg_stat_activity, so the
      // loop waits for both.
      let state = { status: '', backends: -1 };
      for (let attempt = 0; attempt < 40; attempt++) {
        await Bun.sleep(50);
        const { rows } = await observer.query<{ status: string; backends: number }>(
          `SELECT pg_xact_status($1::xid8) AS status,
                  (SELECT count(*)::int FROM pg_stat_activity WHERE pid = $2) AS backends`,
          [xid, pid]
        );
        state = rows[0]!;
        if (state.status === 'aborted' && state.backends === 0) break;
      }
      expect(state).toEqual({ status: 'aborted', backends: 0 });
      expect((await observer.query('SELECT 1 FROM commit_log WHERE id = $1', [key])).rowCount).toBe(
        0
      );
    });
  });
}

/** The PostgreSQL 15 and 18 grammar differences the version gate needs. */
describe.skipIf(!up)('the server versions', () => {
  const STATEMENTS: Record<string, string> = {
    merge_plain:
      'MERGE INTO merge_target t USING merge_source s ON t.id = s.id WHEN MATCHED THEN UPDATE SET v = s.v WHEN NOT MATCHED THEN INSERT VALUES (s.id, s.v)',
    merge_returning:
      'MERGE INTO merge_target t USING merge_source s ON t.id = s.id WHEN MATCHED THEN UPDATE SET v = s.v WHEN NOT MATCHED THEN INSERT VALUES (s.id, s.v) RETURNING merge_action(), t.id',
    merge_in_cte:
      'WITH m AS (MERGE INTO merge_target t USING merge_source s ON t.id = s.id WHEN MATCHED THEN DELETE RETURNING t.id) SELECT count(*) FROM m',
    with_on_merge:
      'WITH s AS (SELECT 3 AS id, 30 AS v) MERGE INTO merge_target t USING s ON t.id = s.id WHEN NOT MATCHED THEN INSERT VALUES (s.id, s.v)',
    returning_old_new: 'UPDATE merge_target SET v = v + 1 RETURNING old.v, new.v',
    ddl: 'CREATE TABLE ddl_probe (id int PRIMARY KEY, c text); ALTER TABLE ddl_probe ADD COLUMN d int; ALTER TABLE ddl_probe RENAME COLUMN d TO e; ALTER TABLE ddl_probe RENAME TO ddl_probe2; CREATE INDEX ddl_probe_c ON ddl_probe2 (c); COMMENT ON TABLE ddl_probe2 IS $$x$$; TRUNCATE ddl_probe2; DROP TABLE ddl_probe2'
  };

  async function outcomes(server: 'pg15' | 'pg18'): Promise<Record<string, string>> {
    const client = await connect(server);
    const result: Record<string, string> = {};
    for (const [name, sql] of Object.entries(STATEMENTS)) {
      await client.query('BEGIN');
      try {
        const answer = await client.query(sql);
        const last = Array.isArray(answer) ? answer.at(-1)! : answer;
        result[name] = `${last.command} ${last.rowCount ?? ''}`.trim();
      } catch (error) {
        result[name] = `ERR ${(error as pg.DatabaseError).code}`;
      }
      await client.query('ROLLBACK');
    }
    return result;
  }

  it('15 refuses MERGE RETURNING, MERGE in WITH and RETURNING OLD/NEW; 18 runs them', async () => {
    expect(await outcomes('pg15')).toEqual({
      merge_plain: 'MERGE 2',
      merge_returning: 'ERR 42601',
      merge_in_cte: 'ERR 42601',
      with_on_merge: 'MERGE 1',
      returning_old_new: 'ERR 42P01',
      ddl: 'DROP'
    });
    expect(await outcomes('pg18')).toEqual({
      merge_plain: 'MERGE 2',
      merge_returning: 'MERGE 2',
      merge_in_cte: 'SELECT 1',
      with_on_merge: 'MERGE 1',
      returning_old_new: 'UPDATE 2',
      ddl: 'DROP'
    });
  });

  it('the servers report their version numbers', async () => {
    const versions: number[] = [];
    for (const server of ['pg15', 'pg18'] as const) {
      const client = await connect(server);
      versions.push(
        Number((await client.query('SHOW server_version_num')).rows[0].server_version_num)
      );
    }
    expect(versions).toEqual([150019, 180006]);
  });
});
