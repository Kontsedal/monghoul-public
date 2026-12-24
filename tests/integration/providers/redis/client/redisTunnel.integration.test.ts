import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import type { SSHConfig } from '@shared/connectionTypes';
import { SSHTunnelService } from '@sidecar/platform/sshTunnelService';
import { RedisConnection } from '@sidecar/providers/redis/client/redisConnection';
import type { RedisConnectionError } from '@sidecar/providers/redis/client/redisErrors';
import { replyText } from '@sidecar/providers/redis/client/redisReplies';
import { rejection } from '@tests/helpers/rejection';
import {
  RD_FIXTURE_SSH,
  RD_SERVER_NAMES,
  RD_SERVERS,
  rdEndpoint,
  redisFixtureUp
} from '@tests/helpers/servers/redisFixture';
import { offeredHostKey } from '@tests/helpers/servers/sshHostKey';

/**
 * Our own Redis client through the app's SSH tunnel with TLS on the far side: the socket dials the
 * tunnel's local port, and the certificate is checked against the server's own name, which the
 * tunnel does not change.
 */

const up = await redisFixtureUp();
const tunnels = new SSHTunnelService();

afterAll(() => tunnels.closeAllTunnels());

describe.skipIf(!up)('our own Redis client through the SSH tunnel', () => {
  let ssh: SSHConfig;

  beforeAll(async () => {
    ssh = {
      enabled: true,
      host: '127.0.0.1',
      port: RD_FIXTURE_SSH.port,
      username: RD_FIXTURE_SSH.username,
      authMethod: 'password',
      password: RD_FIXTURE_SSH.password,
      hostKey: await offeredHostKey(RD_FIXTURE_SSH.port)
    };
  });

  for (const server of RD_SERVER_NAMES) {
    const { serviceName } = RD_SERVERS[server];

    it(`${server}: TLS through the tunnel, checked against the service name`, async () => {
      // The far side's TLS port inside the fixture's network.
      const tunnel = await tunnels.createTunnel(ssh, serviceName, 6380);
      try {
        const base = rdEndpoint(server, 'admin', { tls: true });
        const through = {
          ...base,
          dialHost: '127.0.0.1',
          port: tunnel.localPort,
          serverName: serviceName
        };
        const connection = await RedisConnection.open(through, { connectTimeoutMs: 5000 });
        try {
          expect(replyText(await connection.call(['PING']))).toBe('PONG');
          expect(connection.hello['version']).toBe(RD_SERVERS[server].version);
        } finally {
          connection.close();
        }
        // The same tunnel with a saved host the certificate does not name is refused.
        const wrong = await rejection(
          RedisConnection.open(
            { ...through, serverName: 'not-the-server' },
            { connectTimeoutMs: 5000 }
          )
        );
        expect((wrong as RedisConnectionError).failure).toBe('tls');
      } finally {
        await tunnel.close();
      }
    });
  }
});
