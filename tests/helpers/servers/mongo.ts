import { MongoClient } from 'mongodb';
import type { ConnectionData } from '../../../src/sidecar/connections/connectionsModel';

/**
 * Create a test MongoDB client
 */
export async function createTestMongoClient(
  uri: string,
  options?: Record<string, unknown>
): Promise<MongoClient> {
  return new MongoClient(uri, options);
}

/**
 * Test connection to MongoDB
 */
export async function testConnection(uri: string, timeoutMs = 5000): Promise<boolean> {
  const client = await createTestMongoClient(uri, {
    serverSelectionTimeoutMS: timeoutMs,
    connectTimeoutMS: timeoutMs
  });
  try {
    await Promise.race([
      client.connect(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Connection timeout')), timeoutMs)
      )
    ]);
    await client.db('admin').command({ ping: 1 });
    return true;
  } catch {
    return false;
  } finally {
    await client.close();
  }
}

/**
 * Create a test connection data object
 */
export function createTestConnectionData(overrides: Partial<ConnectionData> = {}): ConnectionData {
  return {
    id: 'test-connection-id',
    uri: 'mongodb://localhost:27017',
    name: 'Test Connection',
    ...overrides
  };
}

/**
 * Wait for MongoDB to be ready
 */
export async function waitForMongo(uri: string, timeout = 30000): Promise<void> {
  const startTime = Date.now();
  while (Date.now() - startTime < timeout) {
    if (await testConnection(uri)) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error('MongoDB connection timeout');
}

/**
 * Create a test database and collection
 */
export async function createTestDatabase(
  client: MongoClient,
  dbName: string,
  collectionName: string,
  documents: Record<string, unknown>[] = []
): Promise<void> {
  const db = client.db(dbName);
  const collection = db.collection(collectionName);
  if (documents.length > 0) {
    await collection.insertMany(documents);
  }
}

/**
 * Drop a test database
 */
export async function dropTestDatabase(client: MongoClient, dbName: string): Promise<void> {
  await client.db(dbName).dropDatabase();
}
