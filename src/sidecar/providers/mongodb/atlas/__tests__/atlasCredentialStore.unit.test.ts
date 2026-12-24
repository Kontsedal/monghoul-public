import { describe, expect, it, spyOn } from 'bun:test';
import { ConnectionsModel } from '@sidecar/connections/connectionsModel';
import { ConnectionsRepository } from '@sidecar/connections/connectionsRepository';
import * as atlasApi from '@sidecar/providers/mongodb/atlas/atlasApiClient';
import { AtlasCredentialStore } from '@sidecar/providers/mongodb/atlas/atlasCredentialStore';
import { PostgresqlProfilesRepository } from '@sidecar/providers/postgresql/contract/postgresqlProfilesRepository';
import { ProviderProfilesModel } from '@sidecar/providers/profile/providerProfilesModel';
import { ProviderProfilesRepository } from '@sidecar/providers/profile/providerProfilesRepository';
import { createTestDatabase } from '@tests/helpers/database';
import { testSecretsProvider } from '@tests/helpers/secrets';

const SECRET = 'super-secret-private-key';

async function setup() {
  const suffix = Math.random().toString(36).slice(2);
  const { db, sqlite } = createTestDatabase(`atlas-creds-${suffix}`);
  const repo = new ConnectionsRepository(db, testSecretsProvider('keychain', 'test-device-id'));
  const model = new ConnectionsModel(repo);
  const profiles = new ProviderProfilesModel(
    new ProviderProfilesRepository(
      repo,
      new PostgresqlProfilesRepository(db, testSecretsProvider('keychain', 'test-device-id'))
    )
  );
  const store = new AtlasCredentialStore(model);
  const conn = await profiles.create({
    name: `c-${suffix}`,
    uri: 'mongodb+srv://c0.ab12c.mongodb.net'
  });
  return { sqlite, repo, model, profiles, store, connectionId: conn.id };
}

describe('AtlasCredentialStore', () => {
  it('round-trips credentials (private key decrypted on read)', async () => {
    const { store, connectionId } = await setup();
    await store.set(connectionId, {
      authType: 'api-key',
      publicKey: 'pub',
      privateKey: SECRET,
      projectId: 'p1',
      clusterName: 'C0'
    });
    expect(await store.get(connectionId)).toEqual({
      authType: 'api-key',
      publicKey: 'pub',
      privateKey: SECRET,
      projectId: 'p1',
      clusterName: 'C0'
    });
  });

  it('encrypts the private key at rest but not the public key', async () => {
    const { sqlite, store, connectionId } = await setup();
    await store.set(connectionId, {
      authType: 'api-key',
      publicKey: 'pub',
      privateKey: SECRET,
      projectId: 'p1'
    });
    const row = sqlite
      .query('SELECT atlas_config FROM connections WHERE id = ?')
      .get(connectionId) as { atlas_config: string };
    const stored = JSON.parse(row.atlas_config);
    expect(stored.privateKey.startsWith('$ENC$')).toBe(true);
    expect(stored.privateKey).not.toContain(SECRET);
    expect(stored.publicKey).toBe('pub');
  });

  it('NEVER exposes the credentials through ConnectionData (renderer boundary)', async () => {
    const { repo, model, store, connectionId } = await setup();
    await store.set(connectionId, {
      authType: 'api-key',
      publicKey: 'pub',
      privateKey: SECRET,
      projectId: 'p1'
    });
    const config = await model.getConnectionConfigById(connectionId);
    const all = await repo.getAll();
    for (const conn of [config, ...all]) {
      expect(JSON.stringify(conn)).not.toContain(SECRET);
      expect((conn as Record<string, unknown>)['atlasConfig']).toBeUndefined();
    }
  });

  it('is not wiped by an unrelated connection edit', async () => {
    const { model, profiles, store, connectionId } = await setup();
    await store.set(connectionId, {
      authType: 'api-key',
      publicKey: 'pub',
      privateKey: SECRET,
      projectId: 'p1'
    });
    const conn = await model.getConnectionConfigById(connectionId);
    if (!conn) throw new Error('connection missing');
    await profiles.edit({ ...conn, name: 'renamed' });
    const cfg = await store.get(connectionId);
    // Narrowed by `authType`: `AtlasApiConfig` has two arms, and only the API-key arm has
    // `privateKey`.
    expect(cfg?.authType).toBe('api-key');
    expect(cfg?.authType === 'api-key' && cfg.privateKey).toBe(SECRET);
  });

  it('clears credentials', async () => {
    const { store, connectionId } = await setup();
    await store.set(connectionId, {
      authType: 'api-key',
      publicKey: 'pub',
      privateKey: SECRET,
      projectId: 'p1'
    });
    await store.clear(connectionId);
    expect(await store.get(connectionId)).toBeUndefined();
  });
});

describe('AtlasCredentialStore forgets tokens', () => {
  it('a save forgets the replaced and the new client ID; a clear forgets the stored one', async () => {
    const { store, connectionId } = await setup();
    const forgotten: string[] = [];
    const spy = spyOn(atlasApi, 'forgetAtlasTokens').mockImplementation((clientId: string) => {
      forgotten.push(clientId);
    });
    try {
      const account = (clientId: string) => ({
        authType: 'service-account' as const,
        clientId,
        clientSecret: 'secret',
        projectId: 'p1'
      });
      await store.set(connectionId, account('old-id'));
      await store.set(connectionId, account('new-id'));
      await store.clear(connectionId);
      expect(forgotten).toEqual(['old-id', 'old-id', 'new-id', 'new-id']);
    } finally {
      spy.mockRestore();
    }
  });
});
