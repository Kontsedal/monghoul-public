import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { ClickhouseLocator } from '@shared/providers/clickhouse/clickhouseLocator';
import type { ProviderQueryTab, ProviderRunAnswer } from '@shared/providers/providerTab';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { SERVER_USER_READONLY_TEXT } from '@sidecar/providers/clickhouse/writes/clickhouseWrites';
import { CLICKHOUSE_RECORDED_UNKNOWN_TEXT } from '@sidecar/providers/writes/writeReceiptResult';
import { rejection } from '@tests/helpers/rejection';
import {
  CH_FIXTURE_USERS,
  CH_SERVER_NAMES,
  CH_SERVERS,
  type ChFixtureServer,
  chAdmin,
  chFixtureHost,
  chSuiteDatabase,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import type { TRPCError } from '@trpc/server';

/**
 * More ClickHouse write cases: a server user with readonly = 2, a receipt read after a restart, and
 * the INSERT's deduplication token sent through the app. The suite works in a database of its own
 * (`chSuiteDatabase`); the admin makes the readonly = 2 user and drops it at the end. Run with
 * `bun run test:clickhouse`.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';
const RUN = crypto.randomUUID().slice(0, 8);
const suite = chSuiteDatabase('writes');
const DB = suite.name;
let operations = 0;
const nextId = () => `ch-receipt-${RUN}-${++operations}`;

/** A user whose settings say readonly = 2: it may send settings and may not write. */
const READONLY2 = { user: `nc_ro2_${RUN}`, password: `nc-ro2-${RUN}-pw` };

/** A table that keeps a deduplication window, so a repeated token is dropped. */
const ITEMS = 'items';

let app: TestApp;

describe.skipIf(!up)('the ClickHouse write receipts and server users', () => {
  beforeAll(async () => {
    await suite.create();
    for (const server of CH_SERVER_NAMES) {
      await chAdmin(
        server,
        `CREATE TABLE ${DB}.${ITEMS} (id UInt64, name String) ENGINE = MergeTree ORDER BY id SETTINGS non_replicated_deduplication_window = 100`
      );
      await chAdmin(
        server,
        `CREATE USER ${READONLY2.user} IDENTIFIED WITH sha256_password BY '${READONLY2.password}' SETTINGS readonly = 2`
      );
      // The rights to write: only the user's readonly level stops a write.
      await chAdmin(
        server,
        `GRANT SELECT, SHOW, INSERT, ALTER UPDATE, ALTER DELETE, TRUNCATE, DROP TABLE ON ${DB}.* TO ${READONLY2.user}`
      );
    }
  });
  afterAll(async () => {
    for (const server of CH_SERVER_NAMES) {
      await chAdmin(server, `DROP USER IF EXISTS ${READONLY2.user}`).catch(() => '');
    }
    await suite.drop();
  });
  beforeEach(async () => {
    app = await createTestApp(`ch-receipt-${Math.random().toString(36).slice(2, 8)}`);
  });
  afterEach(() => app.cleanup());

  async function profile(
    server: ChFixtureServer,
    login: { user: string; password: string } = CH_FIXTURE_USERS.writer
  ): Promise<string> {
    const { id } = await app.caller.providerProfiles.create({
      profile: {
        providerId: 'clickhouse',
        name: `ch-receipt-${Math.random().toString(36).slice(2, 8)}`,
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

  function draft(connectionId: string, text: string, on: TestApp = app) {
    return on.caller.providerTabs.create({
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

  const execute = (
    tab: ProviderQueryTab,
    operationId = nextId(),
    on: TestApp = app
  ): Promise<ProviderRunAnswer> => on.caller.providerTabs.execute({ ...place(tab), operationId });

  const resultOf = (answer: ProviderRunAnswer) => answer.result as SqlResult;
  const count = (server: ChFixtureServer, where: string) =>
    chAdmin(server, `SELECT count() FROM ${DB}.${ITEMS} WHERE ${where}`).then(Number);

  for (const server of CH_SERVER_NAMES) {
    describe(server, () => {
      it('a server user with readonly = 2 reads with settings, and every write path refuses it before anything goes out', async () => {
        // The server itself refuses the user's INSERT (164): the fixture user is what it says.
        const raw = await fetch(`http://${host}:${CH_SERVERS[server].port}/`, {
          method: 'POST',
          headers: {
            'X-ClickHouse-User': READONLY2.user,
            'X-ClickHouse-Key': READONLY2.password
          },
          body: `INSERT INTO ${DB}.${ITEMS} VALUES (1, 'raw')`
        });
        expect(raw.status).not.toBe(200);
        expect(await raw.text()).toContain('Code: 164');

        const connectionId = await profile(server, READONLY2);
        // A read sends its time limit and output settings, which readonly = 2 allows.
        const read = resultOf(
          await execute(await draft(connectionId, `SELECT id, name FROM ${ITEMS} ORDER BY id`))
        );
        expect(read).toMatchObject({ status: 'success' });
        // The draft's write.
        const write = resultOf(
          await execute(await draft(connectionId, `INSERT INTO ${ITEMS} VALUES (2, 'ro2')`))
        );
        expect(write).toMatchObject({
          status: 'error',
          writeOutcome: 'not-dispatched',
          error: { code: 'WRITE_DISABLED', message: SERVER_USER_READONLY_TEXT }
        });
        // The grid offers no edit.
        const tab = await draft(connectionId, `SELECT * FROM ${ITEMS} ORDER BY id`);
        const operationId = nextId();
        await execute(tab, operationId);
        expect(
          await app.caller.providerMutations.editState({ tabId: tab.id, operationId })
        ).toEqual({ editable: false, refusal: 'read-only' });
        // The tree's actions refuse at prepare, before the confirm.
        const locator: ClickhouseLocator = {
          version: 1,
          providerId: 'clickhouse',
          kind: 'table',
          database: DB,
          name: ITEMS
        };
        for (const action of ['drop', 'truncate'] as const) {
          const refused = await rejection<TRPCError>(
            app.caller.providerActions.prepare({ connectionId, action, locator })
          );
          expect({ action, code: refused.code, message: refused.message }).toEqual({
            action,
            code: 'BAD_REQUEST',
            message: SERVER_USER_READONLY_TEXT
          });
        }
        expect(await count(server, 'id = 2')).toBe(0);
        expect(await chAdmin(server, `EXISTS TABLE ${DB}.${ITEMS}`)).toBe('1');
      }, 60_000);

      it('an INSERT sends its operation ID as the deduplication token; the same ID answers from its receipt', async () => {
        const connectionId = await profile(server);
        const tab = await draft(connectionId, `INSERT INTO ${ITEMS} VALUES (10, 'a'), (11, 'b')`);
        const operationId = nextId();
        expect(resultOf(await execute(tab, operationId))).toMatchObject({
          status: 'success',
          writeOutcome: 'committed',
          affectedRows: '2'
        });
        expect(await count(server, 'id IN (10, 11)')).toBe(2);
        // Another INSERT under the run's token is dropped by the table's window, other rows too:
        // the app sent the operation ID as the token.
        await chAdmin(
          server,
          `INSERT INTO ${DB}.${ITEMS} SETTINGS insert_deduplication_token = '${operationId}', async_insert = 0 VALUES (12, 'c')`
        );
        expect(await count(server, 'id = 12')).toBe(0);
        // The same ID again: the receipt answers and nothing goes out.
        expect(resultOf(await execute(tab, operationId))).toMatchObject({
          status: 'success',
          writeOutcome: 'committed'
        });
        // A new ID is a new write with its own token: the rows go in again.
        expect(resultOf(await execute(tab))).toMatchObject({ writeOutcome: 'committed' });
        expect(await count(server, 'id IN (10, 11)')).toBe(4);
      }, 60_000);

      it('after a restart a write that was in flight is unknown, in ClickHouse words, and its ID runs nothing again', async () => {
        const connectionId = await profile(server);
        // Three rows of 0.9 s each: the write is still on the server at the restart.
        const tab = await draft(
          connectionId,
          `INSERT INTO ${ITEMS} SELECT 100 + number, toString(sleepEachRow(0.9)) FROM numbers(3)`
        );
        const operationId = nextId();
        const running = execute(tab, operationId);
        running.catch(() => undefined);
        // A ClickHouse write marks its receipt `commit-pending` when it goes out (no COMMIT).
        const phase = () => app.runtime.writeReceipts.get(operationId)?.phase;
        for (let i = 0; i < 100 && phase() !== 'commit-pending'; i++) await Bun.sleep(20);
        expect(phase()).toBe('commit-pending');
        // A second app on the same store, as after a crash: the startup sweep of app.ts.
        const restarted = await createTestApp('ch-receipt-restart', { storePath: app.dbPath });
        try {
          const { workspaceModel } = restarted.mcpModels;
          workspaceModel.providerTabRuns.bindWriteReceipts(restarted.runtime.writeReceipts);
          await workspaceModel.clearStaleExecutingFlags();
          expect(restarted.runtime.writeReceipts.get(operationId)?.phase).toBe('unknown');
          const reopened = await restarted.caller.tab.get({ id: tab.id });
          expect(reopened?.type === 'provider-query' && reopened.result).toMatchObject({
            status: 'unknown',
            writeOutcome: 'unknown',
            error: { code: 'WRITE_OUTCOME_UNKNOWN', message: CLICKHOUSE_RECORDED_UNKNOWN_TEXT }
          });
          // The same ID answers from the receipt and sends nothing.
          const again = await execute(tab, operationId, restarted);
          expect(again).toMatchObject({ operationId, status: 'unknown' });
          expect(resultOf(again).error?.message).toBe(CLICKHOUSE_RECORDED_UNKNOWN_TEXT);
          // The first app's write ends; the server holds its rows once.
          await running;
          expect(await count(server, 'id >= 100')).toBe(3);
        } finally {
          await running.catch(() => undefined);
          await restarted.cleanup();
        }
      }, 60_000);
    });
  }
});
