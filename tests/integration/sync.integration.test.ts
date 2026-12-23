import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { ConnectionsRepository } from '@sidecar/connections/connectionsRepository';
import { SSHTunnelService } from '@sidecar/platform/sshTunnelService';
import type { ProviderCatalogService } from '@sidecar/providers/catalog/providerCatalogService';
import { MongoCatalogModel } from '@sidecar/providers/mongodb/catalog/mongoCatalogModel';
import { MongoCatalogRepository } from '@sidecar/providers/mongodb/catalog/mongoCatalogRepository';
import { MongoClientFactory } from '@sidecar/providers/mongodb/client/mongoClientFactory';
import { PostgresqlProfilesRepository } from '@sidecar/providers/postgresql/contract/postgresqlProfilesRepository';
import { ProviderProfilesModel } from '@sidecar/providers/profile/providerProfilesModel';
import { ProviderProfilesRepository } from '@sidecar/providers/profile/providerProfilesRepository';
import { catalogServiceFor } from '@tests/helpers/app/catalogService';
import { createTestDatabase as createTestAppDatabase } from '@tests/helpers/database';
import { testSecretsProvider } from '@tests/helpers/secrets';
import { TEST_PORTS, waitForMongo } from '@tests/helpers/servers/docker';
import { createTestDatabase, createTestMongoClient } from '@tests/helpers/servers/mongo';

const PORT = TEST_PORTS.MONGODB_PLAIN;

describe('Sync Service Tests', () => {
  let syncService: ProviderCatalogService;
  let catalogModel: MongoCatalogModel;
  let profiles: ProviderProfilesModel;
  let testConnection: ConnectionData;

  beforeAll(async () => {
    await waitForMongo(PORT);

    const { db } = createTestAppDatabase('sync-test');
    const connectionsRepo = new ConnectionsRepository(
      db,
      testSecretsProvider('keychain', 'test-device-id')
    );
    catalogModel = new MongoCatalogModel(new MongoCatalogRepository(db));
    profiles = new ProviderProfilesModel(
      new ProviderProfilesRepository(
        connectionsRepo,
        new PostgresqlProfilesRepository(db, testSecretsProvider('keychain', 'test-device-id'))
      )
    );

    const sshTunnelManager = new SSHTunnelService();
    const clientFactory = new MongoClientFactory(sshTunnelManager);
    syncService = catalogServiceFor(catalogModel, clientFactory);

    testConnection = await profiles.create({
      uri: `mongodb://localhost:${PORT}`,
      name: 'Test Sync Connection'
    });

    const client = await createTestMongoClient(`mongodb://localhost:${PORT}`);
    await client.connect();
    await createTestDatabase(client, 'sync_testdb', 'sync_testcollection', [
      { name: 'test1', value: 1 },
      { name: 'test2', value: 2 }
    ]);
    await client.close();
  });

  afterAll(async () => {
    if (testConnection) {
      await profiles.delete(testConnection.id, 'keep');
    }
  });

  it('should sync databases', async () => {
    await syncService.refreshDatabases(testConnection);
    expect((await catalogModel.getDatabases(testConnection.id)).length).toBeGreaterThan(0);
  });

  it('should sync collections', async () => {
    await syncService.refreshDatabases(testConnection);
    await syncService.refreshCollections(testConnection, 'sync_testdb');
    const collections = await catalogModel.getCollections(testConnection.id, 'sync_testdb');
    expect(collections.length).toBeGreaterThan(0);
  });

  it('should sync indexes', async () => {
    await syncService.refreshDatabases(testConnection);
    await syncService.refreshCollections(testConnection, 'sync_testdb');
    await syncService.refreshIndexes(testConnection, 'sync_testdb', 'sync_testcollection');
    const indexes = await catalogModel.getIndexes(
      testConnection.id,
      'sync_testdb',
      'sync_testcollection'
    );
    expect(indexes.length).toBeGreaterThan(0);
  });
});
