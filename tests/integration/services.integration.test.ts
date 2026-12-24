import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { ConnectionsModel } from '@sidecar/connections/connectionsModel';
import { ConnectionsRepository } from '@sidecar/connections/connectionsRepository';
import { SSHTunnelService } from '@sidecar/platform/sshTunnelService';
import type { ProviderCatalogService } from '@sidecar/providers/catalog/providerCatalogService';
import { ConnectionService } from '@sidecar/providers/mongodb/catalog/connectionService';
import { MongoCatalogModel } from '@sidecar/providers/mongodb/catalog/mongoCatalogModel';
import { MongoCatalogRepository } from '@sidecar/providers/mongodb/catalog/mongoCatalogRepository';
import { AdminClients } from '@sidecar/providers/mongodb/client/adminClients';
import { MongoClientFactory } from '@sidecar/providers/mongodb/client/mongoClientFactory';
import { SchemaService } from '@sidecar/providers/mongodb/schema/schemaService';
import { StatsService } from '@sidecar/providers/mongodb/schema/statsService';
import { PostgresqlProfilesRepository } from '@sidecar/providers/postgresql/contract/postgresqlProfilesRepository';
import { ProviderProfilesModel } from '@sidecar/providers/profile/providerProfilesModel';
import { ProviderProfilesRepository } from '@sidecar/providers/profile/providerProfilesRepository';
import { catalogServiceFor } from '@tests/helpers/app/catalogService';
import { createTestDatabase as createTestAppDatabase } from '@tests/helpers/database';
import { rejection } from '@tests/helpers/rejection';
import { testSecretsProvider } from '@tests/helpers/secrets';
import { TEST_PORTS, waitForMongo } from '@tests/helpers/servers/docker';
import { createTestMongoClient, dropTestDatabase } from '@tests/helpers/servers/mongo';

const PORT = TEST_PORTS.MONGODB_PLAIN;
const testDbName = 'svc_testdb';
const testCollectionName = 'svc_testcollection';

describe('Service Integration Tests', () => {
  let testConnection: ConnectionData;
  let connectionsModel: ConnectionsModel;
  let catalogModel: MongoCatalogModel;
  let profiles: ProviderProfilesModel;
  let schemaService: SchemaService;
  let statsService: StatsService;
  let syncService: ProviderCatalogService;
  let connectionService: ConnectionService;
  let clientFactory: MongoClientFactory;

  beforeAll(async () => {
    await waitForMongo(PORT);

    const { db: testDb } = createTestAppDatabase('services-test');
    // Encryption uses deviceId as the HMAC key; a stable test value is fine.
    const connectionsRepo = new ConnectionsRepository(
      testDb,
      testSecretsProvider('keychain', 'test-device-id')
    );
    connectionsModel = new ConnectionsModel(connectionsRepo);
    catalogModel = new MongoCatalogModel(new MongoCatalogRepository(testDb));
    profiles = new ProviderProfilesModel(
      new ProviderProfilesRepository(
        connectionsRepo,
        new PostgresqlProfilesRepository(testDb, testSecretsProvider('keychain', 'test-device-id'))
      )
    );

    const sshTunnelManager = new SSHTunnelService();
    clientFactory = new MongoClientFactory(sshTunnelManager);

    // The schema and stats features open their own clients through the admin role.
    const adminClients = new AdminClients(clientFactory, () => {});
    schemaService = new SchemaService(catalogModel, adminClients);
    statsService = new StatsService(catalogModel, adminClients);
    syncService = catalogServiceFor(catalogModel, clientFactory);
    connectionService = new ConnectionService(connectionsModel, catalogModel, clientFactory);

    testConnection = await profiles.create({
      uri: `mongodb://localhost:${PORT}`,
      name: 'Test Services Connection'
    });

    const client = await createTestMongoClient(`mongodb://localhost:${PORT}`);
    await client.connect();
    const db = client.db(testDbName);
    const collection = db.collection(testCollectionName);

    await collection.insertOne({ _temp: true });
    await collection.deleteMany({ _temp: true });

    const result = await collection.insertMany([
      { name: 'doc1', value: 1, tags: ['tag1', 'tag2'], metadata: { created: new Date() } },
      { name: 'doc2', value: 2, tags: ['tag2', 'tag3'], metadata: { created: new Date() } },
      { name: 'doc3', value: 3, tags: ['tag1'], metadata: { created: new Date() } }
    ]);

    const count = await collection.countDocuments();
    if (count === 0 || result.insertedCount === 0) {
      throw new Error(
        `Failed to insert test documents. Count: ${count}, Inserted: ${result.insertedCount}`
      );
    }

    await new Promise((resolve) => setTimeout(resolve, 500));
    await client.close();
  }, 60000);

  afterAll(async () => {
    const client = await createTestMongoClient(`mongodb://localhost:${PORT}`);
    await client.connect();
    await dropTestDatabase(client, testDbName);
    await client.close();

    if (testConnection) {
      await profiles.delete(testConnection.id, 'keep');
    }
  });

  describe('ConnectionService', () => {
    it('should test a valid connection', async () => {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await connectionService.testConnection({ uri: `mongodb://localhost:${PORT}`, name: 'Test' });
    });

    it('should fail to test an invalid connection', async () => {
      const error = await rejection(
        connectionService.testConnection({
          uri: 'mongodb://invalid-host:27017',
          name: 'Test',
          timeout: 5000
        })
      );
      // The cause: the host does not resolve, or no server answers it in time.
      expect(error.message).toMatch(
        /invalid-host|ENOTFOUND|getaddrinfo|Server selection timed out/i
      );
    }, 10000);
  });

  describe('SyncService', () => {
    it('should sync databases', async () => {
      await syncService.refreshDatabases(testConnection);
      const databases = await catalogModel.getDatabases(testConnection.id);
      expect(databases.length).toBeGreaterThan(0);
      expect(databases.some((db) => db.name === testDbName)).toBe(true);
    });

    it('should sync collections', async () => {
      await syncService.refreshDatabases(testConnection);

      const databases = await catalogModel.getDatabases(testConnection.id);
      expect(databases.some((d) => d.name === testDbName)).toBe(true);

      await syncService.refreshCollections(testConnection, testDbName);
      const collections = await catalogModel.getCollections(testConnection.id, testDbName);
      expect(collections.length).toBeGreaterThan(0);
      expect(collections.some((c) => c.name === testCollectionName)).toBe(true);
    });

    it('should sync indexes', async () => {
      await syncService.refreshDatabases(testConnection);

      const databases = await catalogModel.getDatabases(testConnection.id);
      expect(databases.some((d) => d.name === testDbName)).toBe(true);

      await syncService.refreshCollections(testConnection, testDbName);
      const collections = await catalogModel.getCollections(testConnection.id, testDbName);
      expect(collections.some((c) => c.name === testCollectionName)).toBe(true);

      await syncService.refreshIndexes(testConnection, testDbName, testCollectionName);
      const indexes = await catalogModel.getIndexes(
        testConnection.id,
        testDbName,
        testCollectionName
      );
      expect(indexes.length).toBeGreaterThan(0);
    });
  });

  describe('SchemaService', () => {
    it('should analyze collection schema', async () => {
      const client = await clientFactory.createClient(testConnection);
      await client.connect();
      const db = client.db(testDbName);
      const collection = db.collection(testCollectionName);
      const docCount = await collection.countDocuments();
      await client.close();

      expect(docCount).toBeGreaterThan(0);

      const schema = await schemaService.analyzeSchema(
        testConnection,
        testDbName,
        testCollectionName,
        { sampleSize: Math.min(10, docCount), origin: 'modal' }
      );
      expect(schema).toBeDefined();
      expect(schema.fields).toBeDefined();
      expect(schema.fields.length).toBeGreaterThan(0);
    });

    it('should detect field types correctly', async () => {
      const client = await clientFactory.createClient(testConnection);
      await client.connect();
      const db = client.db(testDbName);
      const collection = db.collection(testCollectionName);
      const docCount = await collection.countDocuments();
      await client.close();

      expect(docCount).toBeGreaterThan(0);

      const schema = await schemaService.analyzeSchema(
        testConnection,
        testDbName,
        testCollectionName,
        { sampleSize: Math.min(10, docCount), origin: 'modal' }
      );
      const nameField = schema.fields.find((f) => f.name === 'name');
      const valueField = schema.fields.find((f) => f.name === 'value');
      expect(nameField).toBeDefined();
      expect(valueField).toBeDefined();
      // Real BSON names: the sample is not promoted, so a JS number the driver stored as an Int32
      // or a Double reads as that.
      expect(valueField?.types.some((type) => ['Int32', 'Double', 'Long'].includes(type))).toBe(
        true
      );
    });
  });

  describe('StatsService', () => {
    it('should get database stats', async () => {
      const stats = await statsService.calculateDbSize(
        testConnection,
        testDbName,
        new AbortController().signal
      );
      expect(stats).toBeDefined();
      expect(stats.dataSize).toBeGreaterThanOrEqual(0);
      expect(stats.storageSize).toBeGreaterThanOrEqual(0);
    });

    it('should get collection stats', async () => {
      const client = await clientFactory.createClient(testConnection);
      await client.connect();
      const db = client.db(testDbName);
      const collection = db.collection(testCollectionName);
      const docCount = await collection.countDocuments();
      await client.close();

      expect(docCount).toBeGreaterThan(0);

      const stats = await statsService.calculateCollectionStats(
        testConnection,
        testDbName,
        testCollectionName,
        new AbortController().signal
      );
      expect(stats).toBeDefined();
      expect(stats.documentCount).toBeGreaterThan(0);
      expect(stats.avgDocumentSize).toBeGreaterThan(0);
    });
  });
});
