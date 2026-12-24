import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import { subscribe } from '@sidecar/platform/eventBus';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';

/**
 * The tree's Hide and Show Again (`uiState.setTreeVisibility`): MongoDB writes its
 * `filter_config` and keeps the revision; PostgreSQL and ClickHouse write their tree options; the
 * connection form's save keeps the rules it has no field for.
 */

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`tree-visibility-${Math.random().toString(36).slice(2, 8)}`);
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

const mongoRow = (id: string) =>
  app.sqlite
    .query(
      'SELECT filter_config AS filter, config_revision AS revision FROM connections WHERE id = ?'
    )
    .get(id) as { filter: string | null; revision: number };

describe('uiState.setTreeVisibility on MongoDB', () => {
  it('hides a database and a collection, and keeps the revision', async () => {
    const id = seedConnection(app, {
      name: 'm',
      uri: 'mongodb://127.0.0.1:1',
      filterConfig: { dbFilterMode: 'ignore', filteredDatabases: ['admin'] }
    });
    const before = mongoRow(id).revision;
    const events: string[] = [];
    const stop = subscribe((event) => events.push(event.type));
    await app.caller.uiState.setTreeVisibility({
      connectionId: id,
      action: 'hide',
      path: [],
      name: 'test',
      listed: []
    });
    await app.caller.uiState.setTreeVisibility({
      connectionId: id,
      action: 'hide',
      path: ['app'],
      name: 'logs',
      listed: []
    });
    stop();
    const row = mongoRow(id);
    expect(row.revision).toBe(before);
    expect(JSON.parse(row.filter ?? '{}')).toEqual({
      dbFilterMode: 'ignore',
      filteredDatabases: ['admin', 'test'],
      childFilters: [{ path: ['app'], mode: 'ignore', names: ['logs'] }]
    });
    expect(events).toContain('uiState:treeVisibility');
    expect(events).not.toContain('providerCatalog:coverage');
    const view = await app.caller.providerProfiles.get({ connectionId: id });
    expect(view.availability === 'available' && view.providerId === 'mongodb').toBe(true);
    if (view.availability === 'available' && view.providerId === 'mongodb') {
      expect(view.profile.native.filter.childFilters).toEqual([
        { path: ['app'], mode: 'ignore', names: ['logs'] }
      ]);
    }
  });

  it('Show Again of a collection the every-database rule hides changes that rule', async () => {
    const id = seedConnection(app, {
      name: 'm',
      uri: 'mongodb://127.0.0.1:1',
      filterConfig: { collectionFilterMode: 'ignore', filteredCollections: ['tmp', 'x'] }
    });
    await app.caller.uiState.setTreeVisibility({
      connectionId: id,
      action: 'show',
      path: ['app'],
      name: 'tmp',
      listed: []
    });
    expect(JSON.parse(mongoRow(id).filter ?? '{}')).toEqual({
      collectionFilterMode: 'ignore',
      filteredCollections: ['x']
    });
  });

  it('a profile save that carries no rules keeps them', async () => {
    const id = seedConnection(app, {
      name: 'm',
      uri: 'mongodb://127.0.0.1:1',
      filterConfig: {
        dbFilterMode: 'ignore',
        filteredDatabases: [],
        childFilters: [{ path: ['app'], mode: 'ignore', names: ['logs'] }]
      }
    });
    const view = await app.caller.providerProfiles.get({ connectionId: id });
    if (view.availability !== 'available' || view.providerId !== 'mongodb') throw new Error('view');
    const { childFilters: _rules, ...filter } = view.profile.native.filter;
    await app.caller.providerProfiles.update({
      connectionId: id,
      expectedConfigRevision: view.configRevision,
      profile: {
        ...view.profile,
        name: 'renamed',
        native: { ...view.profile.native, filter: { ...filter, filteredDatabases: ['admin'] } },
        secrets: {
          password: { action: 'keep' },
          sshPassword: { action: 'keep' },
          x509CertificatePassphrase: { action: 'keep' },
          awsSecretAccessKey: { action: 'keep' },
          awsSessionToken: { action: 'keep' }
        }
      }
    });
    expect(JSON.parse(mongoRow(id).filter ?? '{}')).toEqual({
      dbFilterMode: 'ignore',
      filteredDatabases: ['admin'],
      childFilters: [{ path: ['app'], mode: 'ignore', names: ['logs'] }]
    });
  });
});

describe("the connection form's save of the filter alone", () => {
  it('MongoDB: the form writes its rules and the revision stays', async () => {
    const id = seedConnection(app, {
      name: 'm',
      uri: 'mongodb://127.0.0.1:1',
      filterConfig: { childFilters: [{ path: ['app'], mode: 'ignore', names: ['logs'] }] }
    });
    const view = await app.caller.providerProfiles.get({ connectionId: id });
    if (view.availability !== 'available' || view.providerId !== 'mongodb') throw new Error('view');
    const before = mongoRow(id).revision;
    const childFilters = [{ path: ['shop'], mode: 'allow' as const, names: ['orders'] }];
    await app.caller.providerProfiles.update({
      connectionId: id,
      expectedConfigRevision: view.configRevision,
      profile: {
        ...view.profile,
        native: {
          ...view.profile.native,
          filter: { ...view.profile.native.filter, filteredDatabases: ['admin'], childFilters }
        },
        secrets: {
          password: { action: 'keep' },
          sshPassword: { action: 'keep' },
          x509CertificatePassphrase: { action: 'keep' },
          awsSecretAccessKey: { action: 'keep' },
          awsSessionToken: { action: 'keep' }
        }
      }
    });
    const row = mongoRow(id);
    expect(row.revision).toBe(before);
    // The form's rules replace the stored ones.
    expect(JSON.parse(row.filter ?? '{}').childFilters).toEqual(childFilters);
  });

  it('PostgreSQL: the tree options take the rules, and the profile keeps its revision', async () => {
    const id = await postgresqlProfile('pg');
    const revision = () =>
      (
        app.sqlite.query('SELECT config_revision AS r FROM connections WHERE id = ?').get(id) as {
          r: number;
        }
      ).r;
    const before = revision();
    const { tree } = await app.caller.uiState.getProviderState({ connectionId: id });
    const childFilters = [{ path: ['shop'], mode: 'ignore' as const, names: ['audit'] }];
    await app.caller.uiState.setProviderTree({ connectionId: id, tree: { ...tree, childFilters } });
    expect(
      (await app.caller.uiState.getProviderState({ connectionId: id })).tree.childFilters
    ).toEqual(childFilters);
    // An empty list removes them: the form's value wins.
    await app.caller.uiState.setProviderTree({
      connectionId: id,
      tree: { ...tree, childFilters: [] }
    });
    expect(
      (await app.caller.uiState.getProviderState({ connectionId: id })).tree.childFilters
    ).toBeUndefined();
    expect(revision()).toBe(before);
  });
});

describe('uiState.setTreeVisibility on PostgreSQL', () => {
  it('writes the tree options, and the form save keeps the rules', async () => {
    const id = await postgresqlProfile('pg');
    const events: string[] = [];
    const stop = subscribe((event) => events.push(event.type));
    await app.caller.uiState.setTreeVisibility({
      connectionId: id,
      action: 'hide',
      path: ['shop', 'public'],
      name: 'audit',
      listed: []
    });
    stop();
    expect(events).toContain('providerCatalog:coverage');
    const rule = { path: ['shop', 'public'], mode: 'ignore' as const, names: ['audit'] };
    const { tree } = await app.caller.uiState.getProviderState({ connectionId: id });
    expect(tree.childFilters).toEqual([rule]);
    const { childFilters: _rules, ...options } = tree;
    await app.caller.uiState.setProviderTree({
      connectionId: id,
      tree: { ...options, showAllKinds: true }
    });
    const after = (await app.caller.uiState.getProviderState({ connectionId: id })).tree;
    expect(after.showAllKinds).toBe(true);
    expect(after.childFilters).toEqual([rule]);
    // Show Again drops the empty rule.
    await app.caller.uiState.setTreeVisibility({
      connectionId: id,
      action: 'show',
      path: ['shop', 'public'],
      name: 'audit',
      listed: []
    });
    const shown = (await app.caller.uiState.getProviderState({ connectionId: id })).tree;
    expect(shown.childFilters).toBeUndefined();
  });

  it('a database hide writes the database filter', async () => {
    const id = await postgresqlProfile('pg');
    await app.caller.uiState.setTreeVisibility({
      connectionId: id,
      action: 'hide',
      path: [],
      name: 'archive',
      listed: []
    });
    const { tree } = await app.caller.uiState.getProviderState({ connectionId: id });
    expect(tree.filteredDatabases).toEqual(['postgres', 'archive']);
  });

  it('refuses an unknown connection', async () => {
    const error = await rejection<TrpcError>(
      app.caller.uiState.setTreeVisibility({
        connectionId: 'nope',
        action: 'hide',
        path: [],
        name: 'x',
        listed: []
      })
    );
    expect(error.code).toBe('NOT_FOUND');
  });
});
