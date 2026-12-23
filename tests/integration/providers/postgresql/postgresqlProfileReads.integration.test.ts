import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { toMongoProfileInput } from '@shared/providers/mongodb/mongoProfileInput';
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import { authAAD, sshPasswordAAD } from '@sidecar/connections/profileSecretAAD';
import { PostgresqlProfilesRepository } from '@sidecar/providers/postgresql/contract/postgresqlProfilesRepository';
import {
  forgetSessionSecrets,
  holdSessionSecret
} from '@sidecar/providers/postgresql/contract/postgresqlSessionSecrets';
import {
  createProviderRegistry,
  MONGODB_PROVIDER,
  POSTGRESQL_PROVIDER
} from '@sidecar/providers/providerRegistry';
import { providerErrorCode } from '@sidecar/trpc';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import { MongoClient } from 'mongodb';

/**
 * The PostgreSQL read model: the row codec reads a `postgresql` row's safe config and its secrets'
 * presence, `providerProfiles.list` and `get` answer it, a build that does not ship PostgreSQL
 * leaves it `unsupported`, and the MongoDB routes refuse its ID. Each case seeds the row.
 */

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`pg-profile-reads-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

type TrpcError = { code: string; message: string; cause?: unknown };

const CONFIG: PostgresqlConfig = {
  version: 1,
  host: 'db.example',
  port: 5432,
  database: 'Analytics',
  username: 'Reader',
  tls: { mode: 'verify-full', caPath: '/certs/ca.pem' },
  ssh: { host: 'bastion.example', port: 22, username: 'tunnel', authMethod: 'password' },
  connectTimeoutMs: 10_000,
  queryTimeoutMs: 30_000,
  resultCap: 1000,
  accessMode: 'read-write'
};

interface Seed {
  id: string;
  config?: unknown;
  version?: number;
  password?: string | ((id: string) => Promise<string>);
  /** `null`: the row has no `savePassword` key, as an older writer could leave it. */
  savePassword?: boolean | null;
  sshPassword?: string;
  storeResultDocs?: 'on' | 'off' | null;
  writeProtection?: { enabled: boolean } | null;
}

/** A `postgresql` row as the profile writer stores it: the secrets in their envelopes. */
async function seedPostgresql(seed: Seed): Promise<string> {
  const secrets = await app.getSecrets();
  const password =
    typeof seed.password === 'function'
      ? await seed.password(seed.id)
      : seed.password === undefined
        ? undefined
        : secrets.encrypt(seed.password, authAAD('password', seed.id));
  const auth: Record<string, unknown> =
    seed.savePassword === null ? {} : { savePassword: seed.savePassword ?? true };
  if (password !== undefined) auth['password'] = password;
  const ssh =
    seed.sshPassword === undefined
      ? null
      : { password: secrets.encrypt(seed.sshPassword, sshPasswordAAD(seed.id)) };
  const now = Date.now();
  app.sqlite
    .query(
      `INSERT INTO connections (id, provider_id, config_revision, provider_config_version,
         provider_config, name, uri, sort_order, auth_config, ssh_config, store_result_docs,
         write_protection, created_at, updated_at)
       VALUES (?, 'postgresql', 3, ?, ?, ?, NULL, 5, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      seed.id,
      seed.version ?? 1,
      JSON.stringify(seed.config ?? CONFIG),
      `PG ${seed.id}`,
      JSON.stringify(auth),
      ssh === null ? null : JSON.stringify(ssh),
      seed.storeResultDocs ?? null,
      seed.writeProtection === undefined || seed.writeProtection === null
        ? null
        : JSON.stringify(seed.writeProtection),
      now,
      now
    );
  return seed.id;
}

describe('providerProfiles.list with PostgreSQL rows', () => {
  it('a row the codec decodes is available; an unknown version or a refused config is unsupported', async () => {
    seedConnection(app, { id: 'mongo', name: 'Mongo', uri: 'mongodb://h', sortOrder: 0 });
    await seedPostgresql({ id: 'pg-ok' });
    await seedPostgresql({ id: 'pg-v2', version: 2 });
    await seedPostgresql({ id: 'pg-extra', config: { ...CONFIG, unknownKey: true } });
    await seedPostgresql({ id: 'pg-bad-json' });
    app.sqlite
      .query("UPDATE connections SET provider_config = 'not json' WHERE id = 'pg-bad-json'")
      .run();
    await seedPostgresql({ id: 'pg-nul-db', config: { ...CONFIG, database: 'a\u0000b' } });

    const rows = await app.caller.providerProfiles.list();
    expect(rows.map((row) => [row.id, row.providerId, row.availability])).toEqual([
      ['mongo', 'mongodb', 'available'],
      ['pg-ok', 'postgresql', 'available'],
      ['pg-v2', 'postgresql', 'unsupported'],
      ['pg-extra', 'postgresql', 'unsupported'],
      ['pg-bad-json', 'postgresql', 'unsupported'],
      ['pg-nul-db', 'postgresql', 'unsupported']
    ]);
  });

  it('a build that does not ship PostgreSQL decodes no PostgreSQL row', async () => {
    await seedPostgresql({ id: 'pg-ok', password: 'secret-pw' });
    const mongoOnly = new PostgresqlProfilesRepository(
      app.db,
      app.getSecrets,
      createProviderRegistry([MONGODB_PROVIDER])
    );
    expect((await mongoOnly.summaries()).get('pg-ok')?.availability).toBe('unsupported');
    expect(await mongoOnly.profileForView('pg-ok')).toBeUndefined();

    const both = new PostgresqlProfilesRepository(
      app.db,
      app.getSecrets,
      createProviderRegistry([MONGODB_PROVIDER, POSTGRESQL_PROVIDER])
    );
    expect((await both.summaries()).get('pg-ok')?.availability).toBe('available');

    // A row of another provider, even with a valid PostgreSQL config, is not the codec's.
    await seedPostgresql({ id: 'mongo-with-config' });
    app.sqlite
      .query("UPDATE connections SET provider_id = 'mongodb' WHERE id = 'mongo-with-config'")
      .run();
    expect(await both.profileForView('mongo-with-config')).toBeUndefined();
    expect((await both.summaries()).has('mongo-with-config')).toBe(false);
  });

  it('a profile that cannot connect until its password is typed is credentials-required', async () => {
    const secrets = await app.getSecrets();
    await seedPostgresql({ id: 'pg-saved', password: 'secret-pw' });
    await seedPostgresql({ id: 'pg-unsaved', savePassword: false });
    await seedPostgresql({
      id: 'pg-unreadable',
      password: async () => secrets.encrypt('moved', authAAD('password', 'another-row'))
    });
    // Save password on with no password stored: an empty password is a password.
    await seedPostgresql({ id: 'pg-empty' });
    const repository = new PostgresqlProfilesRepository(
      app.db,
      app.getSecrets,
      createProviderRegistry([MONGODB_PROVIDER, POSTGRESQL_PROVIDER])
    );
    const availability = async () =>
      Object.fromEntries(
        [...(await repository.summaries())].map(([id, summary]) => [id, summary.availability])
      );
    expect(await availability()).toEqual({
      'pg-saved': 'available',
      'pg-unsaved': 'credentials-required',
      'pg-unreadable': 'credentials-required',
      'pg-empty': 'available'
    });
    // A value typed for this run, at the row's revision (3), stands in for the stored one.
    holdSessionSecret('pg-unsaved', 3, 'database', 'typed');
    holdSessionSecret('pg-unreadable', 2, 'database', 'typed');
    try {
      expect(await availability()).toMatchObject({
        'pg-unsaved': 'available',
        'pg-unreadable': 'credentials-required'
      });
    } finally {
      forgetSessionSecrets('pg-unsaved');
      forgetSessionSecrets('pg-unreadable');
    }
  });
});

describe('a PostgreSQL summary and its row', () => {
  it('takes the name, the revision and the availability from one read of the row', async () => {
    await seedPostgresql({ id: 'pg-race', config: { ...CONFIG, unknownKey: true } });
    const repository = app.runtime.profileService;
    expect((await repository.list()).find((row) => row.id === 'pg-race')?.availability).toBe(
      'unsupported'
    );
    // The list starts its first read; the row changes before the list's second read.
    const pending = repository.list();
    app.sqlite
      .query(
        "UPDATE connections SET provider_config = ?, config_revision = 4, name = 'revised' WHERE id = 'pg-race'"
      )
      .run(JSON.stringify(CONFIG));
    const summary = (await pending).find((row) => row.id === 'pg-race');
    expect(summary).toMatchObject({
      name: 'revised',
      configRevision: 4,
      availability: 'available'
    });
  });
});

describe('providerProfiles.get for a PostgreSQL row', () => {
  it('answers the safe config, the settings and each secret presence, never a secret', async () => {
    await seedPostgresql({
      id: 'pg-1',
      password: 'db-pass-pr10',
      sshPassword: 'ssh-pass-pr10',
      storeResultDocs: 'off',
      writeProtection: { enabled: true }
    });

    const view = await app.caller.providerProfiles.get({ connectionId: 'pg-1' });
    expect(view).toEqual({
      id: 'pg-1',
      providerId: 'postgresql',
      availability: 'available',
      configRevision: 3,
      name: 'PG pg-1',
      color: null,
      config: CONFIG,
      settings: { storeResultDocs: 'off', writeProtection: true },
      secrets: { password: 'stored', sshPassword: 'stored' },
      passwordSaved: true,
      savePassword: true,
      hasPassword: true,
      credentialsRequired: false
    });

    const row = app.sqlite
      .query('SELECT auth_config, ssh_config FROM connections WHERE id = ?')
      .get('pg-1') as { auth_config: string; ssh_config: string };
    const envelopes = [
      (JSON.parse(row.auth_config) as { password: string }).password,
      (JSON.parse(row.ssh_config) as { password: string }).password
    ];
    const wire = JSON.stringify([view, await app.caller.providerProfiles.list()]);
    for (const secret of ['db-pass-pr10', 'ssh-pass-pr10', ...envelopes]) {
      expect(wire).not.toContain(secret);
    }
  });

  it('reads the defaults of an unset setting, and no SSH password for the key method', async () => {
    await seedPostgresql({
      id: 'pg-key',
      config: {
        ...CONFIG,
        ssh: { ...CONFIG.ssh, authMethod: 'privateKey', privateKeyPath: '/keys/id' }
      },
      sshPassword: 'left-over'
    });

    const view = await app.caller.providerProfiles.get({ connectionId: 'pg-key' });
    expect(view.availability === 'available' && view.providerId === 'postgresql').toBe(true);
    if (view.availability !== 'available' || view.providerId !== 'postgresql') return;
    expect(view.settings).toEqual({ storeResultDocs: 'on', writeProtection: false });
    expect(view.secrets).toEqual({ password: 'none', sshPassword: 'none' });
  });

  it('marks the credentials required when no password is saved, or the saved one is unreadable', async () => {
    await seedPostgresql({ id: 'pg-session-only', savePassword: false });
    await seedPostgresql({ id: 'pg-no-password', savePassword: true });
    // An envelope sealed for another row: its AAD does not match, so this launch cannot read it.
    const secrets = await app.getSecrets();
    await seedPostgresql({
      id: 'pg-unreadable',
      password: async () => secrets.encrypt('moved', authAAD('password', 'another-row'))
    });

    const flags = async (id: string) => {
      const view = await app.caller.providerProfiles.get({ connectionId: id });
      if (view.availability !== 'available' || view.providerId !== 'postgresql') {
        throw new Error(`${id} is not a PostgreSQL view`);
      }
      return [
        view.secrets.password,
        view.passwordSaved,
        view.hasPassword,
        view.credentialsRequired
      ];
    };
    expect(await flags('pg-session-only')).toEqual(['none', false, false, true]);
    // No password and Save password on: a server that takes no password (trust) needs none.
    expect(await flags('pg-no-password')).toEqual(['none', false, false, false]);
    expect(await flags('pg-unreadable')).toEqual(['unreadable', false, false, true]);
    // A stored password with Save password off: the password is there, so none is required.
    await seedPostgresql({ id: 'pg-stored-unsaved', savePassword: false, password: 'still-here' });
    expect(await flags('pg-stored-unsaved')).toEqual(['stored', false, true, false]);
    // No `savePassword` key reads as saved, as a MongoDB row reads it.
    await seedPostgresql({ id: 'pg-no-key', savePassword: null, password: 'kept' });
    expect(await flags('pg-no-key')).toEqual(['stored', true, true, false]);
  });

  it('a row the codec cannot decode answers its identity', async () => {
    await seedPostgresql({ id: 'pg-v2', version: 2, password: 'kept-pw' });
    expect(await app.caller.providerProfiles.get({ connectionId: 'pg-v2' })).toEqual({
      id: 'pg-v2',
      providerId: 'postgresql',
      availability: 'unsupported',
      configRevision: 3,
      name: 'PG pg-v2',
      color: null
    });
  });

  it('lists the registered engines for the Database type selector', async () => {
    expect(await app.caller.providerProfiles.providers()).toEqual([
      { id: 'mongodb', displayName: 'MongoDB' },
      { id: 'postgresql', displayName: 'PostgreSQL' },
      // Registered; the modal lists it when it has its form.
      { id: 'clickhouse', displayName: 'ClickHouse' },
      // Registered; the modal lists it with its form.
      { id: 'sqlite', displayName: 'SQLite' },
      // Registered; the modal lists it with its form.
      { id: 'redis', displayName: 'Redis' }
    ]);
  });
});

describe('the MongoDB routes and a PostgreSQL ID', () => {
  it('refuse it before any MongoDB client opens', async () => {
    await seedPostgresql({ id: 'pg-1', password: 'pw' });
    const connect = spyOn(MongoClient.prototype, 'connect');
    try {
      const update = await rejection<TrpcError>(
        app.caller.providerProfiles.update({
          connectionId: 'pg-1',
          expectedConfigRevision: 3,
          profile: toMongoProfileInput({ name: 'PG pg-1', uri: 'mongodb://h' })
        })
      );
      expect(providerErrorCode(update.cause)).toBe('PROVIDER_UNAVAILABLE');

      const connected = await rejection<TrpcError>(
        app.caller.connectionTree.connect({ connectionId: 'pg-1' })
      );
      expect(providerErrorCode(connected.cause)).toBe('PROVIDER_UNAVAILABLE');
      expect(connected.message).toContain(
        'it is a postgresql connection, and this action works on MongoDB connections only'
      );

      // A MongoDB catalog request on a PostgreSQL profile: the PostgreSQL catalog takes its own
      // request.
      const listed = await rejection<TrpcError>(
        app.caller.providerCatalog.listChildren({
          connectionId: 'pg-1',
          parent: null,
          refresh: false,
          pageSize: 50
        })
      );
      expect(providerErrorCode(listed.cause)).toBe('PROVIDER_UNAVAILABLE');
      expect(connect).not.toHaveBeenCalled();
    } finally {
      connect.mockRestore();
    }
  });

  it('a Cluster Monitor tab of it opens', async () => {
    await seedPostgresql({ id: 'pg-1' });
    const opened = await app.caller.tab.addClusterMonitor({ connectionId: 'pg-1', title: 'm' });
    expect(opened).toMatchObject({ type: 'cluster-monitor', connectionId: 'pg-1' });
    // The tab names its provider, as `tab.get` reads it again; the store does not hold it.
    expect(opened).toMatchObject({ providerId: 'postgresql' });
    expect(await app.caller.tab.get({ id: opened.id })).toMatchObject({ providerId: 'postgresql' });
    const stored = app.sqlite
      .query<{ data: string }, [string]>('SELECT data FROM tabs WHERE id = ?')
      .get(opened.id);
    expect(stored?.data).not.toContain('providerId');
    // Its clone names the provider too, in the answer.
    const clone = await app.caller.tab.clone({ id: opened.id });
    expect(clone).toMatchObject({ type: 'cluster-monitor', providerId: 'postgresql' });
    // A MongoDB tab names none: its record is as stored. The value, not `'providerId' in`: the
    // direct caller keeps a key set to `undefined`, and the HTTP link drops it.
    const mongoId = seedConnection(app, { name: 'Mongo', uri: 'mongodb://localhost:27025' });
    const mongo = await app.caller.tab.addClusterMonitor({ connectionId: mongoId, title: 'n' });
    expect((mongo as { providerId?: unknown }).providerId).toBeUndefined();
    const read = await app.caller.tab.get({ id: mongo.id });
    expect(read).toMatchObject({ id: mongo.id, type: 'cluster-monitor' });
    expect((read as { providerId?: unknown }).providerId).toBeUndefined();
  });

  it('the MongoDB tab routes refuse it and write no tab', async () => {
    await seedPostgresql({ id: 'pg-1' });
    const mongoId = seedConnection(app, { name: 'Mongo', uri: 'mongodb://localhost:27025' });
    const kept = await app.caller.tab.addQuery({
      connectionId: mongoId,
      dbName: 'test',
      code: '1',
      title: 'kept'
    });
    const before = app.sqlite.query('SELECT id, type, data FROM tabs ORDER BY id').all();
    const connect = spyOn(MongoClient.prototype, 'connect');
    try {
      const calls: Array<[string, () => Promise<unknown>]> = [
        [
          'addQuery',
          () =>
            app.caller.tab.addQuery({ connectionId: 'pg-1', dbName: 'a', code: '1', title: 'q' })
        ],
        [
          'addUserManagement',
          () => app.caller.tab.addUserManagement({ connectionId: 'pg-1', title: 'u' })
        ],
        [
          'updateTarget',
          () => app.caller.tab.updateTarget({ id: kept.id, connectionId: 'pg-1', dbName: 'a' })
        ]
      ];
      for (const [name, call] of calls) {
        const error = await rejection<TrpcError>(call());
        expect([name, providerErrorCode(error.cause)]).toEqual([name, 'PROVIDER_UNAVAILABLE']);
      }

      expect(app.sqlite.query('SELECT id, type, data FROM tabs ORDER BY id').all()).toEqual(before);
      // The Cluster Monitor opens for PostgreSQL, by the provider's feature.
      const monitor = await app.caller.tab.addClusterMonitor({ connectionId: 'pg-1', title: 'm' });
      expect(monitor).toMatchObject({ type: 'cluster-monitor', connectionId: 'pg-1' });
      // The Database Map opens for PostgreSQL, and connects to nothing.
      const map = await app.caller.tab.openDatabaseMap({
        connectionId: 'pg-1',
        dbName: 'a',
        title: 'd'
      });
      expect(map).toMatchObject({ existed: false });
      expect(connect).not.toHaveBeenCalled();
    } finally {
      connect.mockRestore();
    }
  });
});
