import { beforeAll, describe, expect, it } from 'bun:test';
import type { SSHHostKey } from '@shared/connectionTypes';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { SSHTunnelService } from '@sidecar/platform/sshTunnelService';
import { MongoClientFactory } from '@sidecar/providers/mongodb/client/mongoClientFactory';
import { rejection } from '@tests/helpers/rejection';
import {
  getContainerIp,
  isServiceUp,
  TEST_PORTS,
  waitForMongo
} from '@tests/helpers/servers/docker';
import { offeredHostKey } from '@tests/helpers/servers/sshHostKey';

const SCRAM_PORT = TEST_PORTS.MONGODB_SCRAM;
const SSH_PORT = TEST_PORTS.SSH_SERVER;

/**
 * Skipped unless the SSH server container is actually up. Probing once (~ms) beats letting
 * `waitForMongo` retry for 30s and then fail: across the six infra-gated suites that
 * wait accounted for 181s of the integration suite's 210s, and reported a missing
 * container as a broken test. Start it with `bun run test:docker:up`.
 */
const SERVICE_UP = await isServiceUp(SSH_PORT);

describe.skipIf(!SERVICE_UP)('SSH Tunnel + Authentication Tests', () => {
  let scramIp: string;
  let clientFactory: MongoClientFactory;
  let hostKey: SSHHostKey;

  beforeAll(async () => {
    // The server's key, recorded as a user's trust would record it.
    hostKey = await offeredHostKey(SSH_PORT);
    await waitForMongo(SCRAM_PORT, `mongodb://testuser:testpass@localhost:${SCRAM_PORT}`);
    scramIp = getContainerIp('monghoul-test-scram');
    clientFactory = new MongoClientFactory(new SSHTunnelService());
  });

  it('should connect through SSH tunnel with SCRAM auth', async () => {
    const connection: ConnectionData = {
      id: 'test-ssh-scram',
      uri: `mongodb://${scramIp}:27017`,
      name: 'SSH + SCRAM Test',
      authMethod: 'scram-sha-256',
      username: 'testuser',
      password: 'testpass',
      authSource: 'admin',
      sshConfig: {
        enabled: true,
        host: 'localhost',
        port: SSH_PORT,
        username: 'testuser',
        authMethod: 'password',
        password: 'testpass',
        hostKey
      }
    };

    // SSH handshake can time out (~20s default) under concurrent docker
    // contention when the integration suite runs many test files in parallel.
    // Retry once to absorb that flake without masking real auth failures.
    let lastError: unknown;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const client = await clientFactory.createClient(connection);
      try {
        await client.connect();
        const result = await client.db('admin').command({ ping: 1 });
        expect(result['ok']).toBe(1);
        return;
      } catch (err) {
        lastError = err;
      } finally {
        await clientFactory.closeClient(client);
      }
    }
    throw lastError;
  }, 60000);

  it('should fail SSH tunnel with wrong SCRAM credentials', async () => {
    const connection: ConnectionData = {
      id: 'test-ssh-scram-bad',
      uri: `mongodb://${scramIp}:27017`,
      name: 'SSH + Bad SCRAM Test',
      authMethod: 'scram-sha-256',
      username: 'testuser',
      password: 'wrongpass',
      authSource: 'admin',
      sshConfig: {
        enabled: true,
        host: 'localhost',
        port: SSH_PORT,
        username: 'testuser',
        authMethod: 'password',
        password: 'testpass',
        hostKey
      }
    };

    const client = await clientFactory.createClient(connection);
    await rejection(client.connect());
    await clientFactory.closeClient(client);
  });
});
