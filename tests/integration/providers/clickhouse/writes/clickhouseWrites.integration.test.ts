import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { ProviderQueryTab, ProviderRunAnswer } from '@shared/providers/providerTab';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import {
  CLOSED_AFTER_SEND_TEXT,
  SERVER_USER_READONLY_TEXT
} from '@sidecar/providers/clickhouse/writes/clickhouseWrites';
import { rejection } from '@tests/helpers/rejection';
import {
  CH_FIXTURE_USERS,
  CH_SERVER_NAMES,
  CH_SERVERS,
  type ChFixtureServer,
  type ChFixtureUser,
  chFixtureHost,
  chSuiteDatabase,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import type { TRPCError } from '@trpc/server';

/**
 * ClickHouse writes through the draft route: an INSERT commits with its count, a mutation runs with
 * its review token and waits for its end, a destructive write without the token runs nothing, a
 * server refusal is rolled back, and a server user that may not write is refused before anything
 * goes out. The admin user makes and drops the suite's own database with its tables. Run with `bun
 * run test:clickhouse`.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';
const RUN = crypto.randomUUID().slice(0, 8);
const suite = chSuiteDatabase('writes');
const DB = suite.name;
const TABLE = `si03_${RUN}`;
let operations = 0;
const nextId = () => `ch-write-${RUN}-${++operations}`;

async function asAdmin(server: ChFixtureServer, query: string): Promise<string> {
  const admin = CH_FIXTURE_USERS.admin;
  const response = await fetch(`http://${host}:${CH_SERVERS[server].port}/`, {
    method: 'POST',
    headers: { 'X-ClickHouse-User': admin.user, 'X-ClickHouse-Key': admin.password },
    body: query
  });
  const text = await response.text();
  if (!response.ok) throw new Error(text);
  return text.trim();
}

/** The reason a refused statement carries (`trpc.ts` sends it as `data.reason`). */
const reasonOf = (error: TRPCError) => (error.cause as { reason?: string } | undefined)?.reason;

describe.skipIf(!up)('ClickHouse writes through the draft route', () => {
  beforeAll(() => suite.create());
  afterAll(() => suite.drop());

  for (const server of CH_SERVER_NAMES) {
    describe(server, () => {
      let app: TestApp;

      beforeAll(async () => {
        await asAdmin(
          server,
          `CREATE TABLE ${DB}.${TABLE} (id UInt64, name String) ENGINE = MergeTree ORDER BY id`
        );
      });
      beforeEach(async () => {
        app = await createTestApp(`ch-writes-${Math.random().toString(36).slice(2, 8)}`);
      });
      afterEach(() => app.cleanup());

      async function profile(user: ChFixtureUser = 'writer'): Promise<string> {
        const login = CH_FIXTURE_USERS[user];
        const { id } = await app.caller.providerProfiles.create({
          profile: {
            providerId: 'clickhouse',
            name: `ch-writes-${Math.random().toString(36).slice(2, 8)}`,
            color: null,
            storeResultDocs: null,
            writeProtection: null,
            savePassword: true,
            config: {
              version: 1,
              host,
              port: CH_SERVERS[server].port,
              database: DB,
              username: login.user,
              tls: { mode: 'disable' },
              connectTimeoutMs: 5000,
              queryTimeoutMs: 30_000,
              resultCap: 1000,
              accessMode: 'read-write'
            },
            secrets: {
              password: { action: 'set', value: login.password, persist: true },
              sshPassword: { action: 'keep' }
            }
          }
        });
        return id;
      }

      function draft(connectionId: string, text: string): Promise<ProviderQueryTab> {
        return app.caller.providerTabs.create({
          connectionId,
          request: {
            version: 1,
            providerId: 'clickhouse',
            kind: 'sql',
            database: DB,
            schema: null,
            text,
            parameters: []
          }
        });
      }

      const place = (tab: ProviderQueryTab) => ({
        tabId: tab.id,
        expectedRequestRevision: tab.requestRevision,
        selectionStart: 0,
        selectionEnd: 0,
        cursorOffset: 0
      });

      const execute = (tab: ProviderQueryTab, token?: string): Promise<ProviderRunAnswer> =>
        app.caller.providerTabs.execute({
          ...place(tab),
          operationId: nextId(),
          ...(token ? { writeReviewToken: token } : {})
        });

      const resultOf = (answer: ProviderRunAnswer) => answer.result as SqlResult;

      it('an INSERT commits with its count', async () => {
        const tab = await draft(
          await profile(),
          `INSERT INTO ${TABLE} VALUES (1, 'a'), (2, 'b'), (3, 'c')`
        );
        expect(resultOf(await execute(tab))).toMatchObject({
          providerId: 'clickhouse',
          status: 'success',
          writeOutcome: 'committed',
          statementClass: 'dml',
          command: 'INSERT',
          affectedRows: '3'
        });
        expect(await asAdmin(server, `SELECT count() FROM ${DB}.${TABLE}`)).toBe('3');
      });

      it('a mutation runs only with its review token, and waits for its end', async () => {
        await asAdmin(server, `INSERT INTO ${DB}.${TABLE} VALUES (10, 'x')`);
        const tab = await draft(
          await profile(),
          `ALTER TABLE ${TABLE} UPDATE name = 'y' WHERE id = 10`
        );
        const bare = await rejection<TRPCError>(execute(tab));
        expect([bare.code, reasonOf(bare)]).toEqual(['BAD_REQUEST', 'write-review-required']);
        const review = await app.caller.providerTabs.prepareWriteReview(place(tab));
        expect(review).toMatchObject({
          command: 'ALTER TABLE UPDATE',
          statementClass: 'dml',
          reasons: ['mutation']
        });
        expect(resultOf(await execute(tab, review.token))).toMatchObject({
          status: 'success',
          writeOutcome: 'committed',
          affectedRows: null
        });
        // mutations_sync = 2: the change is there when the answer comes.
        expect(await asAdmin(server, `SELECT name FROM ${DB}.${TABLE} WHERE id = 10`)).toBe('y');
      });

      it('a server refusal before the statement starts is rolled back', async () => {
        const id = await profile();
        const tab = await draft(id, `ALTER TABLE no_such_table_${RUN} ADD COLUMN c UInt8`);
        expect(resultOf(await execute(tab))).toMatchObject({
          status: 'error',
          writeOutcome: 'rolled-back',
          error: { code: 'RESOURCE_NOT_FOUND', serverCode: 60 }
        });
        // An INSERT fills rows block by block, so any server error leaves it unknown.
        const insert = await draft(id, `INSERT INTO no_such_table_${RUN} VALUES (1)`);
        expect(resultOf(await execute(insert))).toMatchObject({
          status: 'unknown',
          writeOutcome: 'unknown'
        });
      });

      it('a server user with readonly = 1 is refused before anything goes out', async () => {
        const tab = await draft(await profile('readonly'), `INSERT INTO ${TABLE} VALUES (99, 'r')`);
        expect(resultOf(await execute(tab))).toMatchObject({
          status: 'error',
          writeOutcome: 'not-dispatched',
          error: { code: 'WRITE_DISABLED', message: SERVER_USER_READONLY_TEXT }
        });
        expect(await asAdmin(server, `SELECT count() FROM ${DB}.${TABLE} WHERE id = 99`)).toBe('0');
      });

      it('a write that may have changed data is never "rolled back"', async () => {
        const id = await profile();
        // A view under the INSERT fails after its source took the row.
        const source = `${TABLE}_src`;
        const target = `${TABLE}_dst`;
        await asAdmin(
          server,
          `CREATE TABLE ${DB}.${source} (s String) ENGINE = MergeTree ORDER BY s`
        );
        await asAdmin(
          server,
          `CREATE TABLE ${DB}.${target} (n Int32) ENGINE = MergeTree ORDER BY n`
        );
        await asAdmin(
          server,
          `CREATE MATERIALIZED VIEW ${DB}.${TABLE}_mv TO ${DB}.${target} AS SELECT toInt32(s) AS n FROM ${DB}.${source}`
        );
        const viewed = await draft(id, `INSERT INTO ${source} VALUES ('abc')`);
        expect(resultOf(await execute(viewed))).toMatchObject({
          status: 'unknown',
          writeOutcome: 'unknown'
        });
        // An INSERT ... SELECT that fails on a late row.
        const late = await draft(
          id,
          `INSERT INTO ${TABLE} SELECT number + 1000, toString(toInt32(if(number = 2500000, 'x', toString(number)))) FROM numbers(3000000)`
        );
        expect(resultOf(await execute(late))).toMatchObject({
          status: 'unknown',
          writeOutcome: 'unknown'
        });
        // A syntax error (62) that a row raises late: `formatQuery` parses its argument per
        // row, after earlier blocks were saved.
        const lateSyntax = await draft(
          id,
          `INSERT INTO ${TABLE} SELECT number + 5000000, toString(length(formatQuery(if(number = 2500000, 'SELEC', 'SELECT 1')))) FROM numbers(3000000)`
        );
        const lateResult = resultOf(await execute(lateSyntax));
        expect(lateResult).toMatchObject({ status: 'unknown', writeOutcome: 'unknown' });
        // Whether a block was saved first depends on the server's block size; the reviewer's
        // probe with 20 million rows saved 13 to 17 million. The outcome must not claim either.
        expect(lateResult.error?.serverCode).toBe(62);
        // A view under the INSERT raises 62 after its source took the row.
        await asAdmin(
          server,
          `CREATE TABLE ${DB}.${TABLE}_fq (f String) ENGINE = MergeTree ORDER BY f`
        );
        await asAdmin(
          server,
          `CREATE MATERIALIZED VIEW ${DB}.${TABLE}_fqmv TO ${DB}.${TABLE}_fq AS SELECT formatQuery(s) AS f FROM ${DB}.${source}`
        );
        const parsed = await draft(id, `INSERT INTO ${source} VALUES ('SELEC')`);
        expect(resultOf(await execute(parsed))).toMatchObject({
          status: 'unknown',
          writeOutcome: 'unknown'
        });
        expect(await asAdmin(server, `SELECT count() FROM ${DB}.${source} WHERE s = 'SELEC'`)).toBe(
          '1'
        );
        // A DROP list whose second table does not exist: the first is gone.
        const extra = `${TABLE}_x`;
        await asAdmin(
          server,
          `CREATE TABLE ${DB}.${extra} (id UInt64) ENGINE = MergeTree ORDER BY id`
        );
        const list = await draft(id, `DROP TABLE ${extra}, no_such_${RUN}`);
        const review = await app.caller.providerTabs.prepareWriteReview(place(list));
        expect(resultOf(await execute(list, review.token))).toMatchObject({
          writeOutcome: 'unknown'
        });
        expect(await asAdmin(server, `EXISTS TABLE ${DB}.${extra}`)).toBe('0');
      }, 60_000);

      it('a CREATE ... AS (SELECT ...) that fails late is unknown', async () => {
        // 26.3 keeps the new table and its saved blocks after a late 62; 26.8 drops the table.
        const filled = `${TABLE}_as`;
        const tab = await draft(
          await profile(),
          `CREATE TABLE ${filled} ENGINE = MergeTree ORDER BY tuple() AS (SELECT length(formatQuery(if(number = 2500000, 'SELEC', 'SELECT 1'))) AS n FROM numbers(3000000))`
        );
        const result = resultOf(await execute(tab));
        expect(result).toMatchObject({ status: 'unknown', writeOutcome: 'unknown' });
        expect(result.error?.serverCode).toBe(62);
      }, 60_000);

      it('a Disconnect after the send KILLs the write on the server', async () => {
        const slow = `${TABLE}_slow`;
        await asAdmin(
          server,
          `CREATE TABLE ${DB}.${slow} (n UInt64) ENGINE = MergeTree ORDER BY n`
        );
        const id = await profile();
        // 25 rows at 0.1 s each in one block: 2.5 s on the server (the limit is 3 s a block), so the
        // Disconnect comes in the middle. A draft takes no SETTINGS clause.
        const tab = await draft(
          id,
          `INSERT INTO ${slow} SELECT number FROM numbers(25) WHERE sleepEachRow(0.1) = 0`
        );
        const running = execute(tab);
        // A refusal before the sleep ends must not end the case before its cleanup.
        running.catch(() => {});
        await Bun.sleep(1000);
        await app.caller.providerProfiles.disconnect({ connectionId: id });
        const result = resultOf(await running);
        expect(result).toMatchObject({ status: 'unknown', writeOutcome: 'unknown' });
        expect(result.error?.message).toBe(CLOSED_AFTER_SEND_TEXT);
        // Without the KILL the server writes all 25 rows by about 2.5 s after the send.
        await Bun.sleep(3500);
        expect(Number(await asAdmin(server, `SELECT count() FROM ${DB}.${slow}`))).toBeLessThan(25);
      }, 60_000);

      it('a review asked while a write runs on the tab is refused before its token', async () => {
        const busy = `${TABLE}_busy`;
        await asAdmin(
          server,
          `CREATE TABLE ${DB}.${busy} (n UInt64) ENGINE = MergeTree ORDER BY n`
        );
        // 20 rows at 0.1 s each: 2 s on the server.
        const tab = await draft(
          await profile(),
          `INSERT INTO ${busy} SELECT number FROM numbers(20) WHERE sleepEachRow(0.1) = 0`
        );
        const running = execute(tab);
        running.catch(() => {});
        for (let i = 0; i < 200 && !app.runtime.queryRunCoordinator.writeRunning(tab.id); i++) {
          await Bun.sleep(10);
        }
        expect(app.runtime.queryRunCoordinator.writeRunning(tab.id)).toBe(true);
        // A text edit saves while the write runs; the review of the new text waits.
        const saved = await app.caller.providerTabs.updateRequest({
          tabId: tab.id,
          expectedRequestRevision: tab.requestRevision,
          request: { ...tab.request, text: `ALTER TABLE ${busy} DELETE WHERE n = 1` }
        });
        expect(saved.status).toBe('saved');
        const edited = { ...tab, requestRevision: tab.requestRevision + 1 };
        const refused = await rejection<TRPCError>(
          app.caller.providerTabs.prepareWriteReview(place(edited))
        );
        expect([refused.code, refused.message]).toEqual([
          'FORBIDDEN',
          'A write still runs on this tab. Wait until it ends.'
        ]);
        expect(resultOf(await running)).toMatchObject({ writeOutcome: 'committed' });
        // Once the write ends, the review is issued; ClickHouse names no schema.
        const review = await app.caller.providerTabs.prepareWriteReview(place(edited));
        expect(review).toMatchObject({ reasons: ['mutation'], schema: null });
      }, 60_000);

      it('DDL commits with its token and names the catalog listing to read again', async () => {
        const extra = `${TABLE}_ddl`;
        const created = await draft(
          await profile(),
          `CREATE TABLE ${extra} (id UInt64) ENGINE = MergeTree ORDER BY id`
        );
        expect(resultOf(await execute(created))).toMatchObject({
          status: 'success',
          writeOutcome: 'committed',
          statementClass: 'ddl'
        });
        const dropped = await draft(await profile(), `DROP TABLE ${extra}`);
        const review = await app.caller.providerTabs.prepareWriteReview(place(dropped));
        expect(review.reasons).toEqual(['drop']);
        expect(resultOf(await execute(dropped, review.token))).toMatchObject({
          status: 'success',
          writeOutcome: 'committed',
          command: 'DROP TABLE'
        });
        expect(await asAdmin(server, `EXISTS TABLE ${DB}.${extra}`)).toBe('0');
      });
    });
  }
});
