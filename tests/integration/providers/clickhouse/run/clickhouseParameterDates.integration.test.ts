import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { clickhouseDateCodecOf } from '@shared/providers/clickhouse/clickhouseDateText';
import { type SqlResult, tabularOf } from '@shared/providers/sql/sqlResult';
import {
  CH_FIXTURE_DATABASE,
  CH_FIXTURE_USERS,
  CH_SERVER_NAMES,
  CH_SERVERS,
  type ChFixtureServer,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The calendar's text of ClickHouse's date types: the text the strip's calendar writes for a picked
 * instant binds as `{v:Type}` on both servers, and the server's text of the value reads back
 * through the same form to the same instant. Read-only.
 */

const up = await clickhouseFixtureUp();
const host = up ? chFixtureHost() : '127.0.0.1';

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`ch-pdates-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

async function profileOf(server: ChFixtureServer): Promise<string> {
  const credentials = CH_FIXTURE_USERS.reader;
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'clickhouse',
      name: `ch-pdates-${server}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host,
        port: CH_SERVERS[server].port,
        database: CH_FIXTURE_DATABASE,
        username: credentials.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: 5000,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: 'read-only'
      },
      secrets: {
        password: { action: 'set', value: credentials.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

async function shownValue(connectionId: string, type: string, text: string): Promise<unknown> {
  const tab = await app.caller.providerTabs.create({
    connectionId,
    request: {
      version: 1,
      providerId: 'clickhouse',
      kind: 'sql',
      database: CH_FIXTURE_DATABASE,
      schema: null,
      text: `SELECT {v:${type}} AS v`,
      parameters: [{ name: 'v', typeOid: null, text }]
    }
  });
  const answer = await app.caller.providerTabs.execute({
    tabId: tab.id,
    expectedRequestRevision: tab.requestRevision,
    selectionStart: 0,
    selectionEnd: 0,
    cursorOffset: 0,
    operationId: `ch-pdates-${crypto.randomUUID().slice(0, 8)}`
  });
  const result = answer.result as SqlResult;
  const table = tabularOf(result);
  if (!table) throw new Error(JSON.stringify(result.error));
  return table.rows[0]?.[0];
}

/** A picked instant: its UTC parts are the wall clock the calendar shows. */
const PICKED = new Date(Date.UTC(2026, 9, 28, 13, 45, 7, 123));

/** The type, the text the calendar writes for `PICKED` (or a typed text), and the server's text. */
const CASES: Array<[type: string, text: string | null, back: string]> = [
  ['Date', null, '2026-10-28'],
  ['Date32', '1950-01-02', '1950-01-02'],
  ['DateTime', null, '2026-10-28 13:45:07'],
  ["DateTime('UTC')", null, '2026-10-28 13:45:07'],
  // The text is the wall clock in the type's zone, so the server shows it as written.
  ["DateTime('Asia/Tokyo')", null, '2026-10-28 13:45:07'],
  ['DateTime64(0)', null, '2026-10-28 13:45:07'],
  ['DateTime64(1)', null, '2026-10-28 13:45:07.1'],
  ['DateTime64(3)', null, '2026-10-28 13:45:07.123'],
  // Fewer digits than the precision: the server pads them.
  ["DateTime64(6, 'UTC')", null, '2026-10-28 13:45:07.123000'],
  ["DateTime64(6, 'UTC')", '2026-10-28 13:45:07.123456', '2026-10-28 13:45:07.123456'],
  ["Nullable(DateTime64(3, 'UTC'))", null, '2026-10-28 13:45:07.123'],
  ['LowCardinality(Nullable(Date))', null, '2026-10-28']
];

for (const server of CH_SERVER_NAMES) {
  describe.skipIf(!up)(`the date forms on ClickHouse ${server}`, () => {
    it("binds the calendar's text and reads the server's back to the same instant", async () => {
      const id = await profileOf(server);
      for (const [type, typed, back] of CASES) {
        const codec = clickhouseDateCodecOf(type);
        if (!codec) throw new Error(`no form for ${type}`);
        const text = typed ?? codec.format(PICKED);
        const shown = await shownValue(id, type, text);
        expect({ type, shown }).toEqual({ type, shown: back });
        // The server's text reads through the same form, and a pick keeps its own fraction.
        const read = codec.parse(String(shown));
        expect({ type, read: read?.getTime() }).toEqual({
          type,
          read: codec.parse(text)?.getTime()
        });
        expect(codec.format(read as Date, String(shown))).toBe(String(shown));
      }
    });
  });
}
