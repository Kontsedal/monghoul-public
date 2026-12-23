import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { FORMAT_SQL_MAX_DEPTH } from '@shared/providers/sql/formatSql';
import {
  CH_FIXTURE_DATABASE,
  CH_FIXTURE_USERS,
  CH_SERVERS,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  fixtureHost,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * Format on open through the sidecar: a new draft the user opens stores its text formatted,
 * Browse's SELECT list on few lines, and a text the guard refuses or the formatter cannot read as
 * it was. No run.
 */

const pgUp = await postgresFixtureUp();
const chUp = await clickhouseFixtureUp();

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`format-open-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

async function postgresqlProfile(): Promise<string> {
  const role = FIXTURE_ROLES.reader;
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `format-${Math.random().toString(36).slice(2, 8)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host: fixtureHost(),
        port: FIXTURE_SERVERS.pg18.port,
        database: FIXTURE_DATABASE,
        username: role.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: 'read-only'
      },
      secrets: {
        password: { action: 'set', value: role.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

async function clickhouseProfile(): Promise<string> {
  const user = CH_FIXTURE_USERS.reader;
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'clickhouse',
      name: `format-ch-${Math.random().toString(36).slice(2, 8)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host: chFixtureHost(),
        port: CH_SERVERS.ch268.port,
        database: CH_FIXTURE_DATABASE,
        username: user.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: 'read-only'
      },
      secrets: {
        password: { action: 'set', value: user.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

async function opened(
  connectionId: string,
  providerId: 'postgresql' | 'clickhouse',
  text: string
): Promise<string> {
  const tab = await app.caller.providerTabs.create({
    connectionId,
    format: true,
    request: {
      version: 1,
      providerId,
      kind: 'sql',
      database: providerId === 'clickhouse' ? CH_FIXTURE_DATABASE : FIXTURE_DATABASE,
      schema: null,
      text,
      parameters: []
    }
  });
  return tab.request.text;
}

describe.skipIf(!pgUp)('format on open, PostgreSQL', () => {
  it('formats a draft, with its operators, casts and parameters whole', async () => {
    const id = await postgresqlProfile();
    expect(
      await opened(id, 'postgresql', "select a,b::int from t where x=-1 and d->>'k' = $1")
    ).toBe("select\n  a,\n  b::int\nfrom\n  t\nwhere\n  x = -1\n  and d ->> 'k' = $1");
  });

  it('keeps a text the guard refuses, one it cannot read, and one nested too deep', async () => {
    const id = await postgresqlProfile();
    for (const text of [
      "select N'abc'",
      "select 'a'\n'b'",
      "select 'open",
      `select ${'('.repeat(FORMAT_SQL_MAX_DEPTH + 1)}1${')'.repeat(FORMAT_SQL_MAX_DEPTH + 1)}`
    ]) {
      expect(await opened(id, 'postgresql', text)).toBe(text);
    }
  });

  it("lays Browse's columns out on few lines", async () => {
    const id = await postgresqlProfile();
    const browse = async () =>
      (
        await app.caller.providerTabs.create({
          connectionId: id,
          format: true,
          browse: {
            version: 1,
            providerId: 'postgresql',
            kind: 'table',
            database: FIXTURE_DATABASE,
            schema: 'public',
            name: 'write_target'
          } as never
        })
      ).request.text;
    // The first Browse has no stored description: `SELECT *`, while a describe runs behind it.
    expect(await browse()).toBe('SELECT\n  *\nFROM\n  "public"."write_target"');
    const columns = 'SELECT\n  "id", "v", "pad"\nFROM\n  "public"."write_target"\nORDER BY\n  "id"';
    const deadline = Date.now() + 15_000;
    let text = '';
    while (Date.now() < deadline && text !== columns) {
      await Bun.sleep(200);
      text = await browse();
    }
    expect(text).toBe(columns);
  });
});

describe.skipIf(!chUp)('format on open, ClickHouse', () => {
  it("keeps ClickHouse's own operators, and refuses t.1 written as t .1", async () => {
    const id = await clickhouseProfile();
    expect(await opened(id, 'clickhouse', 'select x!=-1, arrayMap(y -> y, a) from t')).toBe(
      'select\n  x != -1,\n  arrayMap(y -> y, a)\nfrom\n  t'
    );
    expect(await opened(id, 'clickhouse', 'select tuple(1, 2).1 from t')).toBe(
      'select tuple(1, 2).1 from t'
    );
  });
});
