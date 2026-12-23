import { beforeAll, describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { SSHTunnelService } from '@sidecar/platform/sshTunnelService';
import { MongoClientFactory } from '@sidecar/providers/mongodb/client/mongoClientFactory';
import { splitUriCredential } from '@sidecar/providers/profile/secretRules';
import { applyStoredPassword } from '@sidecar/providers/profile/sessionPasswords';
import { rejection } from '@tests/helpers/rejection';
import { getContainerIp, isServiceUp, TEST_PORTS } from '@tests/helpers/servers/docker';

/**
 * A connection through a SOCKS5 proxy.
 *
 * `socks` is an OPTIONAL peer of the driver: without it, any URI naming `proxyHost` fails with
 * `MongoMissingDependencyError: Optional module 'socks' not found`. And `proxyPassword` is a
 * credential the app takes out of the stored URI and puts back to connect, with a rule of its own
 * (`URI_OPTION_SECRETS`), so it has to be driven against a server.
 *
 * **The target MongoDB has no host port.** `mongodb-ssh-only` is reachable only from inside the
 * Docker network, so the proxy is the only route to it and a proxied test cannot pass by
 * accident. The last case here proves that: with the proxy options removed, the same connection
 * cannot reach the server at all.
 */
const PROXY_PORT = TEST_PORTS.SOCKS_PROXY;
const SERVICE_UP = await isServiceUp(PROXY_PORT);

describe.skipIf(!SERVICE_UP)('SOCKS5 proxy connections', () => {
  let clientFactory: MongoClientFactory;
  let target: string;

  beforeAll(() => {
    clientFactory = new MongoClientFactory(new SSHTunnelService());
    // The container's address on the test bridge. There is no mapped port to use instead.
    target = `${getContainerIp('monghoul-test-ssh-only')}:27017`;
  });

  /**
   * `timeout` is the app's own field and it becomes `serverSelectionTimeoutMS`. The failure cases
   * need it: without one the driver spends its 30s default RETRYING server selection before it
   * surfaces the proxy's rejection, which reads as a hung test rather than a refused login.
   */
  const connection = (options: string, timeout?: number): ConnectionData => ({
    id: 'socks',
    name: 'Proxied',
    uri: `mongodb://${target}/shop?${options}`,
    authMethod: 'none',
    ...(timeout ? { timeout } : {})
  });

  async function ping(conn: ConnectionData): Promise<number> {
    const client = await clientFactory.createClient(conn);
    try {
      const result = await client.db('shop').command({ ping: 1 });
      return result['ok'] as number;
    } finally {
      await client.close().catch(() => {});
    }
  }

  it('connects through a proxy that asks for nothing', async () => {
    expect(await ping(connection(`proxyHost=127.0.0.1&proxyPort=${PROXY_PORT}`))).toBe(1);
  }, 30000);

  it('connects through a proxy that requires a username and password', async () => {
    const conn = connection(
      `proxyHost=127.0.0.1&proxyPort=${PROXY_PORT}&proxyUsername=proxyuser&proxyPassword=proxypass`
    );
    expect(await ping(conn)).toBe(1);
  }, 30000);

  /**
   * The whole point of `URI_OPTION_SECRETS`, driven end to end for the first time.
   *
   * `splitUriCredential` is what a save runs: it takes the proxy password OUT of the string and
   * hands it back separately, and the stored URI keeps `proxyUsername` with no password — a
   * string the driver refuses to parse on its own. So this case fails in two different ways if
   * either half of the round trip is wrong, and it is the only test that would notice the
   * reinjection quietly stopping.
   */
  it('stores the proxy password out of the URI and still connects', async () => {
    const typed = connection(
      `proxyHost=127.0.0.1&proxyPort=${PROXY_PORT}&proxyUsername=proxyuser&proxyPassword=proxypass`
    );
    const { uri, optionSecrets } = splitUriCredential(typed);

    expect(uri).not.toContain('proxypass');
    expect(optionSecrets.proxyPassword).toBe('proxypass');

    // What the row now holds, and what every connect path reads.
    const stored: ConnectionData = { ...typed, uri, ...optionSecrets };
    expect(applyStoredPassword(stored)).toContain('proxyPassword=proxypass');
    expect(await ping(stored)).toBe(1);
  }, 30000);

  it('reports a wrong proxy password as a proxy failure', async () => {
    const conn = connection(
      `proxyHost=127.0.0.1&proxyPort=${PROXY_PORT}&proxyUsername=proxyuser&proxyPassword=wrong`,
      5000
    );
    const client = await clientFactory.createClient(conn);
    const error = await rejection(client.db('shop').command({ ping: 1 }));
    await client.close().catch(() => {});
    // Named by the proxy rather than by MongoDB, which is what tells a user where to look.
    expect(error.message).toContain('Socks5 Authentication failed');
  }, 30000);

  it('cannot reach the server without the proxy, which is what makes the cases above real', async () => {
    const client = await clientFactory.createClient(connection('readPreference=primary', 5000));
    const error = await rejection(client.db('shop').command({ ping: 1 }));
    await client.close().catch(() => {});
    expect(error.message).toContain('Server selection timed out');
  }, 30000);
});
