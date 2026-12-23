import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { SqlResultEdit } from '@shared/providers/sql/sqlEdit';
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

/**
 * A key cell the grid cannot name: a NULL in a Nullable key (`allow_nullable_key`) and a key value
 * over the value bound, which the result cuts. Such a row cannot be found again by a literal, so it
 * is read-only (`unknown-key`); the other rows stay editable. The suite works in a database of its
 * own (`chSuiteDatabase`). Run with `bun run test:clickhouse`.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';
const RUN = crypto.randomUUID().slice(0, 8);
const suite = chSuiteDatabase('keys');
const DB = suite.name;
let operations = 0;
const nextId = () => `ch-keys-${RUN}-${++operations}`;

let app: TestApp;

describe.skipIf(!up)('a key cell the grid cannot name', () => {
  beforeAll(async () => {
    await suite.create();
    for (const server of CH_SERVER_NAMES) {
      await chAdmin(
        server,
        `CREATE TABLE ${DB}.nullable (k Nullable(UInt32), v String) ENGINE = MergeTree ORDER BY k SETTINGS allow_nullable_key = 1`
      );
      await chAdmin(server, `INSERT INTO ${DB}.nullable VALUES (1, 'a'), (NULL, 'b'), (2, 'c')`);
      await chAdmin(
        server,
        `CREATE TABLE ${DB}.long (k String, v String) ENGINE = MergeTree ORDER BY k`
      );
      // 'b' sorts after 'a' and the long key: a short key, then a key past 1 MiB, then a short one.
      await chAdmin(
        server,
        `INSERT INTO ${DB}.long VALUES ('a', 'first'), (concat('aa', repeat('xx', 550000)), 'cut'), ('b', 'last')`
      );
    }
  });
  afterAll(() => suite.drop());
  beforeEach(async () => {
    app = await createTestApp(`ch-keys-${Math.random().toString(36).slice(2, 8)}`);
  });
  afterEach(() => app.cleanup());

  async function profile(server: ChFixtureServer): Promise<string> {
    const login = CH_FIXTURE_USERS.writer;
    const { id } = await app.caller.providerProfiles.create({
      profile: {
        providerId: 'clickhouse',
        name: `ch-keys-${Math.random().toString(36).slice(2, 8)}`,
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

  async function facts(connectionId: string, text: string): Promise<SqlResultEdit> {
    const tab = await app.caller.providerTabs.create({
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
    const operationId = nextId();
    await app.caller.providerTabs.execute({
      tabId: tab.id,
      expectedRequestRevision: tab.requestRevision,
      selectionStart: 0,
      selectionEnd: 0,
      cursorOffset: 0,
      operationId
    });
    return app.caller.providerMutations.editState({ tabId: tab.id, operationId });
  }

  for (const server of CH_SERVER_NAMES) {
    it(`${server}: a NULL key cell and a cut key cell make their own rows read-only`, async () => {
      const id = await profile(server);
      const nullable = await facts(id, 'SELECT * FROM nullable ORDER BY v');
      if (!nullable.editable) throw new Error(`refused: ${nullable.refusal}`);
      expect(nullable.rowRefusals).toEqual({ [nullable.rowTokens[1] as string]: 'unknown-key' });
      const long = await facts(id, 'SELECT * FROM long ORDER BY k');
      if (!long.editable) throw new Error(`refused: ${long.refusal}`);
      expect(long.rowRefusals).toEqual({ [long.rowTokens[1] as string]: 'unknown-key' });
    }, 60_000);
  }
});
