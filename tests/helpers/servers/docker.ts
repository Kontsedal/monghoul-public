import { execSync } from 'node:child_process';
import { connect as tcpConnect } from 'node:net';
import { MongoClient } from 'mongodb';

/**
 * Static port assignments matching docker/docker-compose.test.yml.
 * All services are started before tests via:
 *   docker-compose -f docker/docker-compose.test.yml up -d
 */
export const TEST_PORTS = {
  MONGODB_PLAIN: 27025,
  MONGODB_SCRAM: 27018,
  MONGODB_X509: 27019,
  MONGODB_LDAP: 27020,
  LDAP_SERVER: 10389,
  MONGODB_KERBEROS: 27021,
  KDC: 10088,
  MONGODB_REPLICA: 27022,
  /** MONGODB-OIDC, issuer `http://localhost:28090/monghoul`, tokens last 1 hour. */
  MONGODB_OIDC: 27026,
  /** The same container, issuer `http://localhost:28090/monghoul-short`, tokens last 15 s. */
  MONGODB_OIDC_SHORT: 27027,
  /** The fake identity provider (mock-oauth2-server). Its URL must stay `localhost:28090`. */
  OIDC_IDP: 28090,
  SSH_SERVER: 2222,
  SOCKS_PROXY: 1080
} as const;

/**
 * Is anything listening on this port right now?
 *
 * A **fast, one-shot** TCP probe, deliberately not `waitForMongo`, which retries for 30s before
 * giving up. `docker/docker-compose.test.yml` defines nine services and most runs bring up only the two
 * the bulk of the suite needs (`mongodb-plain`, `mongodb-scram`). Without this probe the SSH,
 * Kerberos, LDAP, TLS/X.509 and replica-set suites spend most of the run waiting out their own
 * connect timeouts. So those suites gate on `describe.skipIf(!(await isServiceUp(PORT)))`, and a
 * missing container costs a few milliseconds and reads as "skipped" rather than as a red suite.
 *
 * Skipping is the honest outcome, not a cover-up: a test whose dependency was never started
 * has not failed, it has not run. Bring the service up (`bun run test:docker:up`) and the same
 * suite executes for real.
 *
 * `host` defaults to loopback, which is what a mapped port answers on. Pass a container IP to
 * ask the other question (whether the host can route into the Docker bridge at all), which is
 * OS-dependent and is why `sshTunnel.integration.test.ts` has to probe it rather than assume it.
 */
export function isServiceUp(port: number, timeoutMs = 500, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = tcpConnect({ port, host });
    const settle = (up: boolean) => {
      socket.destroy();
      resolve(up);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => settle(true));
    socket.once('timeout', () => settle(false));
    socket.once('error', () => settle(false));
  });
}

/**
 * Wait for a MongoDB instance to be ready by pinging it.
 */
export async function waitForMongo(port: number, uri?: string, timeout = 30000): Promise<void> {
  const connectionUri = uri || `mongodb://localhost:${port}`;
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      const client = new MongoClient(connectionUri, {
        serverSelectionTimeoutMS: 2000,
        connectTimeoutMS: 2000
      });
      await client.connect();
      await client.db('admin').command({ ping: 1 });
      await client.close();
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  throw new Error(`MongoDB on port ${port} not ready after ${timeout}ms`);
}

/**
 * Execute a command inside a running Docker container and return stdout.
 * Uses `docker exec` CLI (works with Bun, unlike dockerode on Windows).
 */
export function dockerExec(containerName: string, cmd: string[]): string {
  const args = ['docker', 'exec', containerName, ...cmd];
  return execSync(args.map((a) => `"${a}"`).join(' '), {
    encoding: 'utf-8',
    timeout: 30000
  }).trim();
}

/**
 * Get a container's IP address on the monghoul-test network.
 */
export function getContainerIp(containerName: string): string {
  const ip = execSync(
    `docker inspect --format "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}" ${containerName}`,
    { encoding: 'utf-8' }
  ).trim();
  if (!ip) {
    throw new Error(`Could not determine IP for container ${containerName}`);
  }
  return ip;
}
