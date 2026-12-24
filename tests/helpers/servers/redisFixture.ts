/**
 * The Redis fixture and its runner guard (`docker/docker-compose.redis-test.yml`). Every live Redis case
 * takes its connection settings from here, never from the app's saved connections, `.env.prod` or a
 * user secret.
 *
 * The guard is PostgreSQL's and ClickHouse's:
 * - The host is loopback. Another host needs `MONGHOUL_RD_CI_FIXTURE=1` with
 *   `MONGHOUL_RD_FIXTURE_HOST`, an explicit CI fixture.
 * - A refusal and a missing fixture name the server and the port only, never a password.
 *
 * `redisFixtureUp()` answers whether the fixture listens. Under `bun run test:redis`
 * (`MONGHOUL_RD_REQUIRED=1`) a missing server fails the suite instead.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RedisEndpoint } from '../../../src/sidecar/providers/redis/client/redisConnection';
import { REPO_ROOT } from '../repoRoot';
import { isServiceUp } from './docker';
import type { ServiceProbe } from './postgresFixture';

/**
 * The fixture's servers: the plain port, the TLS port, the service name, the server's kind and
 * version, and whether its TLS port asks for a client certificate.
 */
export const RD_SERVERS = {
  redis74: {
    port: 26374,
    tlsPort: 26375,
    serviceName: 'redis74',
    server: 'redis',
    version: '7.4.12',
    clientCertificate: false
  },
  redis8: {
    port: 26380,
    tlsPort: 26381,
    serviceName: 'redis8',
    server: 'redis',
    version: '8.10.3',
    clientCertificate: true
  },
  valkey8: {
    port: 26390,
    tlsPort: 26391,
    serviceName: 'valkey8',
    server: 'valkey',
    version: '8.1.11',
    clientCertificate: false
  }
} as const;

export type RdFixtureServer = keyof typeof RD_SERVERS;

export const RD_SERVER_NAMES = Object.keys(RD_SERVERS) as RdFixtureServer[];

/** The SSH server in the fixture's network, which reaches the servers by service name. */
export const RD_FIXTURE_SSH = { port: 26322, username: 'testuser', password: 'testpass' } as const;

/** The fixture's ACL users (`docker/redis/users.acl`). Test-only credentials. */
export const RD_FIXTURE_USERS = {
  admin: { user: 'monghoul_admin', password: 'monghoul-fixture-admin' },
  writer: { user: 'monghoul_writer', password: 'monghoul-fixture-writer' },
  reader: { user: 'monghoul_reader', password: 'monghoul-fixture-reader' },
  readonly: { user: 'monghoul_readonly', password: 'monghoul-fixture-readonly' },
  scoped: { user: 'monghoul_scoped', password: 'monghoul-fixture-scoped' },
  // The `default` user: a password only, with no user name.
  default: { user: null, password: 'monghoul-fixture-default' }
} as const;

export type RdFixtureUser = keyof typeof RD_FIXTURE_USERS;

/**
 * The TTL of the seed's keys that expire (`ttl:session`, `ttl:hash`, the field `a` of
 * `hash:fieldttl`), in milliseconds: one year, so the keys outlive any run of the fixture. A
 * fixture seeded with an older seed holds a shorter TTL, which is still under this bound.
 */
export const RD_SEED_TTL_MS = 31_536_000_000;

export const RD_ROOT = REPO_ROOT;

const certs = (file: string) => join(RD_ROOT, 'docker/redis/certs', file);
export const RD_CA_PATH = certs('ca.crt');
export const RD_OTHER_CA_PATH = certs('other-ca.crt');
export const rdPem = (file: 'ca.crt' | 'other-ca.crt' | 'client.crt' | 'client.key'): string =>
  readFileSync(certs(file), 'utf8');

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

export class RdFixtureGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RdFixtureGuardError';
  }
}

/** The fixture host, after the loopback rule. */
export function rdFixtureHost(env: Record<string, string | undefined> = process.env): string {
  const host = env['MONGHOUL_RD_FIXTURE_HOST'] ?? '127.0.0.1';
  if (!LOOPBACK.has(host) && env['MONGHOUL_RD_CI_FIXTURE'] !== '1') {
    throw new RdFixtureGuardError(
      'The Redis fixture host is not loopback; set MONGHOUL_RD_CI_FIXTURE=1 for a CI fixture.'
    );
  }
  return host;
}

/**
 * The endpoint of a fixture server for a user: plain, or TLS with the fixture CA (and the client
 * certificate where the server asks for one).
 */
export function rdEndpoint(
  server: RdFixtureServer,
  user: RdFixtureUser = 'admin',
  options: { tls?: boolean } = {}
): RedisEndpoint {
  const spec = RD_SERVERS[server];
  const host = rdFixtureHost();
  const credentials = RD_FIXTURE_USERS[user];
  return {
    dialHost: host,
    port: options.tls ? spec.tlsPort : spec.port,
    serverName: host === '127.0.0.1' ? 'localhost' : host,
    tls: options.tls
      ? {
          caPem: rdPem('ca.crt'),
          certPem: spec.clientCertificate ? rdPem('client.crt') : null,
          keyPem: spec.clientCertificate ? rdPem('client.key') : null
        }
      : null,
    username: credentials.user,
    password: credentials.password
  };
}

/** Whether every fixture server listens. With `MONGHOUL_RD_REQUIRED=1` a missing one throws. */
export async function redisFixtureUp(
  env: Record<string, string | undefined> = process.env,
  probe: ServiceProbe = isServiceUp
): Promise<boolean> {
  const host = rdFixtureHost(env);
  const down: string[] = [];
  for (const [name, server] of Object.entries(RD_SERVERS)) {
    for (const port of [server.port, server.tlsPort]) {
      if (!(await probe(port, 1000, host))) down.push(`${name} (port ${port})`);
    }
  }
  if (!(await probe(RD_FIXTURE_SSH.port, 1000, host))) {
    down.push(`ssh (port ${RD_FIXTURE_SSH.port})`);
  }
  if (down.length === 0) return true;
  if (env['MONGHOUL_RD_REQUIRED'] === '1') {
    throw new RdFixtureGuardError(
      `The Redis fixture is not up: ${down.join(', ')}. Run bun run test:redis:up.`
    );
  }
  return false;
}
