import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { SqlResultEdit } from '@shared/providers/sql/sqlEdit';
import {
  CH_FIXTURE_DATABASE,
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

/**
 * The grid's edit facts of a ClickHouse read on the fixture: a MergeTree table with its key is
 * editable with each column's reason; a shared key and a key that can be bytes make their rows
 * read-only; no sorting key, a key left out, a float key, a Memory table, a view and a join are
 * refused; the engine's version, sign and summed columns are not editable; a server user with
 * readonly = 1 is read-only; a write ends the snapshot. The admin user makes and drops the suite's
 * own database with its tables.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';
const RUN = crypto.randomUUID().slice(0, 8);
const suite = chSuiteDatabase('editcapture');
const DB = suite.name;
let operations = 0;
const nextId = () => `ch-edit-${RUN}-${++operations}`;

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

const t = (name: string) => `si09_${RUN}_${name}`;

/** The suite's tables, made one after another. */
const TABLES = [
  `CREATE TABLE ${DB}.${t('keyed')} (id UInt32, region String, name String, note Nullable(String),
    price Decimal(9, 2), status Enum8('new' = 1, 'old' = 2), tags Array(String),
    calc String ALIAS concat(name, '!'), label String DEFAULT 'none')
    ENGINE = MergeTree PARTITION BY region ORDER BY id`,
  `INSERT INTO ${DB}.${t('keyed')} (id, region, name, note, price, status, tags) VALUES
    (1, 'eu', 'a', NULL, 1.50, 'new', []), (2, 'us', 'b', 'x', 2.00, 'old', ['t'])`,
  `CREATE TABLE ${DB}.${t('dupes')} (id UInt32, label String) ENGINE = MergeTree ORDER BY id`,
  `INSERT INTO ${DB}.${t('dupes')} VALUES (1, 'a')`,
  `INSERT INTO ${DB}.${t('dupes')} VALUES (2, 'b')`,
  `INSERT INTO ${DB}.${t('dupes')} VALUES (2, 'c')`,
  `CREATE TABLE ${DB}.${t('versioned')} (id UInt32, ver UInt64, sign Int8, v String)
    ENGINE = VersionedCollapsingMergeTree(sign, ver) ORDER BY id`,
  `INSERT INTO ${DB}.${t('versioned')} VALUES (1, 1, 1, 'a')`,
  `CREATE TABLE ${DB}.${t('summing')} (id UInt32, total UInt64, label String)
    ENGINE = SummingMergeTree ORDER BY id`,
  `INSERT INTO ${DB}.${t('summing')} VALUES (1, 5, 'a')`,
  `CREATE TABLE ${DB}.${t('unsorted')} (id UInt32) ENGINE = MergeTree ORDER BY tuple()`,
  `INSERT INTO ${DB}.${t('unsorted')} VALUES (1)`,
  `CREATE TABLE ${DB}.${t('mem')} (id UInt32) ENGINE = Memory`,
  `INSERT INTO ${DB}.${t('mem')} VALUES (1)`,
  `CREATE TABLE ${DB}.${t('floatkey')} (f Float64, v String) ENGINE = MergeTree ORDER BY f`,
  `INSERT INTO ${DB}.${t('floatkey')} VALUES (1.5, 'a')`,
  `CREATE TABLE ${DB}.${t('bytes')} (k String, v String) ENGINE = MergeTree ORDER BY k`,
  `INSERT INTO ${DB}.${t('bytes')} VALUES ('plain', 'a'), ('\\\\x41', 'b'), (unhex('ff'), 'c')`,
  `CREATE VIEW ${DB}.${t('vw')} AS SELECT id, name FROM ${DB}.${t('keyed')}`,
  // Keys past 64 bits; e and f share a key, g is one less.
  `CREATE TABLE ${DB}.${t('big')} (k Int128, v String) ENGINE = MergeTree ORDER BY k`,
  `INSERT INTO ${DB}.${t('big')} VALUES ('18446744073709551617', 'e'), ('18446744073709551617', 'f'),
    ('18446744073709551616', 'g'), ('170141183460469231731687303715884105727', 'a')`,
  // The instants 2024-10-27 00:30 and 01:30 UTC both read 02:30 in Berlin.
  `CREATE TABLE ${DB}.${t('dst')} (id UInt8, ts DateTime('Europe/Berlin'), v String)
    ENGINE = MergeTree ORDER BY (id, ts)`,
  `INSERT INTO ${DB}.${t('dst')} VALUES (1, 1729989000, 'first'), (1, 1729992600, 'second'),
    (1, 1730000000, 'later')`
];

let app: TestApp;

describe.skipIf(!up)('the grid edit facts of a ClickHouse read', () => {
  beforeAll(async () => {
    await suite.create();
    for (const server of CH_SERVER_NAMES) {
      for (const sql of TABLES) await asAdmin(server, sql);
    }
  });
  afterAll(() => suite.drop());
  beforeEach(async () => {
    app = await createTestApp(`ch-edit-${Math.random().toString(36).slice(2, 8)}`);
  });
  afterEach(() => app.cleanup());

  async function profile(
    server: ChFixtureServer,
    user: ChFixtureUser = 'writer',
    database: string = DB
  ) {
    const login = CH_FIXTURE_USERS[user];
    const { id } = await app.caller.providerProfiles.create({
      profile: {
        providerId: 'clickhouse',
        name: `ch-edit-${Math.random().toString(36).slice(2, 8)}`,
        color: null,
        storeResultDocs: null,
        writeProtection: null,
        savePassword: true,
        config: {
          version: 1,
          host,
          port: CH_SERVERS[server].port,
          database,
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

  async function facts(
    connectionId: string,
    text: string,
    database: string = DB
  ): Promise<SqlResultEdit> {
    return (await read(connectionId, text, database)).state;
  }

  async function read(connectionId: string, text: string, database: string = DB) {
    const tab = await app.caller.providerTabs.create({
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
    const operationId = nextId();
    await app.caller.providerTabs.execute({
      tabId: tab.id,
      expectedRequestRevision: tab.requestRevision,
      selectionStart: 0,
      selectionEnd: 0,
      cursorOffset: 0,
      operationId
    });
    const state = await app.caller.providerMutations.editState({ tabId: tab.id, operationId });
    return { state, tabId: tab.id, operationId };
  }

  for (const server of CH_SERVER_NAMES) {
    it(`${server}: a MergeTree table with its key is editable, each column with its reason`, async () => {
      const id = await profile(server);
      const state = await facts(id, `SELECT * FROM ${t('keyed')} ORDER BY id`);
      if (!state.editable) throw new Error(state.refusal);
      expect(state.relation).toEqual({ schema: DB, name: t('keyed') });
      expect(state.rowTokens).toHaveLength(2);
      expect(state.rowRefusals).toBeUndefined();
      // SELECT * leaves the ALIAS column out.
      expect(state.columns.map((c) => [c.name, c.refusal])).toEqual([
        ['id', 'key'],
        ['region', 'partition-key'],
        ['name', null],
        ['note', null],
        ['price', null],
        ['status', null],
        ['tags', 'type'],
        ['label', null]
      ]);
      expect(state.columns.find((c) => c.name === 'status')?.enumLabels).toEqual(['new', 'old']);
      expect(state.columns.find((c) => c.name === 'label')?.hasDefault).toBe(true);
      // A key column left out of the result.
      expect(await facts(id, `SELECT name FROM ${t('keyed')}`)).toEqual({
        editable: false,
        refusal: 'key-columns'
      });
      // A computed column named in the SELECT.
      const calc = await facts(id, `SELECT id, calc FROM ${t('keyed')}`);
      expect(calc.editable && calc.columns.map((c) => c.refusal)).toEqual(['key', 'computed']);
      // A write to the database ends the snapshot.
      const before = await read(id, `SELECT * FROM ${t('keyed')}`);
      expect(before.state.editable).toBe(true);
      const write = await app.caller.providerTabs.create({
        connectionId: id,
        request: {
          version: 1,
          providerId: 'clickhouse',
          kind: 'sql',
          database: DB,
          schema: null,
          text: `INSERT INTO ${t('dupes')} VALUES (9, 'z')`,
          parameters: []
        }
      });
      await app.caller.providerTabs.execute({
        tabId: write.id,
        expectedRequestRevision: write.requestRevision,
        selectionStart: 0,
        selectionEnd: 0,
        cursorOffset: 0,
        operationId: nextId()
      });
      expect(
        await app.caller.providerMutations.editState({
          tabId: before.tabId,
          operationId: before.operationId
        })
      ).toEqual({ editable: false, refusal: 'expired' });
    }, 60_000);

    it(`${server}: shared and byte keys make their rows read-only; the engine's columns are not editable`, async () => {
      const id = await profile(server);
      const dupes = await facts(id, `SELECT * FROM ${t('dupes')} WHERE id < 9 ORDER BY id, label`);
      if (!dupes.editable) throw new Error(dupes.refusal);
      expect(Object.values(dupes.rowRefusals ?? {})).toEqual(['duplicate-key', 'duplicate-key']);
      expect(Object.keys(dupes.rowRefusals ?? {})).toEqual(dupes.rowTokens.slice(1));
      const bytes = await facts(id, `SELECT * FROM ${t('bytes')} ORDER BY v`);
      if (!bytes.editable) throw new Error(bytes.refusal);
      expect(Object.keys(bytes.rowRefusals ?? {})).toEqual(bytes.rowTokens.slice(1));
      const versioned = await facts(id, `SELECT * FROM ${t('versioned')}`);
      // VersionedCollapsingMergeTree adds its version to the sorting key: `ver` is a key column.
      expect(versioned.editable && versioned.columns.map((c) => c.refusal)).toEqual([
        'key',
        'key',
        'engine-column',
        null
      ]);
      const summing = await facts(id, `SELECT * FROM ${t('summing')}`);
      expect(summing.editable && summing.columns.map((c) => c.refusal)).toEqual([
        'key',
        'engine-column',
        null
      ]);
    }, 60_000);

    it(`${server}: a key past 64 bits is probed exactly; a key time in a repeated hour is read-only`, async () => {
      const id = await profile(server);
      // e's key is shared with f, which the read does not show; g and a are alone.
      const big = await facts(
        id,
        `SELECT * FROM ${t('big')} WHERE v IN ('a', 'e', 'g') ORDER BY v`
      );
      if (!big.editable) throw new Error(big.refusal);
      expect(Object.keys(big.rowRefusals ?? {})).toEqual([big.rowTokens[1] as string]);
      expect(Object.values(big.rowRefusals ?? {})).toEqual(['duplicate-key']);
      const dst = await facts(id, `SELECT * FROM ${t('dst')} WHERE v != 'first' ORDER BY v`);
      if (!dst.editable) throw new Error(dst.refusal);
      // "later" is editable; "second" reads 02:30, which names two instants.
      expect(dst.rowRefusals).toEqual({ [dst.rowTokens[1] as string]: 'ambiguous-key' });
    }, 60_000);

    it(`${server}: no key, a float key, a Memory table, a view, a join and a readonly user are refused`, async () => {
      const id = await profile(server);
      const refusal = async (text: string) => {
        const state = await facts(id, text);
        return state.editable ? 'editable' : state.refusal;
      };
      expect(await refusal(`SELECT * FROM ${t('unsorted')}`)).toBe('no-key');
      expect(await refusal(`SELECT * FROM ${t('floatkey')}`)).toBe('key-columns');
      expect(await refusal(`SELECT * FROM ${t('mem')}`)).toBe('engine');
      expect(await refusal(`SELECT * FROM ${t('vw')}`)).toBe('engine');
      // A plain MergeTree refuses FINAL itself (181): the shape is asked of a table that takes it.
      expect(await refusal(`SELECT * FROM ${t('versioned')} FINAL`)).toBe('shape');
      expect(
        await refusal(`SELECT a.id FROM ${t('keyed')} AS a JOIN ${t('dupes')} AS b ON a.id = b.id`)
      ).toBe('shape');
      // The readonly user has no right in a suite database, so its table is in the shared one.
      const shared = `${CH_FIXTURE_DATABASE}.${t('ro')}`;
      await asAdmin(
        server,
        `CREATE TABLE ${shared} (id UInt32, v String) ENGINE = MergeTree ORDER BY id`
      );
      try {
        const readonly = await profile(server, 'readonly', CH_FIXTURE_DATABASE);
        const state = await facts(readonly, `SELECT * FROM ${t('ro')}`, CH_FIXTURE_DATABASE);
        expect(state).toEqual({ editable: false, refusal: 'read-only' });
      } finally {
        await asAdmin(server, `DROP TABLE IF EXISTS ${shared} SYNC`).catch(() => '');
      }
    }, 60_000);

    it(`${server}: a table with a row policy is refused; a user who cannot read the policies gets a note`, async () => {
      const table = `${DB}.${t('policed')}`;
      const policy = `si09_${RUN}_policy`;
      await asAdmin(
        server,
        `CREATE TABLE ${table} (id UInt32, v String) ENGINE = MergeTree ORDER BY id`
      );
      try {
        await asAdmin(server, `INSERT INTO ${table} VALUES (1, 'hidden'), (2, 'seen')`);
        await asAdmin(
          server,
          `CREATE ROW POLICY ${policy} ON ${table} FOR SELECT USING id > 1 TO ${CH_FIXTURE_USERS.admin.user}, ${CH_FIXTURE_USERS.writer.user}`
        );
        // The admin reads system.row_policies: the edit is refused with its reason.
        const admin = await profile(server, 'admin');
        expect(await facts(admin, `SELECT * FROM ${t('policed')}`)).toEqual({
          editable: false,
          refusal: 'row-policy'
        });
        // The writer has no grant on them (ACCESS_DENIED): the edit is allowed, with the risk note.
        const writer = await profile(server);
        const edit = await read(writer, `SELECT * FROM ${t('policed')}`);
        if (!edit.state.editable) throw new Error(edit.state.refusal);
        expect(edit.state.rowTokens).toHaveLength(1);
        const column = edit.state.columns.find((c) => c.name === 'v')?.columnId as string;
        const prepared = await app.caller.providerMutations.prepare({
          tabId: edit.tabId,
          operationId: edit.operationId,
          snapshotId: edit.state.snapshotId,
          changes: [
            {
              kind: 'update',
              rowToken: edit.state.rowTokens[0] as string,
              values: { [column]: { kind: 'value', text: 'changed' } }
            }
          ]
        });
        expect(prepared.rowPolicyUnread).toBe(true);
        await app.caller.providerMutations.discard({
          tabId: edit.tabId,
          previewId: prepared.previewId
        });
      } finally {
        // A row policy belongs to the server, not to the database, so it goes here.
        await asAdmin(server, `DROP ROW POLICY IF EXISTS ${policy} ON ${table}`).catch(() => '');
      }
    }, 60_000);
  }
});
