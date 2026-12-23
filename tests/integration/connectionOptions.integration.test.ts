import { beforeAll, describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { SSHTunnelService } from '@sidecar/platform/sshTunnelService';
import { MongoClientFactory } from '@sidecar/providers/mongodb/client/mongoClientFactory';
import { buildMongoClientOptions } from '@sidecar/providers/mongodb/client/mongoClientOptions';
import { rejection } from '@tests/helpers/rejection';
import { TEST_PORTS, waitForMongo } from '@tests/helpers/servers/docker';

const PORT = TEST_PORTS.MONGODB_PLAIN;

describe('Connection Options Tests', () => {
  let clientFactory: MongoClientFactory;

  beforeAll(async () => {
    await waitForMongo(PORT);
    clientFactory = new MongoClientFactory(new SSHTunnelService());
  });

  it('should apply custom timeout', async () => {
    const connection: ConnectionData = {
      id: 'test-timeout',
      uri: `mongodb://localhost:${PORT}`,
      name: 'Timeout Test',
      timeout: 5000
    };

    const opts = buildMongoClientOptions(connection);
    expect(opts.serverSelectionTimeoutMS).toBe(5000);
    expect(opts.socketTimeoutMS).toBe(5000);
  });

  it('should timeout quickly with unreachable host', async () => {
    const connection: ConnectionData = {
      id: 'test-timeout-fail',
      uri: 'mongodb://192.0.2.1:27017', // RFC 5737 TEST-NET, guaranteed unreachable
      name: 'Timeout Fail Test',
      timeout: 2000
    };

    const client = await clientFactory.createClient(connection);
    const start = Date.now();
    await rejection(client.connect());
    const elapsed = Date.now() - start;
    // Should fail within ~3s (2s timeout + overhead), not 30s default
    expect(elapsed).toBeLessThan(10000);
  });

  it('should set directConnection for standard URI', () => {
    const opts = buildMongoClientOptions({
      id: 'test',
      name: 'Test',
      uri: 'mongodb://localhost:27017',
      databases: []
    } as ConnectionData);
    expect(opts.directConnection).toBe(true);
  });

  it('should not set directConnection for SRV URI', () => {
    const opts = buildMongoClientOptions({
      id: 'test',
      name: 'Test',
      uri: 'mongodb+srv://cluster.example.com',
      databases: []
    } as ConnectionData);
    expect(opts.directConnection).toBeUndefined();
  });

  it('should set replica set options', () => {
    const opts = buildMongoClientOptions({
      id: 'test',
      name: 'Test',
      uri: 'mongodb://localhost:27017',
      databases: [],
      connectionType: 'replica-set',
      replicaSetName: 'rs0',
      readPreference: 'secondary'
    } as ConnectionData);
    expect(opts.replicaSet).toBe('rs0');
    expect(opts.readPreference).toBe('secondary');
    expect(opts.directConnection).toBeUndefined();
  });
});
