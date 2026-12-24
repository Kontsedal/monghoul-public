import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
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
 * The catalog rows of PostgreSQL on the fixture: a first page that reads the server is one
 * `catalog.list` row from the user and the sidebar, with the parent; a later page and a cache read
 * write none; a describe writes a row only when the Details window asks for it (`log`); a listing
 * that fails is one `error` row.
 */

const up = await postgresFixtureUp();
const READER = FIXTURE_ROLES.reader;

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-catalog-log-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

async function profile(password: string = READER.password): Promise<string> {
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: 'Catalog log',
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config: {
        version: 1,
        host: fixtureHost(),
        port: FIXTURE_SERVERS.pg18.port,
        database: FIXTURE_DATABASE,
        username: READER.user,
        tls: { mode: 'disable' },
        connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
        queryTimeoutMs: 30_000,
        resultCap: 1000,
        accessMode: 'read-only'
      },
      secrets: {
        password: { action: 'set', value: password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

const schema = (name: string, database = FIXTURE_DATABASE) =>
  ({ version: 1, providerId: 'postgresql', kind: 'schema', database, schema: name }) as const;

function list(
  connectionId: string,
  parent: ReturnType<typeof schema>,
  options: { refresh?: boolean; nextToken?: string; pageSize?: number } = {}
) {
  return app.caller.providerCatalog.listChildren({
    connectionId,
    providerId: 'postgresql',
    parent,
    pageSize: options.pageSize ?? 1,
    refresh: options.refresh ?? true,
    showSystem: false,
    ...(options.nextToken ? { nextToken: options.nextToken } : {})
  });
}

async function catalogRows() {
  const page = await app.caller.operationLogs.listActivities({
    filter: { categories: ['catalog'], mode: 'all' },
    pageSize: 200
  });
  return page.rows.reverse();
}

describe.skipIf(!up)('the catalog rows of PostgreSQL', () => {
  it('a first server page is one list row; a later page and a cache read write none', async () => {
    const connectionId = await profile();
    const first = await list(connectionId, schema('MiXeD'));
    const token = 'nextToken' in first ? first.nextToken : null;
    expect(token).toBeString();
    await list(connectionId, schema('MiXeD'), { nextToken: token ?? undefined });
    await list(connectionId, schema('MiXeD'), { refresh: false });

    const rows = await catalogRows();
    expect(rows.map((row) => [row.action, row.state, row.origin, row.source])).toEqual([
      ['list', 'success', 'user', 'sidebar']
    ]);
    expect(rows[0]).toMatchObject({ connectionId, providerId: 'postgresql' });
    expect(JSON.stringify(rows[0])).toContain('MiXeD');
  });

  it('a describe writes a row only when the Details window asks for it', async () => {
    const connectionId = await profile();
    const locator = {
      version: 1,
      providerId: 'postgresql',
      kind: 'table',
      database: FIXTURE_DATABASE,
      schema: 'MiXeD',
      name: 'Orders'
    } as const;
    await app.caller.providerCatalog.describe({ connectionId, providerId: 'postgresql', locator });
    await app.caller.providerCatalog.describe({
      connectionId,
      providerId: 'postgresql',
      locator,
      log: true
    });
    const rows = await catalogRows();
    expect(rows.map((row) => [row.action, row.state])).toEqual([['describe', 'success']]);
  });

  it('a listing that fails is one error row', async () => {
    const connectionId = await profile();
    await list(connectionId, schema('public', 'no_such_database_rl05')).catch(() => undefined);
    const rows = await catalogRows();
    expect(rows.map((row) => [row.action, row.state])).toEqual([['list', 'error']]);
  });

  it("a refused login keeps no user in the catalog row, and its open is the row's child", async () => {
    const connectionId = await profile('wrong-password-rl05');
    await list(connectionId, schema('MiXeD')).catch(() => undefined);
    const [row] = await catalogRows();
    expect(row).toMatchObject({ action: 'list', state: 'error' });
    const detail = await app.caller.operationLogs.getActivity({ logId: row?.logId ?? '' });
    const text = JSON.stringify(detail);
    expect(text).not.toContain(READER.user);
    expect(text).not.toContain('wrong-password-rl05');
    const opens = await app.caller.operationLogs.listActivities({
      filter: { categories: ['connection'], mode: 'all' },
      pageSize: 50
    });
    expect(
      opens.rows.map((open) => [open.action, open.origin, open.source, open.parentOperationId])
    ).toEqual([['open', 'user', 'sidebar', row?.operationId ?? null]]);
  });
});
