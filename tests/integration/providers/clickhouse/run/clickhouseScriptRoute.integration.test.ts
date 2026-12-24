import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { ProviderQueryTab, ProviderRunAnswer } from '@shared/providers/providerTab';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import { decodeSqlResult } from '@sidecar/providers/sql/run/sqlResultCodecs';
import { rejection } from '@tests/helpers/rejection';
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
import type { TRPCError } from '@trpc/server';

/**
 * Run script of a ClickHouse draft through the route: every statement in order, one request
 * each, each grid kept, each write with its own receipt; a stop at the first error and On error
 * Continue; a refused statement refuses the script before anything runs; and a Stop during a
 * statement. Run with `bun run test:clickhouse`.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';
const RUN = crypto.randomUUID().slice(0, 8);
const suite = chSuiteDatabase('script');
const DB = suite.name;
const TABLE = `ud124_${RUN}`;
let operations = 0;
const nextId = () => `ch-script-${RUN}-${++operations}`;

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

const statuses = (result: SqlResult) => result.script?.steps.map((step) => step.status);

describe.skipIf(!up)('a ClickHouse script through Run script', () => {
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
        app = await createTestApp(`ch-script-${Math.random().toString(36).slice(2, 8)}`);
        await asAdmin(server, `TRUNCATE TABLE ${DB}.${TABLE}`);
      });
      afterEach(() => app.cleanup());

      async function profile(): Promise<string> {
        const login = CH_FIXTURE_USERS.writer;
        const { id } = await app.caller.providerProfiles.create({
          profile: {
            providerId: 'clickhouse',
            name: `ch-script-${Math.random().toString(36).slice(2, 8)}`,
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

      async function draft(text: string): Promise<ProviderQueryTab> {
        return app.caller.providerTabs.create({
          connectionId: await profile(),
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

      const script = (
        tab: ProviderQueryTab,
        options: { operationId?: string; onError?: 'stop' | 'continue' } = {}
      ): Promise<ProviderRunAnswer> =>
        app.caller.providerTabs.executeScript({
          tabId: tab.id,
          expectedRequestRevision: tab.requestRevision,
          selectionStart: 0,
          selectionEnd: 0,
          cursorOffset: 0,
          operationId: options.operationId ?? nextId(),
          ...(options.onError ? { onError: options.onError } : {})
        });

      const resultOf = (answer: ProviderRunAnswer) => answer.result as SqlResult;
      const count = () => asAdmin(server, `SELECT count() FROM ${DB}.${TABLE}`);

      it('runs every statement in order, keeps each grid, commits a write with its receipt', async () => {
        const tab = await draft(
          `SELECT 1 AS a;\nINSERT INTO ${TABLE} VALUES (1, 'a'), (2, 'b');\nSELECT count() AS n FROM ${TABLE}`
        );
        const answer = await script(tab);
        expect(answer.status).toBe('success');
        const result = resultOf(answer);
        expect(statuses(result)).toEqual(['success', 'success', 'success']);
        expect(result.script?.steps[1]).toMatchObject({
          command: 'INSERT',
          writeOutcome: 'committed',
          affectedRows: '2'
        });
        expect(
          result.script?.results.map((one) => one.payload?.kind === 'tabular' && one.payload.rows)
        ).toEqual([[['1']], [['2']]]);
        expect(decodeSqlResult(result)).toEqual(result as never);
        expect(await count()).toBe('2');
      });

      it('stops at the first error, and On error Continue runs the statements after it', async () => {
        const text = `SELECT 1;\nSELECT throwIf(1);\nINSERT INTO ${TABLE} VALUES (3, 'c')`;
        const stopped = resultOf(await script(await draft(text)));
        expect(statuses(stopped)).toEqual(['success', 'error', 'skipped']);
        expect(stopped.error?.message).toMatch(/^Statement 2 of the script: /);
        expect(await count()).toBe('0');
        const going = resultOf(await script(await draft(text), { onError: 'continue' }));
        expect(statuses(going)).toEqual(['success', 'error', 'success']);
        expect(await count()).toBe('1');
      });

      it('a refused statement refuses the script, and nothing runs', async () => {
        const tab = await draft(`INSERT INTO ${TABLE} VALUES (4, 'd');\nSYSTEM SHUTDOWN`);
        const error = await rejection<TRPCError>(script(tab));
        expect(error.code).toBe('BAD_REQUEST');
        expect(error.message).toMatch(/^Statement 2 of the script: /);
        expect(await count()).toBe('0');
      });

      it('a Stop ends the running statement and skips the rest', async () => {
        // The read tests' slow statement: sleepEachRow stops at the server's 3-second block cap.
        const tab = await draft(
          'SELECT 1;\nSELECT count() FROM numbers(100000000000) WHERE sipHash64(number) = 0;\nSELECT 3'
        );
        const operationId = nextId();
        const running = script(tab, { operationId });
        // The second statement runs when the server lists it.
        for (let i = 0; i < 400; i++) {
          const listed = await asAdmin(
            server,
            "SELECT count() FROM system.processes WHERE query LIKE '%sipHash64(number) = 0%' AND query NOT LIKE '%system.processes%'"
          );
          if (listed !== '0') break;
          await Bun.sleep(25);
        }
        expect(await app.caller.tab.stopOperation({ operationId })).toEqual({ stopped: true });
        const result = resultOf(await running);
        expect(result.status).toBe('cancelled');
        expect(statuses(result)).toEqual(['success', 'cancelled', 'skipped']);
        expect(decodeSqlResult(result)).toEqual(result as never);
      });
    });
  }
});
