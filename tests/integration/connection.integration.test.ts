import { beforeAll, describe, expect, it } from 'bun:test';
import { TEST_PORTS, waitForMongo } from '@tests/helpers/servers/docker';
import { createTestMongoClient, testConnection } from '@tests/helpers/servers/mongo';

const PORT = TEST_PORTS.MONGODB_PLAIN;

describe('Connection Tests', () => {
  beforeAll(async () => {
    await waitForMongo(PORT);
  });

  it('should connect to MongoDB without authentication', async () => {
    const uri = `mongodb://localhost:${PORT}`;
    const connected = await testConnection(uri);
    expect(connected).toBe(true);
  });

  it('should test connection with valid URI', async () => {
    const uri = `mongodb://localhost:${PORT}/testdb`;
    const client = await createTestMongoClient(uri);
    try {
      await client.connect();
      const result = await client.db('admin').command({ ping: 1 });
      expect(result['ok']).toBe(1);
    } finally {
      await client.close();
    }
  });

  it('should handle invalid connection URI', async () => {
    // 2s rather than the helper's 5s default, because bun's own per-test deadline is also 5s:
    // `testConnection` raced its timeout against the runner's and lost, so a case that should
    // report `false` in a second reported a timed-out test instead. The host does not resolve, so
    // the shorter window is not a weaker assertion.
    const uri = 'mongodb://invalid-host:27017';
    const connected = await testConnection(uri, 2000);
    expect(connected).toBe(false);
  });
});
