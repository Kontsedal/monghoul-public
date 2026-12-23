import { beforeAll, describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { SSHTunnelService } from '@sidecar/platform/sshTunnelService';
import { MongoClientFactory } from '@sidecar/providers/mongodb/client/mongoClientFactory';
import { isServiceUp, TEST_PORTS, waitForMongo } from '@tests/helpers/servers/docker';

const PORT = TEST_PORTS.MONGODB_X509;
const certsPath = join(__dirname, '../../../docker/mongodb-x509/certs');

/**
 * Skipped unless the X.509 MongoDB container is actually up. Probing once (~ms) beats letting
 * `waitForMongo` retry for 30s and then fail: across the six infra-gated suites that
 * wait accounted for 181s of the integration suite's 210s, and reported a missing
 * container as a broken test. Start it with `bun run test:docker:up`.
 */
const SERVICE_UP = await isServiceUp(PORT);

describe.skipIf(!SERVICE_UP)('X.509 Authentication Tests', () => {
  let clientFactory: MongoClientFactory;

  beforeAll(async () => {
    await waitForMongo(PORT);
    const sshTunnelManager = new SSHTunnelService();
    clientFactory = new MongoClientFactory(sshTunnelManager);
  });

  it('should connect with X.509 certificate', async () => {
    const connection: ConnectionData = {
      id: 'test-x509',
      uri: `mongodb://localhost:${PORT}`,
      name: 'X.509 Test',
      authMethod: 'x509',
      x509CertificatePath: join(certsPath, 'client.pem'),
      authSource: '$external',
      sslConfig: {
        enabled: true,
        allowInvalidCertificates: true,
        caCertificatePath: join(certsPath, 'ca.crt')
      }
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
