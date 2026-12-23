import { beforeAll, describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { SSHTunnelService } from '@sidecar/platform/sshTunnelService';
import { MongoClientFactory } from '@sidecar/providers/mongodb/client/mongoClientFactory';
import { rejection } from '@tests/helpers/rejection';
import { TEST_PORTS, waitForMongo } from '@tests/helpers/servers/docker';

const PORT = TEST_PORTS.MONGODB_SCRAM;

describe('SCRAM Authentication Tests', () => {
  let clientFactory: MongoClientFactory;

  beforeAll(async () => {
    await waitForMongo(PORT, `mongodb://testuser:testpass@localhost:${PORT}`);
    const sshTunnelManager = new SSHTunnelService();
    clientFactory = new MongoClientFactory(sshTunnelManager);
  });

  it('should connect with SCRAM-SHA-256', async () => {
    const connection: ConnectionData = {
      id: 'test-scram-256',
      uri: `mongodb://localhost:${PORT}`,
      name: 'SCRAM-SHA-256 Test',
      authMethod: 'scram-sha-256',
      username: 'testuser',
      password: 'testpass',
      authSource: 'admin'
    };

    const client = await clientFactory.createClient(connection);
    try {
      await client.connect();
      const result = await client.db('admin').command({ ping: 1 });
      expect(result['ok']).toBe(1);
    } finally {
      await client.close();
    }
  });

  it('should connect with SCRAM-SHA-1', async () => {
    const connection: ConnectionData = {
      id: 'test-scram-1',
      uri: `mongodb://localhost:${PORT}`,
      name: 'SCRAM-SHA-1 Test',
      authMethod: 'scram-sha-1',
      username: 'testuser',
      password: 'testpass',
      authSource: 'admin'
    };

    const client = await clientFactory.createClient(connection);
    try {
      await client.connect();
      const result = await client.db('admin').command({ ping: 1 });
      expect(result['ok']).toBe(1);
    } finally {
      await client.close();
    }
  });

  it('should fail with invalid credentials', async () => {
    const connection: ConnectionData = {
      id: 'test-scram-invalid',
      uri: `mongodb://localhost:${PORT}`,
      name: 'SCRAM Invalid Test',
      authMethod: 'scram-sha-256',
      username: 'invaliduser',
      password: 'invalidpass',
      authSource: 'admin'
    };

    const client = await clientFactory.createClient(connection);
    await rejection(client.connect());
  });
});
