import { beforeAll, describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { SSHTunnelService } from '@sidecar/platform/sshTunnelService';
import { MongoClientFactory } from '@sidecar/providers/mongodb/client/mongoClientFactory';
import { isServiceUp, TEST_PORTS, waitForMongo } from '@tests/helpers/servers/docker';

const PORT = TEST_PORTS.MONGODB_LDAP;

/**
 * Skipped unless the LDAP containers is actually up. Probing once (~ms) beats letting
 * `waitForMongo` retry for 30s and then fail: across the six infra-gated suites that
 * wait accounted for 181s of the integration suite's 210s, and reported a missing
 * container as a broken test. Start it with `bun run test:docker:up`.
 */
const SERVICE_UP = await isServiceUp(PORT);

describe.skipIf(!SERVICE_UP)('LDAP Authentication Tests', () => {
  let clientFactory: MongoClientFactory;

  beforeAll(async () => {
    await waitForMongo(PORT);
    const sshTunnelManager = new SSHTunnelService();
    clientFactory = new MongoClientFactory(sshTunnelManager);
  }, 120000);

  it('should connect with LDAP authentication', async () => {
    const connection: ConnectionData = {
      id: 'test-ldap',
      uri: `mongodb://localhost:${PORT}`,
      name: 'LDAP Test',
      authMethod: 'ldap',
      ldapUsername: 'testuser',
      password: 'testpass',
      authSource: '$external'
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
});
