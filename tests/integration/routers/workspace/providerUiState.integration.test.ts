import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import type { PostgresqlTreeOptions } from '@shared/providers/providerUiState';
import { subscribe } from '@sidecar/platform/eventBus';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

/**
 * A PostgreSQL connection's tree options and saved catalog expansion: read and written per
 * connection in `kv`, refused for another provider, and removed by the profile delete.
 */

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`provider-ui-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

type TrpcError = { code: string };

async function postgresqlProfile(name: string) {
  const config: PostgresqlConfig = {
    version: 1,
    host: '127.0.0.1',
    port: 1,
    database: 'shop',
    username: 'reader',
    tls: { mode: 'disable' },
    connectTimeoutMs: 5000,
    queryTimeoutMs: 30_000,
    resultCap: 1000,
    accessMode: 'read-only'
  };
  const { id } = await app.caller.providerProfiles.create({
    profile: {
      providerId: 'postgresql',
      name,
      color: null,
      storeResultDocs: null,
      writeProtection: null,
      savePassword: false,
      config,
      secrets: { password: { action: 'keep' }, sshPassword: { action: 'keep' } }
    }
  });
  return id;
}

const TREE = {
  dbFilterMode: 'ignore' as const,
  filteredDatabases: ['postgres', 'postgres', 'template_x'],
  showAllKinds: true,
  alwaysShowSchemas: false,
  showSystemSchemas: true
};
// A connection with no saved choice hides postgres, as MongoDB hides admin.
const DEFAULTS: PostgresqlTreeOptions = {
  dbFilterMode: 'ignore',
  filteredDatabases: ['postgres'],
  showAllKinds: false,
  alwaysShowSchemas: false,
  showSystemSchemas: false
};

const kvKeys = () =>
  (app.sqlite.query('SELECT key FROM kv ORDER BY key').all() as { key: string }[]).map(
    (row) => row.key
  );

describe('uiState provider state', () => {
  it('defaults, a write, a read, and a second connection kept apart', async () => {
    const one = await postgresqlProfile('one');
    const two = await postgresqlProfile('two');
    expect(await app.caller.uiState.getProviderState({ connectionId: one })).toEqual({
      tree: DEFAULTS,
      navigation: null,
      explain: null
    });
    await app.caller.uiState.setProviderTree({ connectionId: one, tree: TREE });
    await app.caller.uiState.setProviderNavigation({
      connectionId: one,
      expanded: ['pr:a', 'nav:b', 'pr:a']
    });
    expect(await app.caller.uiState.getProviderState({ connectionId: one })).toEqual({
      tree: { ...TREE, filteredDatabases: ['postgres', 'template_x'] },
      navigation: { version: 1, expanded: ['pr:a', 'nav:b'] },
      explain: null
    });
    expect(kvKeys()).toEqual([
      `providerCatalog.showSystemSchemas:${one}`,
      `providerNavigation:postgresql:${one}`,
      `providerTree:postgresql:${one}`
    ]);
    expect((await app.caller.uiState.getProviderState({ connectionId: two })).tree).toEqual(
      DEFAULTS
    );
    // Turning system schemas off removes its key; the other options keep theirs.
    await app.caller.uiState.setProviderTree({
      connectionId: one,
      tree: { ...TREE, showSystemSchemas: false, dbFilterMode: 'allow' }
    });
    expect(kvKeys()).toEqual([
      `providerNavigation:postgresql:${one}`,
      `providerTree:postgresql:${one}`
    ]);
    expect((await app.caller.uiState.getProviderState({ connectionId: one })).tree).toMatchObject({
      dbFilterMode: 'allow',
      showAllKinds: true,
      showSystemSchemas: false
    });
  });

  it('a write tells every window that the palette index is old; a refused write tells none', async () => {
    const one = await postgresqlProfile('one');
    const heard: unknown[] = [];
    const stop = subscribe((event) => {
      if (event.type === 'providerCatalog:coverage') heard.push(event.payload);
    });
    try {
      await app.caller.uiState.setProviderTree({ connectionId: one, tree: TREE });
      await rejection(app.caller.uiState.setProviderTree({ connectionId: 'no-such', tree: TREE }));
    } finally {
      stop();
    }
    expect(heard).toEqual([{ connectionId: one }]);
  });

  it('a saved Explain choice tells every window; a refused one tells none', async () => {
    const one = await postgresqlProfile('one');
    const heard: unknown[] = [];
    const stop = subscribe((event) => {
      if (event.type === 'uiState:providerState') heard.push(event.payload);
    });
    const explain = { mode: 'estimate' as const, options: [] };
    try {
      await app.caller.uiState.setProviderExplain({ connectionId: one, explain });
      await rejection(app.caller.uiState.setProviderExplain({ connectionId: 'no-such', explain }));
    } finally {
      stop();
    }
    expect(heard).toEqual([{ connectionId: one }]);
  });

  it('a MongoDB or missing connection is refused, and the store keeps no key', async () => {
    const mongo = seedConnection(app, { name: 'mongo', uri: 'mongodb://localhost:1' });
    for (const connectionId of [mongo, 'no-such-profile']) {
      const error = await rejection<TrpcError>(
        app.caller.uiState.setProviderTree({ connectionId, tree: TREE })
      );
      expect(error.code).toBe('NOT_FOUND');
      const nav = await rejection<TrpcError>(
        app.caller.uiState.setProviderNavigation({ connectionId, expanded: ['pr:a'] })
      );
      expect(nav.code).toBe('NOT_FOUND');
    }
    expect(kvKeys()).toEqual([]);
  });

  it("the profile delete removes its keys and no other connection's", async () => {
    const one = await postgresqlProfile('one');
    const two = await postgresqlProfile('two');
    for (const connectionId of [one, two]) {
      await app.caller.uiState.setProviderTree({ connectionId, tree: TREE });
      await app.caller.uiState.setProviderNavigation({ connectionId, expanded: ['pr:a'] });
    }
    await app.caller.providerProfiles.delete({ connectionId: one, favorites: 'keep' });
    expect(kvKeys()).toEqual([
      `providerCatalog.showSystemSchemas:${two}`,
      `providerNavigation:postgresql:${two}`,
      `providerTree:postgresql:${two}`
    ]);
  });

  it('the profile delete removes the Redis keys too', async () => {
    const one = await postgresqlProfile('one');
    const two = await postgresqlProfile('two');
    for (const connectionId of [one, two]) {
      for (const key of ['providerTree', 'providerNavigation']) {
        app.sqlite
          .query('INSERT INTO kv (key, value) VALUES (?, ?)')
          .run(`${key}:redis:${connectionId}`, '{}');
      }
    }
    await app.caller.providerProfiles.delete({ connectionId: one, favorites: 'keep' });
    expect(kvKeys()).toEqual([`providerNavigation:redis:${two}`, `providerTree:redis:${two}`]);
  });

  it('a Redis profile saves and reads its open rows', async () => {
    const { id } = await app.caller.providerProfiles.create({
      profile: {
        providerId: 'redis',
        name: 'Cache',
        color: null,
        storeResultDocs: null,
        writeProtection: null,
        savePassword: true,
        config: {
          version: 1,
          host: 'localhost',
          port: 6379,
          database: 0,
          username: '',
          tls: { mode: 'disable' },
          connectTimeoutMs: 5000,
          queryTimeoutMs: 30_000,
          accessMode: 'read-write',
          keySeparator: ':',
          scanCount: 500,
          databaseFilter: 'with-keys'
        },
        secrets: { password: { action: 'clear' }, sshPassword: { action: 'clear' } }
      }
    });
    await app.caller.uiState.setProviderNavigation({ connectionId: id, expanded: ['pr:db0'] });
    expect((await app.caller.uiState.getProviderState({ connectionId: id })).navigation).toEqual({
      version: 1,
      expanded: ['pr:db0']
    });
    expect(kvKeys()).toEqual([`providerNavigation:redis:${id}`]);
  });

  it('a stored value of another version reads as none; the list is bounded', async () => {
    const one = await postgresqlProfile('one');
    app.sqlite
      .prepare('INSERT INTO kv (key, value) VALUES (?, ?)')
      .run(`providerNavigation:postgresql:${one}`, '{"version":2,"expanded":["x"]}');
    app.sqlite
      .prepare('INSERT INTO kv (key, value) VALUES (?, ?)')
      .run(`providerTree:postgresql:${one}`, '{"version":2,"showAllKinds":true}');
    const state = await app.caller.uiState.getProviderState({ connectionId: one });
    expect(state.navigation).toBeNull();
    expect(state.tree).toEqual(DEFAULTS);
    app.sqlite
      .prepare('UPDATE kv SET value = ? WHERE key = ?')
      .run('not json', `providerTree:postgresql:${one}`);
    expect((await app.caller.uiState.getProviderState({ connectionId: one })).tree).toEqual(
      DEFAULTS
    );
    const many = Array.from({ length: 2001 }, (_, i) => `pr:${i}`);
    const error = await rejection<TrpcError>(
      app.caller.uiState.setProviderNavigation({ connectionId: one, expanded: many })
    );
    expect(error.code).toBe('BAD_REQUEST');
  });

  it('a hand-edited name the route would refuse is not read, so a save works', async () => {
    const one = await postgresqlProfile('one');
    app.sqlite.prepare('INSERT INTO kv (key, value) VALUES (?, ?)').run(
      `providerTree:postgresql:${one}`,
      JSON.stringify({
        version: 1,
        dbFilterMode: 'ignore',
        filteredDatabases: ['', 'sales', 'x'.repeat(201), 7],
        showAllKinds: false,
        alwaysShowSchemas: false
      })
    );
    const { tree } = await app.caller.uiState.getProviderState({ connectionId: one });
    expect(tree.filteredDatabases).toEqual(['sales']);
    // The form saves what it read.
    await app.caller.uiState.setProviderTree({ connectionId: one, tree });
    expect((await app.caller.uiState.getProviderState({ connectionId: one })).tree).toEqual(tree);
  });
});
