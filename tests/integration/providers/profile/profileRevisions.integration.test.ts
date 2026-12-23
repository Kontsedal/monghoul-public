import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { PROFILE_CONFLICT } from '@shared/providers/providerErrors';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { ConnectionsRepository } from '@sidecar/connections/connectionsRepository';
import { subscribe } from '@sidecar/platform/eventBus';
import { ProfileConflictError, ProfileNotFoundError } from '@sidecar/providers/providerUnavailable';
import { rejection } from '@tests/helpers/rejection';
import { testSecretsProvider } from '@tests/helpers/secrets';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The configuration revision of a profile. Each edit runs through the one profile writer on a real
 * test store in the keychain state.
 */

let app: TestApp;
beforeEach(async () => {
  app = await createTestApp(`profile-revisions-${Math.random().toString(36).slice(2, 8)}`);
});
afterEach(() => app.cleanup());

const row = (id: string) =>
  app.sqlite.query('SELECT * FROM connections WHERE id = ?').get(id) as Record<string, unknown>;
const revisionOf = (id: string) => row(id)['config_revision'];

/** A saved profile with a password and an SSH password, read back the way the modal gets it. */
async function savedProfile(): Promise<ConnectionData> {
  const { profile } = await app.runtime.profileService.create({
    name: 'Prod',
    uri: 'mongodb://app@db.example:27017/?authSource=admin',
    connectionMode: 'form',
    authMethod: 'username-password',
    username: 'app',
    password: 'secret-a',
    savePassword: true,
    sshConfig: {
      enabled: true,
      host: 'bastion.example',
      port: 22,
      username: 'tunnel',
      authMethod: 'password',
      password: 'ssh-secret'
    }
  });
  const read = await app.runtime.connectionService.getById(profile.id);
  if (!read) throw new Error('the profile did not read back');
  return read;
}

const edit = (input: ConnectionData, expectedConfigRevision?: number) =>
  app.runtime.profileService.edit(input, { expectedConfigRevision });

describe('the configuration revision', () => {
  it('a new profile starts at revision 1', async () => {
    const profile = await savedProfile();
    expect(revisionOf(profile.id)).toBe(1);
  });

  it('an identical save changes no byte, not even a secret envelope or updated_at', async () => {
    const profile = await savedProfile();
    // An old updated_at, so a write in the same second as the create would still show.
    app.sqlite.query('UPDATE connections SET updated_at = 1000 WHERE id = ?').run(profile.id);
    const before = row(profile.id);

    const { write } = await edit(profile);

    expect(write).toEqual({ changedColumns: [], revision: 1, bumped: false });
    expect(row(profile.id)).toEqual(before);
  });

  it('a save that omits a field keeps the stored value, and is no change', async () => {
    const profile = await savedProfile();
    await edit({ ...profile, timeout: 9000 });
    const before = row(profile.id);

    const { write } = await edit({ ...profile, timeout: undefined, resultCap: undefined });

    expect(write.changedColumns).toEqual([]);
    expect(row(profile.id)).toEqual(before);
  });

  it('a new profile that names no database filter ignores the system databases', async () => {
    const { profile } = await app.runtime.profileService.create({ name: 'A', uri: 'mongodb://a' });
    const { profile: chosen } = await app.runtime.profileService.create({
      name: 'B',
      uri: 'mongodb://b',
      dbFilterMode: 'allow',
      filteredDatabases: []
    });

    expect(JSON.parse(String(row(profile.id)['filter_config']))).toMatchObject({
      dbFilterMode: 'ignore',
      filteredDatabases: ['admin', 'config', 'local']
    });
    // An empty list is a choice and stays empty.
    expect(JSON.parse(String(row(chosen.id)['filter_config']))).toMatchObject({
      dbFilterMode: 'allow',
      filteredDatabases: []
    });
  });

  it('a display change keeps the revision: the name and the color', async () => {
    const profile = await savedProfile();

    const renamed = await edit({ ...profile, name: 'Production', color: '#ff0000' });

    expect(renamed.write.changedColumns.sort()).toEqual(['color', 'name']);
    expect(renamed.write.bumped).toBe(false);
    expect(revisionOf(profile.id)).toBe(1);
  });

  it('a save of only Stage edits writes the row and keeps the revision', async () => {
    const profile = await savedProfile();

    const { write } = await edit({ ...profile, stageEdits: true });

    expect(write).toMatchObject({ changedColumns: ['stageEdits'], bumped: false, revision: 1 });
    expect([row(profile.id)['stage_edits'], revisionOf(profile.id)]).toEqual([1, 1]);
  });

  it('a view change keeps the revision: the filters and the schema analysis settings', async () => {
    const profile = await savedProfile();

    const { write } = await edit({
      ...profile,
      dbFilterMode: 'allow',
      filteredDatabases: ['shop'],
      autoSchemaAnalysis: 'off',
      schemaSampleSize: 50
    });

    expect(write.changedColumns.sort()).toEqual([
      'autoSchemaAnalysis',
      'filterConfig',
      'schemaSampleSize'
    ]);
    expect(revisionOf(profile.id)).toBe(1);
  });

  // One case per configuration class, each a single edit that raises the revision once.
  const configEdits: [string, (p: ConnectionData) => ConnectionData, string][] = [
    [
      'the endpoint',
      (p) => ({ ...p, uri: 'mongodb://app@db2.example:27017/?authSource=admin' }),
      'uri'
    ],
    ['the host field', (p) => ({ ...p, host: 'db3.example' }), 'host'],
    [
      'the replica set',
      (p) => ({ ...p, connectionType: 'replica-set', replicaSetName: 'rs0' }),
      'connectionType'
    ],
    ['the replica set name alone', (p) => ({ ...p, replicaSetName: 'rs1' }), 'replicaSetName'],
    ['the explain setting alone', (p) => ({ ...p, autoExplain: false }), 'autoExplain'],
    ['the read preference', (p) => ({ ...p, readPreference: 'secondary' }), 'readPreference'],
    ['the TLS settings', (p) => ({ ...p, sslConfig: { enabled: true } as never }), 'sslConfig'],
    [
      'the SSH host',
      (p) => ({ ...p, sshConfig: { ...p.sshConfig, host: 'bastion2.example' } as never }),
      'sshConfig'
    ],
    [
      'the SSH password',
      (p) => ({ ...p, sshConfig: { ...p.sshConfig, password: 'ssh-new' } as never }),
      'sshConfig'
    ],
    ['the username', (p) => ({ ...p, username: 'other' }), 'authConfig'],
    ['the password', (p) => ({ ...p, password: 'secret-b' }), 'authConfig'],
    ['the timeout', (p) => ({ ...p, timeout: 9000 }), 'timeout'],
    ['the result cap', (p) => ({ ...p, resultCap: 50 }), 'resultCap'],
    // On by default: the change is to off.
    ['the run policy', (p) => ({ ...p, autoRunOnOpen: false }), 'autoRunOnOpen'],
    [
      'the write protection',
      (p) => ({ ...p, writeProtection: { enabled: true } as never }),
      'writeProtection'
    ],
    ['the result storage', (p) => ({ ...p, storeResultDocs: 'off' }), 'storeResultDocs']
  ];
  for (const [what, change, column] of configEdits) {
    it(`a change to ${what} raises the revision once`, async () => {
      const profile = await savedProfile();

      const { write } = await edit(change(profile));

      expect(write.changedColumns).toContain(column);
      expect([write.bumped, write.revision, revisionOf(profile.id)]).toEqual([true, 2, 2]);
    });
  }

  it('two changes in one save raise the revision once', async () => {
    const profile = await savedProfile();

    await edit({ ...profile, timeout: 9000, password: 'secret-b', name: 'Both' });

    expect(revisionOf(profile.id)).toBe(2);
  });

  it('a stale revision changes nothing and answers PROFILE_CONFLICT', async () => {
    const profile = await savedProfile();
    await edit({ ...profile, timeout: 9000 }, 1);
    const before = row(profile.id);

    const error = await rejection(edit({ ...profile, timeout: 12000 }, 1));

    expect(error).toBeInstanceOf(ProfileConflictError);
    expect((error as ProfileConflictError).code).toBe(PROFILE_CONFLICT);
    expect(error.message).toBe(
      `Connection ${profile.id} changed before this save (PROFILE_CONFLICT): the save expected revision 1, and it is now at 2.`
    );
    expect(row(profile.id)).toEqual(before);
  });

  it('the current revision passes the check', async () => {
    const profile = await savedProfile();
    await edit({ ...profile, timeout: 9000 }, 1);

    const { write } = await edit({ ...profile, timeout: 12000 }, 2);

    expect(write.revision).toBe(3);
  });

  it('a catalog sync or an Atlas credential write keeps the revision', async () => {
    const profile = await savedProfile();

    await app.mcpModels.catalogModel.syncDatabases({
      connectionId: profile.id,
      databases: ['shop'],
      serverVersion: '7.0.4'
    } as never);
    await app.mcpModels.connectionsModel.setAtlasConfig(profile.id, {
      authType: 'api-key',
      publicKey: 'pub',
      privateKey: 'private',
      projectId: 'p1'
    } as never);

    expect(row(profile.id)['server_version']).toBe('7.0.4');
    expect(row(profile.id)['atlas_config']).not.toBeNull();
    expect(revisionOf(profile.id)).toBe(1);
  });

  describe('the catalog listings across an edit', () => {
    /** A profile whose cache holds shop.orders with one index, each listing complete. */
    async function listed(): Promise<ConnectionData> {
      const profile = await savedProfile();
      const catalog = app.mcpModels.catalogModel;
      await catalog.syncDatabases({ connectionId: profile.id, databases: ['shop'] });
      await catalog.syncCollections({
        connectionId: profile.id,
        dbName: 'shop',
        collections: [{ name: 'orders' }]
      });
      await catalog.syncIndexes({
        connectionId: profile.id,
        dbName: 'shop',
        collectionName: 'orders',
        indexes: [{ name: '_id_', key: { _id: 1 } }]
      });
      return profile;
    }
    const states = (id: string) =>
      app.sqlite
        .query(
          'SELECT listing, state FROM mongodb_catalog_listings WHERE connection_id = ? ORDER BY listing'
        )
        .all(id);

    it("an endpoint edit hides the old server's lists from every reader", async () => {
      const profile = await listed();
      await edit({ ...profile, uri: 'mongodb://app@other.example:27017/?authSource=admin' });

      expect(states(profile.id)).toEqual([
        { listing: 'collections', state: 'unverified' },
        { listing: 'databases', state: 'unverified' },
        { listing: 'indexes', state: 'unverified' }
      ]);
      const catalog = app.mcpModels.catalogModel;
      expect(await catalog.getDatabases(profile.id)).toEqual([]);
      expect(await catalog.getCollections(profile.id, 'shop')).toEqual([]);
      expect(await catalog.getIndexes(profile.id, 'shop', 'orders')).toEqual([]);
      // The rows stay: a refresh of the new server that lists them again shows them.
      await catalog.syncDatabases({ connectionId: profile.id, databases: ['shop'] });
      expect((await catalog.getDatabases(profile.id)).map((d) => d.name)).toEqual(['shop']);
      expect(await catalog.getCollections(profile.id, 'shop')).toEqual([]);
    });

    it('an endpoint edit tells every window to re-read the tree, after its commit', async () => {
      const profile = await listed();
      const seen: { type: string; state?: string }[] = [];
      const off = subscribe((event) => {
        if (event.type !== 'connectionTree:invalidate') return;
        // The listing is unverified when the event goes out: the edit committed first.
        const [row] = states(profile.id) as { state: string }[];
        seen.push({ type: event.type, state: row?.state });
      });
      try {
        await edit({ ...profile, timeout: 9000 });
        expect(seen).toEqual([]);
        const timed = (await app.runtime.connectionService.getById(profile.id))!;
        await edit({ ...timed, uri: 'mongodb://app@other.example:27017/?authSource=admin' });
      } finally {
        off();
      }
      expect(seen).toEqual([{ type: 'connectionTree:invalidate', state: 'unverified' }]);
    });

    it("an endpoint edit leaves another profile's lists as they are", async () => {
      const first = await listed();
      // savedProfile names every profile Prod, so the first takes another name.
      await edit({ ...first, name: 'Edited' });
      const other = await listed();
      const edited = (await app.runtime.connectionService.getById(first.id))!;
      await edit({ ...edited, uri: 'mongodb://app@other.example:27017/?authSource=admin' });
      expect(states(edited.id).map((row) => (row as { state: string }).state)).toEqual([
        'unverified',
        'unverified',
        'unverified'
      ]);
      expect(states(other.id).map((row) => (row as { state: string }).state)).toEqual([
        'complete',
        'complete',
        'complete'
      ]);
    });

    it('a database only a collections listing added is hidden too', async () => {
      const profile = await savedProfile();
      const catalog = app.mcpModels.catalogModel;
      await catalog.syncCollections({
        connectionId: profile.id,
        dbName: 'secret_db',
        collections: [{ name: 'a' }]
      });
      expect((await catalog.getDatabases(profile.id)).map((d) => d.name)).toEqual(['secret_db']);
      await edit({ ...profile, uri: 'mongodb://app@other.example:27017/?authSource=admin' });
      expect(await catalog.getDatabases(profile.id)).toEqual([]);
      expect(await catalog.getDbSchemas({ connectionId: profile.id, dbName: 'secret_db' })).toEqual(
        []
      );
    });

    it('the mark rolls back with a profile write that fails after it', async () => {
      const profile = await listed();
      const repository = new ConnectionsRepository(
        app.db,
        testSecretsProvider('keychain', 'test-device-id')
      );
      const failed = await rejection(
        repository.update(
          { ...profile, uri: 'mongodb://app@other.example:27017/?authSource=admin' } as never,
          {
            bumpsRevision: () => true,
            afterWrite: (tx) => {
              app.mcpModels.catalogModel.markUnverifiedIn(tx, profile.id);
              throw new Error('a step after the write failed');
            }
          }
        )
      );
      expect(failed?.message).toBe('a step after the write failed');
      expect(revisionOf(profile.id)).toBe(1);
      expect(states(profile.id).map((row) => (row as { state: string }).state)).toEqual([
        'complete',
        'complete',
        'complete'
      ]);
    });

    it('an SSH hop or credential edit hides them too', async () => {
      const ssh = await listed();
      await edit({ ...ssh, sshConfig: { ...ssh.sshConfig!, host: 'other-bastion.example' } });
      expect(states(ssh.id).every((row) => (row as { state: string }).state === 'unverified')).toBe(
        true
      );
    });

    it('a timeout, a result-cap or a display edit keeps them', async () => {
      const profile = await listed();
      await edit({ ...profile, timeout: 12000 });
      await edit({ ...(await app.runtime.connectionService.getById(profile.id))!, resultCap: 50 });
      await edit({ ...(await app.runtime.connectionService.getById(profile.id))!, name: 'Prod 2' });
      expect(states(profile.id)).toEqual([
        { listing: 'collections', state: 'complete' },
        { listing: 'databases', state: 'complete' },
        { listing: 'indexes', state: 'complete' }
      ]);
      expect(
        (await app.mcpModels.catalogModel.getDatabases(profile.id)).map((d) => d.name)
      ).toEqual(['shop']);
    });

    it('a failed edit leaves the listings as they were', async () => {
      const profile = await listed();
      const failed = await rejection(
        edit({ ...profile, uri: 'mongodb://app@other.example:27017/?authSource=admin' }, 99)
      );
      expect(failed).toBeInstanceOf(Error);
      expect(states(profile.id).map((row) => (row as { state: string }).state)).toEqual([
        'complete',
        'complete',
        'complete'
      ]);
    });
  });

  it('an edit of a row that does not exist throws not found and writes nothing', async () => {
    const error = await rejection(
      app.runtime.profileService.edit({ id: 'missing', name: 'X', uri: 'mongodb://x' })
    );
    expect(error).toBeInstanceOf(ProfileNotFoundError);
  });
});
