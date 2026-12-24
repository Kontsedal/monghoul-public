import { beforeAll, describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { SSHTunnelService } from '@sidecar/platform/sshTunnelService';
import { MongoClientFactory } from '@sidecar/providers/mongodb/client/mongoClientFactory';
import { rejection } from '@tests/helpers/rejection';
import { isServiceUp, TEST_PORTS, waitForMongo } from '@tests/helpers/servers/docker';

// X.509 container has TLS enabled — we can test SSL without X.509 auth
const PORT = TEST_PORTS.MONGODB_X509;
const certsPath = join(__dirname, '../../../docker/mongodb-x509/certs');

/**
 * Skipped unless the TLS-enabled MongoDB container is actually up. Probing once (~ms) beats letting
 * `waitForMongo` retry for 30s and then fail: across the six infra-gated suites that
 * wait accounted for 181s of the integration suite's 210s, and reported a missing
 * container as a broken test. Start it with `bun run test:docker:up`.
 */
const SERVICE_UP = await isServiceUp(PORT);

describe.skipIf(!SERVICE_UP)('SSL/TLS Connection Tests', () => {
  let clientFactory: MongoClientFactory;

  beforeAll(async () => {
    await waitForMongo(PORT);
    clientFactory = new MongoClientFactory(new SSHTunnelService());
  });

  it('should connect with TLS enabled and CA certificate', async () => {
    const connection: ConnectionData = {
      id: 'test-ssl',
      uri: `mongodb://localhost:${PORT}`,
      name: 'SSL Test',
      authMethod: 'x509',
      x509CertificatePath: join(certsPath, 'client.pem'),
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
      await clientFactory.closeClient(client);
    }
  });

  /**
   * The CA path is checked BEFORE dialling, which is what this case is really about.
   *
   * `assertReadableCaCertificate` throws inside `buildMongoClientOptions`, on purpose, so the case
   * asserts on `createClient` and not on `client.connect()`: `FEATURES.md` promises "a CA path that
   * cannot be read is reported by name, before dialling", and a test that waits for `connect()`
   * cannot tell that promise from a TLS handshake failure.
   */
  it('reports an unreadable CA certificate by name, before dialling', async () => {
    const connection: ConnectionData = {
      id: 'test-ssl-bad-ca',
      uri: `mongodb://localhost:${PORT}`,
      name: 'SSL Bad CA Test',
      authMethod: 'x509',
      x509CertificatePath: join(certsPath, 'client.pem'),
      sslConfig: {
        enabled: true,
        allowInvalidCertificates: false,
        caCertificatePath: '/nonexistent/ca.pem'
      }
    };

    const error = await rejection(clientFactory.createClient(connection));
    expect(error.message).toContain('/nonexistent/ca.pem');
  });
});
