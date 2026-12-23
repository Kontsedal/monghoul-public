import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { ClickhouseLocator } from '@shared/providers/clickhouse/clickhouseLocator';
import type { PgEditValue, PgRowChange } from '@shared/providers/postgresql/postgresqlEdit';
import type { ProviderQueryTab, ProviderRunAnswer } from '@shared/providers/providerTab';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { PARTIAL_BATCH_TEXT } from '@sidecar/providers/clickhouse/writes/clickhouseMutationApply';
import {
  CH_FIXTURE_USERS,
  CH_SERVER_NAMES,
  CH_SERVERS,
  type ChFixtureServer,
  chFixtureHost,
  chSuiteDatabase,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';
import {
  clickhouseWriteWatcher,
  startCommitDropProxy
} from '../../../../../scripts/lib/fixtures/commitDropProxy';

/**
 * The ClickHouse write cases of gate RCH that no other live file names: a grid update of one row, a
 * batch with a partial outcome, the Create drafts run as the user edits them, a Drop and a Clear
 * All Rows the server's `max_table_size_to_drop` refuses, and a write whose answer the commit-drop
 * proxy's ClickHouse mode loses. The admin makes the tables, a user with a drop limit of one byte
 * and a database of its own; each is dropped at the end. Run with `bun run test:clickhouse`.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';
const RUN = crypto.randomUUID().slice(0, 8);
const suite = chSuiteDatabase('writeaccept');
const DB = suite.name;
let operations = 0;
const nextId = () => `ch-kc-${RUN}-${++operations}`;
const value = (text: string): PgEditValue => ({ kind: 'value', text });

/** A user whose drop limit is one byte; its password is this run's own. */
const LIMITED = { user: `kc40_${RUN}`, password: `kc40-${RUN}-pw` };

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

const name = (server: ChFixtureServer, label: string) => `kc_${RUN}_${label}_${server}`;
const tableOf = (table: string): ClickhouseLocator => ({
  version: 1,
  providerId: 'clickhouse',
  kind: 'table',
  database: DB,
  name: table
});

let app: TestApp;

describe.skipIf(!up)('the ClickHouse write cases of gate RCH', () => {
  beforeAll(async () => {
    await suite.create();
    for (const server of CH_SERVER_NAMES) {
      const big = name(server, 'big');
      await asAdmin(server, `CREATE TABLE ${DB}.${big} (id UInt64) ENGINE = MergeTree ORDER BY id`);
      await asAdmin(server, `INSERT INTO ${DB}.${big} SELECT number FROM numbers(1000)`);
      await asAdmin(
        server,
        `CREATE USER ${LIMITED.user} IDENTIFIED WITH sha256_password BY '${LIMITED.password}' SETTINGS max_table_size_to_drop = 1`
      );
      await asAdmin(
        server,
        `GRANT SELECT, SHOW, DROP TABLE, TRUNCATE ON ${DB}.${big} TO ${LIMITED.user}`
      );
    }
  });
  afterAll(async () => {
    for (const server of CH_SERVER_NAMES) {
      await asAdmin(server, `DROP USER IF EXISTS ${LIMITED.user}`).catch(() => '');
      await asAdmin(server, `DROP DATABASE IF EXISTS kc38_${RUN}_${server}`).catch(() => '');
    }
    await suite.drop();
  });
  beforeEach(async () => {
    app = await createTestApp(`ch-kc-${Math.random().toString(36).slice(2, 8)}`);
  });
  afterEach(() => app.cleanup());

  async function profile(
    server: ChFixtureServer,
    login: { user: string; password: string } = CH_FIXTURE_USERS.writer,
    port: number = CH_SERVERS[server].port,
    dialHost = host
  ): Promise<string> {
    const { id } = await app.caller.providerProfiles.create({
      profile: {
        providerId: 'clickhouse',
        name: `ch-kc-${Math.random().toString(36).slice(2, 8)}`,
        color: null,
        storeResultDocs: null,
        writeProtection: null,
        savePassword: true,
        config: {
          version: 1,
          host: dialHost,
          port,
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

  function draft(connectionId: string, text: string, database = DB): Promise<ProviderQueryTab> {
    return app.caller.providerTabs.create({
      connectionId,
      request: {
        version: 1,
        providerId: 'clickhouse',
        kind: 'sql',
        database,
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

  async function run(tab: ProviderQueryTab, reviewed = false): Promise<SqlResult> {
    const token = reviewed
      ? (await app.caller.providerTabs.prepareWriteReview(place(tab))).token
      : undefined;
    const answer: ProviderRunAnswer = await app.caller.providerTabs.execute({
      ...place(tab),
      operationId: nextId(),
      ...(token ? { writeReviewToken: token } : {})
    });
    return answer.result as SqlResult;
  }

  /** A grid read of `sql` and its edit state. */
  async function readOf(connectionId: string, sql: string) {
    const tab = await draft(connectionId, sql);
    const operationId = nextId();
    await app.caller.providerTabs.execute({ ...place(tab), operationId });
    const state = await app.caller.providerMutations.editState({ tabId: tab.id, operationId });
    if (!state.editable) throw new Error(`refused: ${state.refusal}`);
    const column = (column: string) => state.columns.find((c) => c.name === column)?.columnId ?? '';
    return { tab, operationId, state, column };
  }

  async function applyOf(
    read: Awaited<ReturnType<typeof readOf>>,
    changes: (tokens: string[]) => PgRowChange[]
  ) {
    const prepared = await app.caller.providerMutations.prepare({
      tabId: read.tab.id,
      operationId: read.operationId,
      snapshotId: read.state.editable ? read.state.snapshotId : '',
      changes: changes(read.state.editable ? read.state.rowTokens : [])
    });
    return () =>
      app.caller.providerMutations.applyBatch({
        tabId: read.tab.id,
        previewId: prepared.previewId,
        expectedDigest: prepared.digest,
        operationId: nextId()
      });
  }

  async function rowsTable(server: ChFixtureServer, label: string): Promise<string> {
    const table = name(server, label);
    await asAdmin(
      server,
      `CREATE TABLE ${DB}.${table} (id UInt32, label String) ENGINE = MergeTree ORDER BY id`
    );
    await asAdmin(server, `INSERT INTO ${DB}.${table} VALUES (1, 'a'), (2, 'b'), (3, 'c')`);
    return table;
  }

  for (const server of CH_SERVER_NAMES) {
    describe(server, () => {
      it('a grid update of one row changes that row only', async () => {
        const table = await rowsTable(server, 'one');
        const read = await readOf(await profile(server), `SELECT * FROM ${table} ORDER BY id`);
        const apply = await applyOf(read, (tokens) => [
          { kind: 'update', rowToken: tokens[1]!, values: { [read.column('label')]: value('B') } }
        ]);
        const answer = await apply();
        expect(answer.status).toBe('success');
        expect(answer.result.changes).toEqual([
          expect.objectContaining({ changeIndex: 0, kind: 'update', status: 'applied' })
        ]);
        expect(
          await asAdmin(server, `SELECT id, label FROM ${DB}.${table} ORDER BY id FORMAT TSV`)
        ).toBe('1\ta\n2\tB\n3\tc');
      }, 60_000);

      it('a batch with a partial outcome lists each change with its status', async () => {
        const table = await rowsTable(server, 'part');
        const read = await readOf(await profile(server), `SELECT * FROM ${table} ORDER BY id`);
        const apply = await applyOf(read, (tokens) => [
          { kind: 'update', rowToken: tokens[1]!, values: { [read.column('label')]: value('B') } },
          { kind: 'delete', rowToken: tokens[0]! }
        ]);
        // Another session's change of row 1 waits behind a slow mutation: the apply's check still
        // reads the old row, and the change lands before the DELETE.
        await asAdmin(
          server,
          `ALTER TABLE ${DB}.${table} UPDATE label = label WHERE sleepEachRow(0.9) = 0 SETTINGS mutations_sync = 0`
        );
        await asAdmin(
          server,
          `ALTER TABLE ${DB}.${table} UPDATE label = 'theirs' WHERE id = 1 SETTINGS mutations_sync = 0`
        );
        const answer = await apply();
        // The review lists the DELETE before the UPDATE; each change keeps its own status.
        expect(answer.result.changes).toEqual([
          {
            changeIndex: 0,
            kind: 'delete',
            status: 'not-applied',
            detail: 'The row is still in the table.'
          },
          { changeIndex: 1, kind: 'update', status: 'applied', detail: null }
        ]);
        // A batch is never atomic (F2): the whole answer is unknown and says to read each status.
        expect(answer.status).toBe('unknown');
        expect(answer.result.error).toMatchObject({
          code: 'WRITE_OUTCOME_UNKNOWN',
          message: PARTIAL_BATCH_TEXT
        });
        expect(
          await asAdmin(server, `SELECT id, label FROM ${DB}.${table} ORDER BY id FORMAT TSV`)
        ).toBe('1\ttheirs\n2\tB\n3\tc');
      }, 60_000);

      it("max_table_size_to_drop refuses Drop and Clear All Rows with the server's reason", async () => {
        const big = name(server, 'big');
        const connectionId = await profile(server, LIMITED);
        for (const action of ['drop', 'truncate'] as const) {
          const input = { connectionId, action, locator: tableOf(big) };
          const review = await app.caller.providerActions.prepare(input);
          const answer = await app.caller.providerActions.execute({
            ...input,
            operationId: nextId(),
            writeReviewToken: review.token
          });
          // Nothing ran: an error, not an unknown outcome, with the server's text.
          expect({ action, status: answer.status }).toEqual({ action, status: 'error' });
          expect(answer.message).toContain('max_[table/partition]_size_to_drop');
        }
        expect(await asAdmin(server, `SELECT count() FROM ${DB}.${big}`)).toBe('1000');
      }, 60_000);

      it('a write whose answer the proxy loses is unknown, and the server has it', async () => {
        const table = await rowsTable(server, 'lost');
        const proxy = await startCommitDropProxy(
          { host, port: CH_SERVERS[server].port },
          0,
          () => true,
          clickhouseWriteWatcher
        );
        try {
          const connectionId = await profile(
            server,
            CH_FIXTURE_USERS.writer,
            proxy.port,
            '127.0.0.1'
          );
          // A read goes through untouched.
          const read = await run(await draft(connectionId, `SELECT count() FROM ${table}`));
          expect(read.status).toBe('success');
          expect(proxy.dropped()).toBe(false);
          const result = await run(
            await draft(connectionId, `INSERT INTO ${table} VALUES (9, 'z')`)
          );
          expect(result).toMatchObject({ status: 'unknown', writeOutcome: 'unknown' });
          expect(proxy.dropped()).toBe(true);
          expect(await asAdmin(server, `SELECT label FROM ${DB}.${table} WHERE id = 9`)).toBe('z');
        } finally {
          await proxy.close();
        }
      }, 60_000);
    });
  }
});
