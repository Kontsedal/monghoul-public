import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { ClickhouseLocator } from '@shared/providers/clickhouse/clickhouseLocator';
import { type broadcastEvent, subscribe } from '@sidecar/platform/eventBus';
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
 * What the ClickHouse tree's Drop and Clear All Rows leave behind: one receipt, which answers a
 * repeat of the operation ID with nothing run; the catalog's stale event and a listing read again;
 * and a Log table, which has no parts. The drop that `max_table_size_to_drop` blocks is in
 * `clickhouseWriteAcceptance.integration.test.ts`. The suite works in a database of its own
 * (`chSuiteDatabase`). Run with `bun run test:clickhouse`.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';
const RUN = crypto.randomUUID().slice(0, 8);
const suite = chSuiteDatabase('actions');
const DB = suite.name;
let operations = 0;
const nextId = () => `ch-effects-${RUN}-${++operations}`;

const locatorOf = (name: string): ClickhouseLocator => ({
  version: 1,
  providerId: 'clickhouse',
  kind: 'table',
  database: DB,
  name
});

type AppEvent = Parameters<typeof broadcastEvent>[0];

let app: TestApp;

describe.skipIf(!up)('the effects of the ClickHouse tree actions', () => {
  beforeAll(() => suite.create());
  afterAll(() => suite.drop());
  beforeEach(async () => {
    app = await createTestApp(`ch-effects-${Math.random().toString(36).slice(2, 8)}`);
  });
  afterEach(() => app.cleanup());

  async function profile(server: ChFixtureServer): Promise<string> {
    const login = CH_FIXTURE_USERS.writer;
    const { id } = await app.caller.providerProfiles.create({
      profile: {
        providerId: 'clickhouse',
        name: `ch-effects-${Math.random().toString(36).slice(2, 8)}`,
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

  /** The action with a fresh review token, under `operationId`. */
  async function act(
    connectionId: string,
    action: 'drop' | 'truncate',
    name: string,
    operationId = nextId()
  ) {
    const input = { connectionId, action, locator: locatorOf(name) };
    const review = await app.caller.providerActions.prepare(input);
    return app.caller.providerActions.execute({
      ...input,
      operationId,
      writeReviewToken: review.token
    });
  }

  /** The tables of the suite database as the tree lists them: their names and the coverage. */
  async function tables(connectionId: string, refresh: boolean) {
    const page = await app.caller.providerCatalog.listChildren({
      connectionId,
      providerId: 'clickhouse',
      parent: { version: 1, providerId: 'clickhouse', kind: 'database', database: DB },
      pageSize: 200,
      refresh,
      showSystem: false,
      kinds: ['table']
    });
    if (!('providerId' in page) || page.providerId !== 'clickhouse') throw new Error('no page');
    return { names: page.items.map((item) => item.name), coverage: page.coverage };
  }

  const rows = (server: ChFixtureServer, name: string) =>
    chAdmin(server, `SELECT count() FROM ${DB}.${name}`).then(Number);

  for (const server of CH_SERVER_NAMES) {
    describe(server, () => {
      it('Clear All Rows keeps one receipt: a repeat of its operation ID runs nothing', async () => {
        const name = `merge_${server}`;
        await chAdmin(
          server,
          `CREATE TABLE ${DB}.${name} (id UInt64) ENGINE = MergeTree ORDER BY id`
        );
        await chAdmin(server, `INSERT INTO ${DB}.${name} VALUES (1), (2)`);
        const connectionId = await profile(server);
        const operationId = nextId();
        expect(await act(connectionId, 'truncate', name, operationId)).toMatchObject({
          operationId,
          status: 'success'
        });
        expect(app.runtime.writeReceipts.get(operationId)).toMatchObject({
          phase: 'committed',
          connectionId
        });
        expect(await rows(server, name)).toBe(0);
        // New rows, then the same ID with a new token: the receipt answers, the rows stay.
        await chAdmin(server, `INSERT INTO ${DB}.${name} VALUES (3)`);
        expect(await act(connectionId, 'truncate', name, operationId)).toMatchObject({
          operationId,
          status: 'success'
        });
        expect(await rows(server, name)).toBe(1);
      }, 60_000);

      it('Drop marks the catalog stale: the tree hears it, and the listing says so', async () => {
        const name = `doomed_${server}`;
        await chAdmin(
          server,
          `CREATE TABLE ${DB}.${name} (id UInt64) ENGINE = MergeTree ORDER BY id`
        );
        const connectionId = await profile(server);
        expect((await tables(connectionId, true)).names).toContain(name);
        const seen: AppEvent[] = [];
        const stop = subscribe((event) => seen.push(event));
        let answer: Awaited<ReturnType<typeof act>>;
        try {
          answer = await act(connectionId, 'drop', name);
        } finally {
          stop();
        }
        expect(answer.status).toBe('success');
        expect(seen).toContainEqual({
          type: 'providerCatalog:invalidate',
          payload: { connectionId, listing: 'clickhouse', parentKey: '', ddl: true }
        });
        // A ClickHouse write names no database: every database of the connection heard it.
        expect(seen).toContainEqual({
          type: 'providerData:changed',
          payload: { connectionId, operationId: answer.operationId }
        });
        // The cached listing says it is stale, so the tree reads it again; then the table is gone.
        expect((await tables(connectionId, false)).coverage).toBe('stale');
        expect((await tables(connectionId, true)).names).not.toContain(name);
      }, 60_000);

      it('a Log table clears and drops', async () => {
        const name = `log_${server}`;
        await chAdmin(server, `CREATE TABLE ${DB}.${name} (id UInt64, v String) ENGINE = Log`);
        await chAdmin(server, `INSERT INTO ${DB}.${name} VALUES (1, 'a'), (2, 'b')`);
        const connectionId = await profile(server);
        expect(await act(connectionId, 'truncate', name)).toMatchObject({ status: 'success' });
        expect(await rows(server, name)).toBe(0);
        expect(await act(connectionId, 'drop', name)).toMatchObject({ status: 'success' });
        expect(await chAdmin(server, `EXISTS TABLE ${DB}.${name}`)).toBe('0');
      }, 60_000);
    });
  }
});
