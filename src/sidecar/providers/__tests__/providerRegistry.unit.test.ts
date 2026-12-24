import { afterEach, describe, expect, it } from 'bun:test';
import { CAPABILITY_UNAVAILABLE, PROVIDER_UNAVAILABLE } from '@shared/providers/providerErrors';
import { ConnectionsRepository } from '@sidecar/connections/connectionsRepository';
import { MongoCatalogRepository } from '@sidecar/providers/mongodb/catalog/mongoCatalogRepository';
import {
  createProviderRegistry,
  MONGODB_PROVIDER,
  type ProviderDescriptor,
  providerRegistry,
  requireFeature,
  requireProviderFeature
} from '@sidecar/providers/providerRegistry';
import {
  ProviderCapabilityError,
  ProviderUnavailableError
} from '@sidecar/providers/providerUnavailable';
import { createTestDatabase } from '@tests/helpers/database';
import { rejection } from '@tests/helpers/rejection';
import { testSecretsProvider } from '@tests/helpers/secrets';
import { readSource, sampleSource } from '@tests/helpers/sourceCode';

/**
 * The provider registry is identity only: an ID and a name, with no SQL, database, tree, row limit
 * or tabular output.
 */

/** A provider with none of MongoDB's or a SQL engine's shapes: a key-value cache. */
const KEY_VALUE: ProviderDescriptor = { id: 'test-kv', displayName: 'Key-value test provider' };

const open: { close: () => void }[] = [];
afterEach(() => {
  for (const sqlite of open.splice(0)) sqlite.close();
});

describe('the provider registry', () => {
  it('the registry names mongodb, postgresql, clickhouse, sqlite and redis, in that order', () => {
    expect(providerRegistry.ids).toEqual([
      'mongodb',
      'postgresql',
      'clickhouse',
      'sqlite',
      'redis'
    ]);
    // Redis registers a catalog and monitoring.
    expect(providerRegistry.featuresOf('redis')).toEqual(['catalog', 'monitoring']);
    // SQLite registers the catalog, the transfers, Schema and the Database Map.
    expect(providerRegistry.featuresOf('sqlite')).toEqual([
      'catalog',
      'databaseMap',
      'transfer',
      'schema'
    ]);
    expect(providerRegistry.has('mongodb')).toBe(true);
    expect(providerRegistry.has('postgresql')).toBe(true);
    expect(providerRegistry.has('')).toBe(false);
    // PostgreSQL registers, among others, the catalog and the Cluster Monitor's sample.
    expect(providerRegistry.featuresOf('postgresql')).toEqual([
      'catalog',
      'databaseMap',
      'transfer',
      'schema',
      'monitoring'
    ]);
    // ClickHouse registers its catalog and the Cluster Monitor.
    expect(providerRegistry.featuresOf('clickhouse')).toEqual([
      'catalog',
      'databaseMap',
      'transfer',
      'schema',
      'monitoring'
    ]);
    expect(providerRegistry.choices()).toEqual([
      { id: 'mongodb', displayName: 'MongoDB' },
      { id: 'postgresql', displayName: 'PostgreSQL' },
      { id: 'clickhouse', displayName: 'ClickHouse' },
      { id: 'sqlite', displayName: 'SQLite' },
      { id: 'redis', displayName: 'Redis' }
    ]);
  });

  it('no build leaves an engine or a write out: the build script bakes no engine define', () => {
    // The script's code, strings kept: a define is a string key; a comment does not count.
    const ENGINE_DEFINE = /__MONGHOUL_(POSTGRESQL|CLICKHOUSE|SQLITE|REDIS|SQL_WRITES|GRID_EDITS)/;
    const script = readSource('scripts/release/build-server.ts').code;
    expect(script).not.toMatch(ENGINE_DEFINE);
    // The control: the script does bake defines, so the check reads the place they would be.
    expect(script).toContain('--define');
    const planted = sampleSource(
      'scripts/x.ts',
      "args.push('--define', '__MONGHOUL_REDIS=false');"
    );
    expect(planted.code).toMatch(ENGINE_DEFINE);
  });

  it('a test registry adds a provider with no SQL, database or tree', () => {
    const registry = createProviderRegistry([MONGODB_PROVIDER, KEY_VALUE]);

    expect(registry.ids).toEqual(['mongodb', 'test-kv']);
    expect(registry.has('test-kv')).toBe(true);
    // The descriptor is the whole contract: nothing asks for a database or a schema.
    expect(Object.keys(KEY_VALUE).sort()).toEqual(['displayName', 'id']);
  });

  it('an ID is registered once, and only in the ID form', () => {
    expect(() => createProviderRegistry([MONGODB_PROVIDER, MONGODB_PROVIDER])).toThrow(
      'registered twice'
    );
    for (const id of ['', 'MongoDB', '1sql', 'my_db', 'kv store']) {
      expect(() => createProviderRegistry([{ id, displayName: id }])).toThrow(
        'Invalid provider ID'
      );
    }
  });

  it('the MongoDB reader never decodes a row of another provider, even one a registry names', async () => {
    const created = createTestDatabase('provider-registry');
    open.push(created.sqlite);
    const now = Date.now();
    const insert = created.sqlite.query(
      'INSERT INTO connections (id, provider_id, name, uri, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    );
    insert.run('m1', 'mongodb', 'Mongo', 'mongodb://localhost:27017', now, now);
    insert.run('kv1', 'test-kv', 'Cache', 'kv://cache:6379', now, now);
    const repo = new ConnectionsRepository(
      created.db,
      testSecretsProvider('keychain'),
      createProviderRegistry([MONGODB_PROVIDER, KEY_VALUE])
    );

    expect((await repo.getAll()).map((c) => c.id)).toEqual(['m1']);
    expect((await repo.list()).map((c) => c.id)).toEqual(['m1']);
    expect(await rejection(repo.getConfigById('kv1'))).toBeInstanceOf(ProviderUnavailableError);
    // The by-ID writers refuse it too, and leave the row as it is.
    const before = created.sqlite.query("SELECT * FROM connections WHERE id = 'kv1'").get();
    for (const attempt of [
      repo.getAtlasConfig('kv1'),
      repo.setAtlasConfig('kv1', {
        authType: 'key',
        projectId: 'p',
        publicKey: 'a',
        privateKey: 'b'
      } as never),
      repo.clearAtlasConfig('kv1'),
      repo.delete('kv1', 'keep'),
      repo.checkDelete('kv1', 'keep')
    ]) {
      expect(await rejection(attempt)).toBeInstanceOf(ProviderUnavailableError);
    }
    // The catalog writes nothing for another provider's row, the server version included.
    const catalog = new MongoCatalogRepository(created.db);
    expect(catalog.reconcileDatabases('kv1', ['x'], '8.0.0', 1)).toBe(false);
    expect(created.sqlite.query("SELECT * FROM connections WHERE id = 'kv1'").get()).toEqual(
      before
    );
    // A MongoDB row takes it; a missing one writes nothing.
    expect(catalog.reconcileDatabases('m1', ['x'], '8.0.0', 1)).toBe(true);
    expect(catalog.reconcileDatabases('no-such-id', ['x'], '8.0.0', 1)).toBe(false);
    expect(await repo.nameExists('Cache')).toBe(true);
    expect(await repo.count()).toBe(2);
    expect((await repo.allIds()).sort()).toEqual(['kv1', 'm1']);
  });

  it('with no MongoDB registered, the reader decodes nothing', async () => {
    const created = createTestDatabase('provider-registry-empty');
    open.push(created.sqlite);
    created.sqlite
      .query(
        "INSERT INTO connections (id, name, uri, created_at, updated_at) VALUES ('m1', 'Mongo', 'mongodb://h', 1, 1)"
      )
      .run();
    const repo = new ConnectionsRepository(
      created.db,
      testSecretsProvider('keychain'),
      createProviderRegistry([KEY_VALUE])
    );

    expect(await repo.getAll()).toEqual([]);
    expect(await rejection(repo.getConfigById('m1'))).toBeInstanceOf(ProviderUnavailableError);
  });
});

describe('optional provider features', () => {
  const registry = createProviderRegistry([MONGODB_PROVIDER, KEY_VALUE]);

  it('MongoDB registers the catalog feature and the key-value provider none', () => {
    expect(registry.hasFeature('mongodb', 'catalog')).toBe(true);
    expect(registry.hasFeature('test-kv', 'catalog')).toBe(false);
    expect(registry.hasFeature('postgresql', 'catalog')).toBe(false);
    expect(providerRegistry.hasFeature('mongodb', 'catalog')).toBe(true);
  });

  it('a provider without catalog answers CAPABILITY_UNAVAILABLE before any work', () => {
    let reached = false;
    const listChildren = (providerId: string) => {
      requireProviderFeature(registry, 'kv1', providerId, 'catalog');
      reached = true;
    };

    let thrown: unknown;
    try {
      listChildren('test-kv');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ProviderCapabilityError);
    expect((thrown as ProviderCapabilityError).code).toBe(CAPABILITY_UNAVAILABLE);
    expect((thrown as Error).message).toBe(
      'Connection kv1 cannot do this (CAPABILITY_UNAVAILABLE): its provider "test-kv" has no catalog feature.'
    );
    expect(reached).toBe(false);

    listChildren('mongodb');
    expect(reached).toBe(true);
  });

  it('a provider this build does not register answers PROVIDER_UNAVAILABLE', () => {
    let thrown: unknown;
    try {
      requireProviderFeature(registry, 'p1', 'postgresql', 'catalog');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ProviderUnavailableError);
    expect((thrown as ProviderUnavailableError).code).toBe(PROVIDER_UNAVAILABLE);
  });
});

describe('requireFeature', () => {
  const STATS: ProviderDescriptor = { id: 'test-stats', displayName: 'Stats', features: ['stats'] };
  const registry = createProviderRegistry([STATS, KEY_VALUE]);
  const statsFeature = { read: () => 'stats' };

  it('answers the typed implementation of a feature the provider registers', () => {
    const feature = requireFeature({ stats: statsFeature }, registry, 'c1', 'test-stats', 'stats');
    expect(feature.read()).toBe('stats');
  });

  it('answers CAPABILITY_UNAVAILABLE for a provider without the feature, before any work', () => {
    let read = false;
    const map = {
      get stats() {
        read = true;
        return statsFeature;
      }
    };
    const error = (() => {
      try {
        requireFeature(map, registry, 'c1', 'test-kv', 'stats');
      } catch (caught) {
        return caught;
      }
      return undefined;
    })();
    expect(error).toBeInstanceOf(ProviderCapabilityError);
    expect((error as ProviderCapabilityError).code).toBe(CAPABILITY_UNAVAILABLE);
    expect(read).toBe(false);
  });

  it('answers PROVIDER_UNAVAILABLE for a provider this build does not register', () => {
    expect(() =>
      requireFeature({ stats: statsFeature }, registry, 'c1', 'postgresql', 'stats')
    ).toThrow(ProviderUnavailableError);
  });

  it('a registered feature missing from the map is refused, not answered undefined', () => {
    expect(() =>
      requireFeature({} as { stats?: typeof statsFeature }, registry, 'c1', 'test-stats', 'stats')
    ).toThrow(ProviderCapabilityError);
  });
});
