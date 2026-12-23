import { afterAll, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { ProviderPinsModel } from '@sidecar/providers/catalog/providerPinsModel';
import { locatorKey } from '@sidecar/providers/postgresql/contract/postgresqlLocator';
import { PostgresqlPinsRepository } from '@sidecar/providers/postgresql/contract/postgresqlPinsRepository';
import { RedisPinsRepository } from '@sidecar/providers/redis/catalog/redisPinsRepository';
import { PinnedCollectionsModel } from '@sidecar/sidebar/pinnedCollectionsModel';
import { PinnedCollectionsRepository } from '@sidecar/sidebar/pinnedCollectionsRepository';
import { SidebarTreeModel } from '@sidecar/sidebar/sidebarTreeModel';
import { SidebarTreeRepository } from '@sidecar/sidebar/sidebarTreeRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

/** The one MongoDB pin writer: a pin and its sidebar node in one transaction. */

const { db, sqlite, path } = createTestDatabase('provider-pins');
const tree = new SidebarTreeModel(new SidebarTreeRepository(db));
const pins = new ProviderPinsModel(
  new PinnedCollectionsModel(new PinnedCollectionsRepository(db)),
  tree,
  new PostgresqlPinsRepository(db)
);

const at = (collection: string) =>
  ({
    providerId: 'mongodb',
    version: 1,
    kind: 'collection',
    database: 'shop',
    collection
  }) as const;

const pinNodes = () =>
  sqlite
    .query("SELECT item_id AS itemId FROM sidebar_tree_nodes WHERE section = 'pinned'")
    .all()
    .map((row) => (row as { itemId: string }).itemId);
const pinCount = () =>
  (sqlite.query('SELECT count(*) AS n FROM pinned_collections').get() as { n: number }).n;

beforeEach(() => {
  sqlite.exec('DELETE FROM sidebar_tree_nodes');
  sqlite.exec('DELETE FROM pinned_collections');
  sqlite.exec('DELETE FROM connections');
  const now = Date.now();
  sqlite
    .prepare(
      "INSERT INTO connections (id, name, uri, sort_order, created_at, updated_at) VALUES ('c1', 'c1', 'mongodb://h', 0, ?, ?)"
    )
    .run(now, now);
});

afterAll(() => {
  sqlite.close();
  cleanupTestDatabase(path);
});

describe('pin', () => {
  it('writes the pin and its node, and returns the pin with its locator', () => {
    const { pin, created } = pins.pin('c1', at('orders'));

    expect(created).toBe(true);
    expect(pin).toMatchObject({
      connectionId: 'c1',
      dbName: 'shop',
      collectionName: 'orders',
      locator: at('orders'),
      pinnedAt: pin.createdAt
    });
    expect(pinNodes()).toEqual([pin.id]);
  });

  it('a re-pin returns the pin, with no second node', () => {
    const first = pins.pin('c1', at('orders')).pin;
    const again = pins.pin('c1', at('orders'));

    expect(again).toEqual({ pin: first, created: false });
    expect(pinNodes()).toEqual([first.id]);
  });

  it('a node write that fails leaves no pin', () => {
    const fail = spyOn(tree, 'addItemNodeIn').mockImplementation(() => {
      throw new Error('disk full');
    });

    expect(() => pins.pin('c1', at('orders'))).toThrow('disk full');
    fail.mockRestore();

    expect([pinCount(), pinNodes().length]).toEqual([0, 0]);
  });
});

describe('unpin', () => {
  it('removes the pin and its node, and returns the pin', () => {
    const { pin } = pins.pin('c1', at('orders'));
    const other = pins.pin('c1', at('users')).pin;

    expect(pins.unpin(pin.id)).toEqual({ providerId: 'mongodb', pin });

    expect(pinCount()).toBe(1);
    expect(pinNodes()).toEqual([other.id]);
  });

  it('a node removal that fails keeps the pin', () => {
    const { pin } = pins.pin('c1', at('orders'));
    const fail = spyOn(tree, 'removeItemNodesIn').mockImplementation(() => {
      throw new Error('disk full');
    });

    expect(() => pins.unpin(pin.id)).toThrow('disk full');
    fail.mockRestore();

    expect([pinCount(), pinNodes()]).toEqual([1, [pin.id]]);
  });

  it('answers undefined for a pin that is gone', () => {
    expect(pins.unpin('gone')).toBeUndefined();
  });
});

describe('reads', () => {
  it('find names one collection, and listPins gives every pin its locator', async () => {
    const { pin } = pins.pin('c1', at('orders'));

    expect(await pins.find('c1', 'shop', 'orders')).toEqual(pin);
    expect(await pins.find('c1', 'shop', 'users')).toBeUndefined();
    expect((await pins.listPins()).map((p) => p.locator)).toEqual([at('orders')]);
  });
});

describe('PostgreSQL pins', () => {
  const pgRows = new PostgresqlPinsRepository(db);
  const both = new ProviderPinsModel(
    new PinnedCollectionsModel(new PinnedCollectionsRepository(db)),
    tree,
    pgRows,
    () => 1_000
  );
  const table = (name: string) =>
    ({
      version: 1,
      providerId: 'postgresql',
      kind: 'table',
      database: 'shop',
      schema: 'sales',
      name
    }) as const;
  const nodeOf = (itemId: string) =>
    sqlite
      .query('SELECT node_type AS nodeType FROM sidebar_tree_nodes WHERE item_id = ?')
      .get(itemId) as { nodeType: string } | null;

  beforeEach(() => {
    sqlite.exec('DELETE FROM provider_pins');
    sqlite
      .prepare(
        "INSERT INTO connections (id, provider_id, config_revision, provider_config_version, provider_config, name, uri, sort_order, created_at, updated_at) VALUES ('pg1', 'postgresql', 1, 1, '{}', 'pg1', NULL, 1, 0, 0)"
      )
      .run();
  });

  it('a pin and its pinned_resource node commit together; a second pin of one object finds the first', () => {
    const first = both.pinPostgresql('pg1', table('orders'));
    expect(first.created).toBe(true);
    expect(first.pinId.startsWith('pp:')).toBe(true);
    expect(nodeOf(first.pinId)).toEqual({ nodeType: 'pinned_resource' });
    expect(both.pinPostgresql('pg1', table('orders'))).toEqual({
      pinId: first.pinId,
      created: false
    });
    expect(both.listPostgresqlPins()).toEqual([
      {
        id: first.pinId,
        connectionId: 'pg1',
        providerId: 'postgresql',
        locator: table('orders'),
        displayName: 'sales.orders',
        pinnedAt: new Date(1_000).toISOString(),
        state: 'unknown'
      }
    ]);
  });

  it('one object in two profiles gives two pins', () => {
    sqlite
      .prepare(
        "INSERT INTO connections (id, provider_id, config_revision, provider_config_version, provider_config, name, uri, sort_order, created_at, updated_at) VALUES ('pg2', 'postgresql', 1, 1, '{}', 'pg2', NULL, 2, 0, 0)"
      )
      .run();
    const one = both.pinPostgresql('pg1', table('orders'));
    const two = both.pinPostgresql('pg2', table('orders'));
    expect(two.created).toBe(true);
    expect(two.pinId).not.toBe(one.pinId);
    expect(both.listPostgresqlPins().map((p) => p.connectionId)).toEqual(['pg1', 'pg2']);
    sqlite.exec("DELETE FROM connections WHERE id = 'pg2'");
  });

  it('an unpin removes the PostgreSQL pin and its node', () => {
    const { pinId } = both.pinPostgresql('pg1', table('orders'));
    expect(both.unpin(pinId)).toEqual({ providerId: 'postgresql', id: pinId, connectionId: 'pg1' });
    expect(both.listPostgresqlPins()).toEqual([]);
    expect(nodeOf(pinId)).toBeNull();
    expect(both.unpin(pinId)).toBeUndefined();
  });

  it('the state reads the cache of the current revision: available, unavailable, unknown', () => {
    const orders = both.pinPostgresql('pg1', table('orders')).pinId;
    const gone = both.pinPostgresql('pg1', table('gone')).pinId;
    both.pinPostgresql('pg1', table('never'));
    const resource = (name: string, stale: number, revision = 1) =>
      sqlite
        .prepare(
          "INSERT INTO provider_resources (id, connection_id, provider_id, config_revision, locator_version, locator_key, locator, parent_key, kind, name, metadata, observed_at, stale) VALUES (?, 'pg1', 'postgresql', ?, 1, ?, '{}', 'p', 'table', ?, '{}', 1, ?)"
        )
        .run(`pr:${name}`, revision, locatorKey(table(name)), name, stale);
    resource('orders', 0);
    resource('gone', 1);
    const states = new Map(both.listPostgresqlPins().map((p) => [p.id, p.state]));
    expect(states.get(orders)).toBe('available');
    expect(states.get(gone)).toBe('unavailable');
    expect([...states.values()]).toContain('unknown');
    // A row of an older revision says nothing about the current one.
    sqlite.exec("UPDATE connections SET config_revision = 2 WHERE id = 'pg1'");
    expect(new Set(both.listPostgresqlPins().map((p) => p.state))).toEqual(new Set(['unknown']));
    sqlite.exec('DELETE FROM provider_resources');
  });

  it('a complete listing of the parent at the current revision without the object makes it unavailable', () => {
    const { pinId } = both.pinPostgresql('pg1', table('gone'));
    const schema = {
      version: 1,
      providerId: 'postgresql',
      kind: 'schema',
      database: 'shop',
      schema: 'sales'
    } as const;
    const scope = (revision: number, coverage: string, kinds: string[], key: string) =>
      sqlite
        .prepare(
          "INSERT INTO provider_catalog_scopes (connection_id, config_revision, parent_key, filter_key, filter, listing_generation, coverage, observed_at) VALUES ('pg1', ?, ?, ?, ?, 1, ?, 1)"
        )
        .run(revision, locatorKey(schema), key, JSON.stringify([1, kinds, false]), coverage);
    const state = () => both.listPostgresqlPins().find((p) => p.id === pinId)?.state;
    // A partial listing, a listing of other kinds and one of another revision prove nothing.
    scope(1, 'partial', ['table'], 'a');
    scope(1, 'complete', ['view'], 'b');
    scope(2, 'complete', ['table'], 'c');
    expect(state()).toBe('unknown');
    scope(1, 'complete', ['table', 'view'], 'd');
    expect(state()).toBe('unavailable');
    sqlite.exec('DELETE FROM provider_catalog_scopes');
  });

  it('a listing with no system schemas proves nothing about a system schema', () => {
    const database = {
      version: 1,
      providerId: 'postgresql',
      kind: 'database',
      database: 'shop'
    } as const;
    const pg = { ...database, kind: 'schema', schema: 'pg_toast' } as const;
    const { pinId } = both.pinPostgresql('pg1', pg);
    const scope = (showSystem: boolean, key: string) =>
      sqlite
        .prepare(
          "INSERT INTO provider_catalog_scopes (connection_id, config_revision, parent_key, filter_key, filter, listing_generation, coverage, observed_at) VALUES ('pg1', 1, ?, ?, ?, 1, 'complete', 1)"
        )
        .run(locatorKey(database), key, JSON.stringify([1, ['schema'], showSystem]));
    const state = () => both.listPostgresqlPins().find((p) => p.id === pinId)?.state;
    scope(false, 'a');
    expect(state()).toBe('unknown');
    scope(true, 'b');
    expect(state()).toBe('unavailable');
    sqlite.exec('DELETE FROM provider_catalog_scopes');
  });

  it("another profile's row never gives a pin its state; pins keep their order", () => {
    sqlite
      .prepare(
        "INSERT INTO connections (id, provider_id, config_revision, provider_config_version, provider_config, name, uri, sort_order, created_at, updated_at) VALUES ('pg2', 'postgresql', 1, 1, '{}', 'pg2', NULL, 2, 0, 0)"
      )
      .run();
    const { pinId } = both.pinPostgresql('pg1', table('orders'));
    both.pinPostgresql('pg1', table('users'));
    sqlite
      .prepare(
        "INSERT INTO provider_resources (id, connection_id, provider_id, config_revision, locator_version, locator_key, locator, parent_key, kind, name, metadata, observed_at, stale) VALUES ('pr:other', 'pg2', 'postgresql', 1, 1, ?, '{}', 'p', 'table', 'orders', '{}', 1, 0)"
      )
      .run(locatorKey(table('orders')));
    expect(both.listPostgresqlPins().find((p) => p.id === pinId)?.state).toBe('unknown');
    expect(
      sqlite.query('SELECT sort_order AS n FROM provider_pins ORDER BY sort_order').all()
    ).toEqual([{ n: 0 }, { n: 1 }]);
    sqlite.exec("DELETE FROM provider_resources; DELETE FROM connections WHERE id = 'pg2'");
  });

  it('a routine pin names its input types; the ID differs per overload', () => {
    const routine = (types: string[]) =>
      ({
        version: 1,
        providerId: 'postgresql',
        kind: 'function',
        database: 'shop',
        schema: 'sales',
        name: 'area',
        inputTypes: types.map((name) => ({ schema: 'pg_catalog', name }))
      }) as const;
    const one = both.pinPostgresql('pg1', routine(['int4'])).pinId;
    const two = both.pinPostgresql('pg1', routine(['int4', 'int4'])).pinId;
    expect(one).not.toBe(two);
    expect(both.listPostgresqlPins().map((p) => p.displayName)).toEqual([
      'sales.area(int4)',
      'sales.area(int4, int4)'
    ]);
  });

  it("a profile delete removes its PostgreSQL pins and their nodes, and no other profile's", () => {
    sqlite
      .prepare(
        "INSERT INTO connections (id, provider_id, config_revision, provider_config_version, provider_config, name, uri, sort_order, created_at, updated_at) VALUES ('pg2', 'postgresql', 1, 1, '{}', 'pg2', NULL, 2, 0, 0)"
      )
      .run();
    const { pinId } = both.pinPostgresql('pg1', table('orders'));
    const kept = both.pinPostgresql('pg2', table('orders')).pinId;
    db.transaction((tx) => tree.removeProfileNodesIn(tx, 'pg1'));
    sqlite.exec("DELETE FROM connections WHERE id = 'pg1'");
    expect(nodeOf(pinId)).toBeNull();
    expect(nodeOf(kept)).toEqual({ nodeType: 'pinned_resource' });
    expect(both.listPostgresqlPins().map((p) => p.id)).toEqual([kept]);
    sqlite.exec("DELETE FROM connections WHERE id = 'pg2'");
  });
});

describe('a Redis pin state from a key read', () => {
  const redisPins = () =>
    new ProviderPinsModel(
      new PinnedCollectionsModel(new PinnedCollectionsRepository(db)),
      tree,
      new PostgresqlPinsRepository(db),
      Date.now,
      undefined,
      undefined,
      new RedisPinsRepository(db)
    );
  const key = (text: string) =>
    ({
      version: 1,
      providerId: 'redis',
      kind: 'key',
      database: 0,
      key: { base64: Buffer.from(text).toString('base64') }
    }) as const;

  it('marks a pinned key from a read, once a change; a key with no pin and a restart keep unknown', () => {
    sqlite
      .prepare(
        "INSERT INTO connections (id, provider_id, config_revision, provider_config_version, provider_config, name, uri, sort_order, created_at, updated_at) VALUES ('rd1', 'redis', 1, 1, '{}', 'rd1', NULL, 3, 0, 0)"
      )
      .run();
    const model = redisPins();
    model.pinRedis('rd1', key('user:1'));
    const states = (m: ProviderPinsModel) => m.listRedisPins().map((pin) => pin.state);
    expect(states(model)).toEqual(['unknown']);
    expect(model.markRedisKey('rd1', key('user:1'), 'unavailable')).toBe(true);
    expect(states(model)).toEqual(['unavailable']);
    expect(model.markRedisKey('rd1', key('user:1'), 'unavailable')).toBe(false);
    expect(model.markRedisKey('rd1', key('user:1'), 'available')).toBe(true);
    expect(states(model)).toEqual(['available']);
    // A key with no pin, and the same key of another profile, change nothing.
    expect(model.markRedisKey('rd1', key('user:2'), 'unavailable')).toBe(false);
    expect(model.markRedisKey('rd9', key('user:1'), 'unavailable')).toBe(false);
    // A new model is a restart: every pin is unknown again.
    expect(states(redisPins())).toEqual(['unknown']);
    // An unpin and a pin again of the same key start unknown.
    model.markRedisKey('rd1', key('user:1'), 'unavailable');
    const [pin] = model.listRedisPins();
    model.unpin(pin?.id ?? '');
    model.pinRedis('rd1', key('user:1'));
    expect(states(model)).toEqual(['unknown']);
    sqlite.exec("DELETE FROM connections WHERE id = 'rd1'");
  });
});
