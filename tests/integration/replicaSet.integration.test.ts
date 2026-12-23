import { beforeAll, describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { SSHTunnelService } from '@sidecar/platform/sshTunnelService';
import { MongoClientFactory } from '@sidecar/providers/mongodb/client/mongoClientFactory';
import { isServiceUp, TEST_PORTS, waitForMongo } from '@tests/helpers/servers/docker';

const PORT = TEST_PORTS.MONGODB_REPLICA;

/**
 * Skipped unless the replica-set container is actually up. Probing once (~ms) beats letting
 * `waitForMongo` retry for 30s and then fail: across the six infra-gated suites that
 * wait accounted for 181s of the integration suite's 210s, and reported a missing
 * container as a broken test. Start it with `bun run test:docker:up`.
 */
const SERVICE_UP = await isServiceUp(PORT);

describe.skipIf(!SERVICE_UP)('Replica Set Tests', () => {
  let clientFactory: MongoClientFactory;

  beforeAll(async () => {
    // Use directConnection for health check — replica set members use internal hostnames
    await waitForMongo(
      PORT,
      `mongodb://repluser:replpass@localhost:${PORT}/?directConnection=true&authSource=admin`
    );
    const sshTunnelManager = new SSHTunnelService();
    clientFactory = new MongoClientFactory(sshTunnelManager);
  });

  it('should connect to replica set member directly', async () => {
    // From the host, we connect to the port-mapped member directly.
    // Replica set topology discovery uses internal Docker hostnames
    // which aren't accessible from the host, so we use direct connection.
    const connection: ConnectionData = {
      id: 'test-replica',
      uri: `mongodb://localhost:${PORT}`,
      name: 'Replica Set Test',
      connectionType: 'direct',
      authMethod: 'scram-sha-256',
      username: 'repluser',
      password: 'replpass',
      authSource: 'admin'
    };

    const client = await clientFactory.createClient(connection);
    try {
      await client.connect();
      const result = await client.db('admin').command({ ping: 1 });
      expect(result['ok']).toBe(1);

      // Verify this is actually a replica set member
      const status = await client.db('admin').command({ replSetGetStatus: 1 });
      expect(status['set']).toBe('testrs');
      expect(status['members'].length).toBeGreaterThanOrEqual(1);
    } finally {
      await clientFactory.closeClient(client);
    }
  });
});
