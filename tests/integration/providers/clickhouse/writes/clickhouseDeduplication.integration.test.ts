import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { writeSettings } from '@sidecar/providers/clickhouse/writes/clickhouseWrites';
import {
  CH_FIXTURE_USERS,
  CH_SERVER_NAMES,
  CH_SERVERS,
  type ChFixtureServer,
  chFixtureHost,
  chSuiteDatabase,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';

/**
 * What an INSERT's deduplication token does: the write sends the operation ID as
 * `insert_deduplication_token` with `async_insert = 0`. A MergeTree table drops the second INSERT
 * of a token only when it keeps a deduplication window (`non_replicated_deduplication_window`); a
 * table with none keeps both. So the run-once rule of a write rests on the receipt, and the token
 * is a second guard where the table has a window.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';
const RUN = crypto.randomUUID().slice(0, 8);
const suite = chSuiteDatabase('dedup');
const DB = suite.name;
const WINDOW = `dedup_window_${RUN}`;
const NO_WINDOW = `dedup_none_${RUN}`;

async function send(
  server: ChFixtureServer,
  query: string,
  settings: Record<string, string | number> = {}
): Promise<string> {
  const admin = CH_FIXTURE_USERS.admin;
  const url = new URL(`http://${host}:${CH_SERVERS[server].port}/`);
  for (const [name, value] of Object.entries(settings)) url.searchParams.set(name, String(value));
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'X-ClickHouse-User': admin.user, 'X-ClickHouse-Key': admin.password },
    body: query
  });
  const text = await response.text();
  if (!response.ok) throw new Error(text);
  return text.trim();
}

describe.skipIf(!up)('the deduplication token of an INSERT', () => {
  beforeAll(() => suite.create());
  afterAll(() => suite.drop());

  for (const server of CH_SERVER_NAMES) {
    describe(server, () => {
      beforeAll(async () => {
        await send(
          server,
          `CREATE TABLE ${DB}.${WINDOW} (id UInt64) ENGINE = MergeTree ORDER BY id SETTINGS non_replicated_deduplication_window = 100`
        );
        await send(
          server,
          `CREATE TABLE ${DB}.${NO_WINDOW} (id UInt64) ENGINE = MergeTree ORDER BY id`
        );
      });

      const insertTwice = async (table: string, operationId: string) => {
        const settings = writeSettings({ command: 'INSERT', operationId }, 30_000);
        for (let i = 0; i < 2; i += 1) {
          await send(server, `INSERT INTO ${DB}.${table} VALUES (1), (2)`, settings);
        }
        return Number(await send(server, `SELECT count() FROM ${DB}.${table}`));
      };

      it("the app's write settings drop the second INSERT of a token on a table with a window", async () => {
        expect(await insertTwice(WINDOW, `op-${RUN}-a`)).toBe(2);
      });

      it('a table with no window keeps both: the receipt is the run-once rule', async () => {
        expect(await insertTwice(NO_WINDOW, `op-${RUN}-b`)).toBe(4);
      });
    });
  }
});
