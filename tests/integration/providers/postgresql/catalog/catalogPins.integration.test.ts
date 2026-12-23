import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import type { PostgresqlPin } from '@shared/providers/postgresql/postgresqlPin';
import { subscribe } from '@sidecar/platform/eventBus';
import { rejection } from '@tests/helpers/rejection';
import {
  FIXTURE_CONNECT_TIMEOUT_MS,
  FIXTURE_DATABASE,
  FIXTURE_ROLES,
  FIXTURE_SERVERS,
  fixtureConfig,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import pg from 'pg';

/**
 * PostgreSQL pins through the routes: a pin and its sidebar node, a group or status row refused, a
 * dropped and a renamed table that leave the pin unavailable and never point it at a guessed name,
 * and a profile delete that removes its pins.
 */

const up = await postgresFixtureUp();
const SCHEMA = 'sa_s08_pins';

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-pins-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

/** An admin client on 18 that makes and drops the case's own schema. */
let admin: pg.Client;
beforeAll(async () => {
  if (!up) return;
  admin = new pg.Client(fixtureConfig('pg18', 'admin'));
  await admin.connect();
  await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await admin.query(`CREATE SCHEMA ${SCHEMA}`);
  await admin.query(`CREATE TABLE ${SCHEMA}.t (id integer)`);
});
afterAll(async () => {
  if (!admin) return;
  await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await admin.end();
});

type TrpcError = { code: string; message: string; cause?: { code?: string } };

async function profile() {
  const config: PostgresqlConfig = {
    version: 1,
    host: '127.0.0.1',
    port: FIXTURE_SERVERS.pg18.port,
    database: FIXTURE_DATABASE,
    username: FIXTURE_ROLES.admin.user,
    tls: { mode: 'disable' },
    connectTimeoutMs: FIXTURE_CONNECT_TIMEOUT_MS,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-only'
  };
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name: `pins-${Math.random().toString(36).slice(2, 6)}`,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: true,
      config,
      secrets: {
        password: { action: 'set', value: FIXTURE_ROLES.admin.password, persist: true },
        sshPassword: { action: 'keep' }
      }
    }
  });
  return id;
}

const table = (name: string): PostgresqlLocator => ({
  version: 1,
  providerId: 'postgresql',
  kind: 'table',
  database: FIXTURE_DATABASE,
  schema: SCHEMA,
  name
});

const schemaLocator = {
  version: 1,
  providerId: 'postgresql',
  kind: 'schema',
  database: FIXTURE_DATABASE,
  schema: SCHEMA
} as const;

/** One refresh of the case schema's tables, so the cache knows what exists. */
async function refresh(connectionId: string) {
  let nextToken: string | undefined;
  do {
    const page = await app.caller.providerCatalog.listChildren({
      connectionId,
      providerId: 'postgresql',
      parent: schemaLocator,
      pageSize: 200,
      refresh: true,
      showSystem: false,
      kinds: ['table'],
      ...(nextToken ? { nextToken } : {})
    });
    nextToken = ('providerId' in page ? page.nextToken : null) ?? undefined;
  } while (nextToken);
}

const pgPins = async () =>
  (await app.caller.providerCatalog.listPins()).filter(
    (pin): pin is PostgresqlPin => 'providerId' in pin && pin.providerId === 'postgresql'
  );

describe.skipIf(!up)('PostgreSQL pins through the routes', () => {
  it('a pin, its pinned_resource node, the event, and an unpin', async () => {
    const id = await profile();
    const events: unknown[] = [];
    const off = subscribe((event) => {
      if (event.type === 'providerPins:changed') events.push(event.payload);
    });
    try {
      const pinned = await app.caller.providerCatalog.pin({
        connectionId: id,
        locator: table('t')
      });
      expect(pinned.created).toBe(true);
      // A second pin of the object finds the first and sends no event.
      expect(
        await app.caller.providerCatalog.pin({ connectionId: id, locator: table('t') })
      ).toEqual({ pinId: pinned.pinId, created: false });
      expect(await pgPins()).toMatchObject([
        { id: pinned.pinId, state: 'unknown', displayName: `${SCHEMA}.t` }
      ]);
      const nodes = await app.caller.sidebarTree.getBySection({ section: 'pinned' });
      expect(nodes.find((node) => node.itemId === pinned.pinId)?.nodeType).toBe('pinned_resource');
      await app.caller.providerCatalog.unpin({ pinId: pinned.pinId });
      expect(await pgPins()).toEqual([]);
      expect(events).toEqual([{ connectionId: id }, { connectionId: id }]);
    } finally {
      off();
    }
  });

  it('a dropped table leaves its pin unavailable, and a new name gets no pin', async () => {
    const id = await profile();
    await refresh(id);
    const { pinId } = await app.caller.providerCatalog.pin({
      connectionId: id,
      locator: table('t')
    });
    expect((await pgPins())[0]?.state).toBe('available');
    await admin.query(`ALTER TABLE ${SCHEMA}.t RENAME TO t_renamed`);
    try {
      await refresh(id);
      const pins = await pgPins();
      expect(pins).toHaveLength(1);
      expect(pins[0]).toMatchObject({ id: pinId, state: 'unavailable', locator: table('t') });
    } finally {
      await admin.query(`ALTER TABLE ${SCHEMA}.t_renamed RENAME TO t`);
    }
    // The object comes back under its name: the pin is available again.
    await refresh(id);
    expect((await pgPins())[0]?.state).toBe('available');
  });

  it('a group or a status row has no locator and cannot be pinned; a provider mismatch is refused', async () => {
    const id = await profile();
    const group = await rejection<TrpcError>(
      app.caller.providerCatalog.pin({
        connectionId: id,
        locator: { ...schemaLocator, kind: 'group', group: 'tables' } as never
      })
    );
    expect(group.code).toBe('BAD_REQUEST');
    const status = await rejection<TrpcError>(
      app.caller.providerCatalog.pin({ connectionId: id, locator: { id: 'status:x' } as never })
    );
    expect(status.code).toBe('BAD_REQUEST');
    const mongoOnPg = await rejection<TrpcError>(
      app.caller.providerCatalog.pin({
        connectionId: id,
        locator: {
          providerId: 'mongodb',
          version: 1,
          kind: 'collection',
          database: 'd',
          collection: 'c'
        }
      })
    );
    expect(mongoOnPg.cause?.code).toBe('PROVIDER_UNAVAILABLE');
    const mongo = seedConnection(app, { name: 'mongo', uri: 'mongodb://localhost:1' });
    const pgOnMongo = await rejection<TrpcError>(
      app.caller.providerCatalog.pin({ connectionId: mongo, locator: table('t') })
    );
    expect(pgOnMongo.code).toBe('BAD_REQUEST');
    // A profile that does not exist is NOT_FOUND, before any provider check.
    const gone = await rejection<TrpcError>(
      app.caller.providerCatalog.pin({ connectionId: 'no-such-profile', locator: table('t') })
    );
    expect(gone.code).toBe('NOT_FOUND');
  });

  it('a profile delete removes its pins and their nodes', async () => {
    const id = await profile();
    const { pinId } = await app.caller.providerCatalog.pin({
      connectionId: id,
      locator: table('t')
    });
    await app.caller.providerProfiles.delete({ connectionId: id, favorites: 'keep' });
    expect(await pgPins()).toEqual([]);
    const nodes = await app.caller.sidebarTree.getBySection({ section: 'pinned' });
    expect(nodes.some((node) => node.itemId === pinId)).toBe(false);
    const stored = app.sqlite
      .query('SELECT count(*) AS n FROM sidebar_tree_nodes WHERE item_id = ?')
      .get(pinId);
    expect(stored).toEqual({ n: 0 });
  });
});
