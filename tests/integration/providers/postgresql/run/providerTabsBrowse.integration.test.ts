import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import type { PostgresqlRelationLocator } from '@shared/providers/providerTab';
import { rejection } from '@tests/helpers/rejection';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * Browse makes a read draft on the fixture: the draft opens at once from the stored description, or
 * with `SELECT *` when none is stored, and a describe in the background stores the relation's
 * description for the next Browse, which takes the description's SELECT. The route runs nothing.
 * The SELECT texts are the ones `catalogDescribe.integration.test.ts` holds for the same relations.
 */

const up = await postgresFixtureUp();

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-browse-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

type TrpcError = { code: string; message: string };

async function profile(): Promise<string> {
  const config: PostgresqlConfig = {
    version: 1,
    host: '127.0.0.1',
    port: FIXTURE_SERVERS.pg18.port,
    database: FIXTURE_DATABASE,
    username: FIXTURE_ROLES.reader.user,
    tls: { mode: 'disable' },
    connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-only'
  };
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `browse-${Math.random().toString(36).slice(2, 6)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config,
      secrets: {
        password: { action: 'set', value: FIXTURE_ROLES.reader.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

/** Waits until the background describes stored `count` descriptions of the profile. */
async function descriptionsStored(connectionId: string, count: number): Promise<void> {
  const deadline = Date.now() + 15_000;
  const rows = () =>
    app.sqlite
      .query('SELECT count(*) AS n FROM provider_descriptions WHERE connection_id = ?')
      .get(connectionId) as { n: number };
  while (rows().n < count) {
    if (Date.now() > deadline) throw new Error('no description was stored');
    await Bun.sleep(25);
  }
}

const at = (kind: PostgresqlRelationLocator['kind'], schema: string, name: string) =>
  ({
    version: 1,
    providerId: 'postgresql',
    kind,
    database: FIXTURE_DATABASE,
    schema,
    name
  }) as PostgresqlRelationLocator;

describe.skipIf(!up)('Browse makes a read draft', () => {
  it("a table's draft holds its SELECT, its target and its source, and nothing ran", async () => {
    const connectionId = await profile();
    const locator = at('table', 'describe', 'keyed');
    // Nothing stored yet: every column, at once.
    const first = await app.caller.providerTabs.create({ connectionId, browse: locator });
    expect(first.request.text).toBe('SELECT * FROM "describe"."keyed"');
    await descriptionsStored(connectionId, 1);
    const tab = await app.caller.providerTabs.create({ connectionId, browse: locator });
    expect(tab).toMatchObject({
      type: 'provider-query',
      title: 'keyed',
      requestRevision: 1,
      originResource: locator,
      request: {
        database: FIXTURE_DATABASE,
        schema: 'describe',
        text: 'SELECT "id", "region", "code", "email", "total", "doubled", "pa", "pb" FROM "describe"."keyed" ORDER BY "region", "id"',
        parameters: []
      }
    });
    expect(app.operationsModel.getAll().filter((op) => op.tabId === tab.id)).toEqual([]);
    // The stored row keeps the source.
    const stored = await app.caller.tab.get({ id: tab.id });
    expect(stored).toMatchObject({ type: 'provider-query', originResource: locator });
    expect(app.sqlite.query('SELECT 1 FROM tab_results WHERE tab_id = ?').all(tab.id)).toEqual([]);
  });

  it('a quoted name, a view, and a given title', async () => {
    const connectionId = await profile();
    const browse = () =>
      app.caller.providerTabs.create({
        connectionId,
        browse: at('table', 'a.b', 'has space "and quote"')
      });
    expect((await browse()).request.text).toBe('SELECT * FROM "a.b"."has space ""and quote"""');
    await descriptionsStored(connectionId, 1);
    const quoted = await browse();
    expect(quoted.request.text).toBe('SELECT "id" FROM "a.b"."has space ""and quote"""');
    expect(quoted.title).toBe('has space "and quote"');
    const view = await app.caller.providerTabs.create({
      connectionId,
      browse: at('view', 'describe', 'keyed_view'),
      title: 'Orders view'
    });
    expect(view).toMatchObject({ title: 'Orders view', originResource: { kind: 'view' } });
    expect(view.request.text).toStartWith('SELECT ');
  });

  it('a relation the stored description says Browse cannot read opens SELECT *', async () => {
    const connectionId = await profile();
    const lazy = () =>
      app.caller.providerTabs.create({
        connectionId,
        browse: at('materialized-view', 'describe', 'lazy_mat')
      });
    expect((await lazy()).request.text).toBe('SELECT * FROM "describe"."lazy_mat"');
    await descriptionsStored(connectionId, 1);
    // The stored part says "unavailable": the draft still opens, and the run gives the reason.
    expect((await lazy()).request.text).toBe('SELECT * FROM "describe"."lazy_mat"');
  });

  it('a missing relation and an unreachable server open the draft, and the run says why', async () => {
    const connectionId = await profile();
    const missing = await app.caller.providerTabs.create({
      connectionId,
      browse: at('table', 'describe', 'nope')
    });
    expect(missing.request.text).toBe('SELECT * FROM "describe"."nope"');
    const answer = await app.caller.providerTabs.execute({
      tabId: missing.id,
      expectedRequestRevision: missing.requestRevision,
      selectionStart: 0,
      selectionEnd: 0,
      cursorOffset: 0,
      operationId: `browse-missing-${Math.random().toString(36).slice(2, 8)}`
    });
    expect(answer.status).toBe('error');
    // A server no one answers on: the draft still opens at once.
    const { id: away } = await app.caller.providerProfiles.create({
      profile: {
        providerId: 'postgresql',
        name: `away-${Math.random().toString(36).slice(2, 6)}`,
        color: null,
        storeResultDocs: null,
        writeProtection: null,
        savePassword: true,
        config: {
          version: 1,
          host: '127.0.0.1',
          port: 1,
          database: FIXTURE_DATABASE,
          username: 'nobody',
          tls: { mode: 'disable' },
          connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
          queryTimeoutMs: 30_000,
          resultCap: 1000,
          accessMode: 'read-only'
        },
        secrets: {
          password: { action: 'set', value: 'x', persist: true },
          sshPassword: { action: 'keep' }
        }
      }
    });
    const started = Date.now();
    const tab = await app.caller.providerTabs.create({
      connectionId: away,
      browse: at('table', 'public', 'orders')
    });
    expect(tab.request.text).toBe('SELECT * FROM "public"."orders"');
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe.skipIf(!up)('Open table names the one relation of a result', () => {
  let ids = 0;
  /** A draft of `text`, run once; answers the tab and the run's operation. */
  async function ran(connectionId: string, text: string) {
    const tab = await app.caller.providerTabs.create({
      connectionId,
      request: {
        version: 1,
        providerId: 'postgresql',
        kind: 'sql',
        database: FIXTURE_DATABASE,
        schema: null,
        text,
        parameters: []
      }
    });
    const operationId = `open-table-${++ids}-${Math.random().toString(36).slice(2, 6)}`;
    const answer = await app.caller.providerTabs.execute({
      tabId: tab.id,
      expectedRequestRevision: tab.requestRevision,
      selectionStart: 0,
      selectionEnd: 0,
      cursorOffset: 0,
      operationId
    });
    expect(answer.status).toBe('success');
    return { tabId: tab.id, operationId };
  }

  it('a table, a view, a materialized view and a partitioned table, each as itself', async () => {
    const connectionId = await profile();
    for (const [text, locator] of [
      ['SELECT * FROM catalog.plain', at('table', 'catalog', 'plain')],
      ['SELECT id FROM catalog.plain_view', at('view', 'catalog', 'plain_view')],
      ['SELECT id FROM catalog.plain_mat', at('materialized-view', 'catalog', 'plain_mat')],
      ['SELECT id, at FROM catalog.parted', at('table', 'catalog', 'parted')],
      // A join whose columns all come from one table opens that table.
      [
        'SELECT p.id FROM catalog.plain p JOIN catalog.plain_mat m USING (id)',
        at('table', 'catalog', 'plain')
      ]
    ] as const) {
      const run = await ran(connectionId, text);
      expect(await app.caller.providerTabs.sourceRelation(run), text).toEqual(locator);
    }
  });

  it('a join of two relations, a computed column and no table offer none', async () => {
    const connectionId = await profile();
    for (const text of [
      'SELECT p.id, v.id FROM catalog.plain p JOIN catalog.plain_view v USING (id)',
      'SELECT id, id + 1 AS next FROM catalog.plain',
      'SELECT 1 AS one'
    ]) {
      const run = await ran(connectionId, text);
      const error = await rejection<TrpcError>(app.caller.providerTabs.sourceRelation(run));
      expect(error, text).toMatchObject({
        code: 'BAD_REQUEST',
        message: 'The result does not come from one table.'
      });
    }
  });

  it('a result a later run replaced is refused, and nothing opens', async () => {
    const connectionId = await profile();
    const first = await ran(connectionId, 'SELECT * FROM catalog.plain');
    const error = await rejection<TrpcError>(
      app.caller.providerTabs.sourceRelation({ ...first, operationId: 'another-run' })
    );
    expect(error).toMatchObject({
      code: 'CONFLICT',
      message: 'The result changed: the query ran again. Open the table from the new result.'
    });
  });
});
