import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import {
  CH_FIXTURE_USERS,
  CH_SERVER_NAMES,
  CH_SERVERS,
  chFixtureHost,
  chSuiteDatabase,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';

/**
 * The ClickHouse server facts the write paths build on, on both servers. A server upgrade that
 * changes one of them fails here first. The admin user works in a database of its own
 * (`chSuiteDatabase`), which the suite drops at the end, so the seeded database is not touched.
 * Run with `bun run test:clickhouse`.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';
const suite = chSuiteDatabase('facts');
const DB = suite.name;

interface Answer {
  status: number;
  body: string;
  code: string | null;
  writtenRows: string | null;
}

async function send(
  port: number,
  sql: string,
  params: Record<string, string> = {},
  data?: string
): Promise<Answer> {
  const url = new URL(`http://${host}:${port}/`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  // With data, the statement goes in the URL and the rows in the body.
  if (data !== undefined) url.searchParams.set('query', sql);
  const admin = CH_FIXTURE_USERS.admin;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'X-ClickHouse-User': admin.user, 'X-ClickHouse-Key': admin.password },
    body: data ?? sql
  });
  const summary = response.headers.get('x-clickhouse-summary');
  return {
    status: response.status,
    body: (await response.text()).trim(),
    code: response.headers.get('x-clickhouse-exception-code'),
    writtenRows:
      summary === null ? null : (JSON.parse(summary) as { written_rows: string }).written_rows
  };
}

const WAIT = { wait_end_of_query: '1' };

describe.skipIf(!up)('the ClickHouse write facts', () => {
  beforeAll(() => suite.create());
  afterAll(() => suite.drop());

  for (const server of CH_SERVER_NAMES) {
    const port = CH_SERVERS[server].port;
    const q = (sql: string, params?: Record<string, string>, data?: string) =>
      send(port, sql, params, data);

    describe(server, () => {
      beforeAll(async () => {
        await q(
          `CREATE TABLE ${DB}.t (id UInt64, name String, ts DateTime('Europe/Kyiv'), d UInt8 DEFAULT 7) ENGINE = MergeTree ORDER BY id`
        );
        await q(
          `INSERT INTO ${DB}.t (id, name, ts) VALUES (1, 'a', '2026-01-01 10:00:00'), (2, 'b', '2026-01-01 11:00:00'), (3, 'c', '2026-01-01 12:00:00')`,
          WAIT
        );
      });

      // A rename that stopped halfway leaves this name; the suite database drop does not know it.
      afterAll(async () => {
        await q(`DROP DATABASE IF EXISTS ${DB}_renamed SYNC`);
      });

      it('an INSERT reports its rows; a lightweight DELETE and an ALTER UPDATE report 0', async () => {
        const insert = await q(`INSERT INTO ${DB}.t (id, name, ts) VALUES (4, 'x', now())`, WAIT);
        expect([insert.status, insert.writtenRows]).toEqual([200, '1']);
        const remove = await q(`DELETE FROM ${DB}.t WHERE id = 4`, WAIT);
        expect([remove.status, remove.writtenRows]).toEqual([200, '0']);
        const update = await q(`ALTER TABLE ${DB}.t UPDATE name = 'a2' WHERE id = 1`, {
          ...WAIT,
          mutations_sync: '2'
        });
        expect([update.status, update.writtenRows]).toEqual([200, '0']);
        expect((await q(`SELECT name FROM ${DB}.t WHERE id = 1`)).body).toBe('a2');
      });

      it('DEFAULT in VALUES takes the column default', async () => {
        await q(`INSERT INTO ${DB}.t VALUES (5, 'e', now(), DEFAULT)`, WAIT);
        expect((await q(`SELECT d FROM ${DB}.t WHERE id = 5`)).body).toBe('7');
      });

      // A column with its own zone prints in that zone whatever the session's zone is.
      it('toString of a DateTime column finds the row in a mutation, in the column zone', async () => {
        const params = { session_timezone: 'UTC' };
        const text = (await q(`SELECT toString(ts) FROM ${DB}.t WHERE id = 2`, params)).body;
        expect(text).toBe('2026-01-01 11:00:00');
        await q(
          `ALTER TABLE ${DB}.t UPDATE name = 'tz' WHERE id = 2 AND toString(ts) = '${text}'`,
          {
            ...WAIT,
            ...params,
            mutations_sync: '2'
          }
        );
        expect((await q(`SELECT name FROM ${DB}.t WHERE id = 2`)).body).toBe('tz');
      });

      it('a lightweight UPDATE needs the block columns, and runs with them', async () => {
        const refused = await q(`UPDATE ${DB}.t SET name = 'lw' WHERE id = 3`, WAIT);
        expect([refused.status, refused.code]).toEqual([501, '48']);
        await q(
          `CREATE TABLE ${DB}.b (id UInt64, v String) ENGINE = MergeTree ORDER BY id SETTINGS enable_block_number_column = 1, enable_block_offset_column = 1`
        );
        await q(`INSERT INTO ${DB}.b VALUES (1, 'x')`, WAIT);
        const ran = await q(`UPDATE ${DB}.b SET v = 'y' WHERE id = 1`, WAIT);
        expect(ran.status).toBe(200);
        expect((await q(`SELECT v FROM ${DB}.b WHERE id = 1`)).body).toBe('y');
      });

      it('a mutation wait past the time limit answers 159, and the mutation stays queued', async () => {
        await q(`CREATE TABLE ${DB}.slow (id UInt64, v UInt64) ENGINE = MergeTree ORDER BY id`);
        await q(`INSERT INTO ${DB}.slow SELECT number, number FROM numbers(3)`, WAIT);
        const slow = await q(`ALTER TABLE ${DB}.slow UPDATE v = v + sleepEachRow(1) WHERE 1`, {
          ...WAIT,
          mutations_sync: '2',
          max_execution_time: '1'
        });
        expect([slow.status, slow.code]).toEqual([408, '159']);
        const left = await q(
          `SELECT is_done FROM system.mutations WHERE database = '${DB}' AND table = 'slow'`
        );
        expect(left.body).toBe('0');
        await q(`KILL MUTATION WHERE database = '${DB}' AND table = 'slow'`, WAIT);
      });

      it('a TSV insert names the row it cannot read; a good one reports its rows', async () => {
        const bad = await q(
          `INSERT INTO ${DB}.t (id, name, ts) FORMAT TabSeparated`,
          WAIT,
          '10\tx\t2026-01-01 10:00:00\n11\ty\tnot a date\n'
        );
        expect([bad.status, bad.code]).toEqual([400, '41']);
        expect(bad.body).toContain('(at row 2)');
        const good = await q(
          `INSERT INTO ${DB}.t (id, name, ts) FORMAT TabSeparated`,
          WAIT,
          '20\tq\t2026-01-01 10:00:00\n'
        );
        expect([good.status, good.writtenRows]).toEqual([200, '1']);
      });

      it('views and materialized views under TRUNCATE, RENAME and DROP VIEW', async () => {
        await q(`CREATE VIEW ${DB}.v AS SELECT id FROM ${DB}.t`);
        await q(`CREATE TABLE ${DB}.mvt (id UInt64) ENGINE = MergeTree ORDER BY id`);
        await q(`CREATE MATERIALIZED VIEW ${DB}.mv TO ${DB}.mvt AS SELECT id FROM ${DB}.t`);
        expect((await q(`TRUNCATE TABLE ${DB}.v`)).code).toBe('48');
        expect((await q(`TRUNCATE TABLE ${DB}.mv`)).status).toBe(200);
        expect((await q(`RENAME TABLE ${DB}.v TO ${DB}.v2`)).status).toBe(200);
        expect((await q(`RENAME TABLE ${DB}.mv TO ${DB}.mv2`)).status).toBe(200);
        // A view keeps its table's name as text: a rename of the table breaks it.
        await q(`RENAME TABLE ${DB}.t TO ${DB}.t2`);
        expect((await q(`SELECT count() FROM ${DB}.v2`)).code).toBe('60');
        await q(`RENAME TABLE ${DB}.t2 TO ${DB}.t`);
        expect((await q(`DROP VIEW ${DB}.mv2`)).status).toBe(200);
      });

      // The longest name depends on the database's own name, so the server's text says it.
      it('a long table name is refused with its limit; a dot, a slash and a backslash are names', async () => {
        const long = await q(`CREATE TABLE ${DB}.\`${'x'.repeat(200)}\` (a UInt8) ENGINE = Memory`);
        expect([long.status, long.code]).toEqual([500, '69']);
        expect(long.body).toContain('The max length of table name');
        const fits = await q(`CREATE TABLE ${DB}.\`${'x'.repeat(150)}\` (a UInt8) ENGINE = Memory`);
        expect(fits.status).toBe(200);
        for (const name of ['a.b', 'a/b', 'a\\\\b']) {
          expect((await q(`CREATE TABLE ${DB}.\`${name}\` (a UInt8) ENGINE = Memory`)).status).toBe(
            200
          );
        }
      });

      it('a lightweight DELETE on a table with a projection is refused (344)', async () => {
        await q(
          `CREATE TABLE ${DB}.p (id UInt64, v UInt64, PROJECTION byv (SELECT * ORDER BY v)) ENGINE = MergeTree ORDER BY id`
        );
        await q(`INSERT INTO ${DB}.p VALUES (1, 1)`, WAIT);
        expect((await q(`DELETE FROM ${DB}.p WHERE id = 1`, WAIT)).code).toBe('344');
      });

      it('an Atomic database can be renamed', async () => {
        expect((await q(`RENAME DATABASE ${DB} TO ${DB}_renamed`)).status).toBe(200);
        expect((await q(`RENAME DATABASE ${DB}_renamed TO ${DB}`)).status).toBe(200);
      });
    });
  }
});
