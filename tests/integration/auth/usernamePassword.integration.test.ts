import { beforeAll, describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { SSHTunnelService } from '@sidecar/platform/sshTunnelService';
import { MongoClientFactory } from '@sidecar/providers/mongodb/client/mongoClientFactory';
import { rejection } from '@tests/helpers/rejection';
import { TEST_PORTS, waitForMongo } from '@tests/helpers/servers/docker';

const PORT = TEST_PORTS.MONGODB_SCRAM;

describe('Username/Password Authentication (auto-negotiate)', () => {
  let clientFactory: MongoClientFactory;

  beforeAll(async () => {
    await waitForMongo(PORT, `mongodb://testuser:testpass@localhost:${PORT}`);
    clientFactory = new MongoClientFactory(new SSHTunnelService());
  });

  it('should connect with username-password (driver auto-negotiates mechanism)', async () => {
    const connection: ConnectionData = {
      id: 'test-userpass',
      uri: `mongodb://localhost:${PORT}`,
      name: 'Username/Password Test',
      authMethod: 'username-password',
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
      await clientFactory.closeClient(client);
    }
  });

  it('should fail with wrong password', async () => {
    const connection: ConnectionData = {
      id: 'test-userpass-bad',
      uri: `mongodb://localhost:${PORT}`,
      name: 'Bad Password Test',
      authMethod: 'username-password',
      username: 'testuser',
      password: 'wrongpass',
      authSource: 'admin'
    };

    const client = await clientFactory.createClient(connection);
    await rejection(client.connect());
  });
});
