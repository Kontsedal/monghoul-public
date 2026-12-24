/**
 * The PostgreSQL fixture and its runner guard. Every live PostgreSQL case takes its connection
 * settings from here, never from the app's saved connections, `.env.prod` or a user secret.
 *
 * The guard:
 * - The host is loopback (`127.0.0.1`, `::1` or `localhost`). Another host needs
 *   `MONGHOUL_PG_CI_FIXTURE=1` with `MONGHOUL_PG_FIXTURE_HOST`, an explicit CI fixture.
 * - The database is `monghoul_provider_test`; any other name is refused.
 * - A refusal and a missing fixture name the server and the port only, never a URL or a password.
 *
 * `postgresFixtureUp()` answers whether the fixture listens. Under `bun run test:postgres`
 * (`MONGHOUL_PG_REQUIRED=1`) a missing server fails the suite instead: a release job cannot go
 * green on a skip. Under `bun run test:integration` the suites skip.
 */
import type { ClientConfig } from 'pg';
import { isServiceUp } from './docker';

export const FIXTURE_DATABASE = 'monghoul_provider_test';

/**
 * The connect timeout of a profile on the fixture. A loaded machine starves the fixture's Docker VM:
 * beside 14 busy threads on 16, a new connection's first byte took up to 11.5 s and a `select 1` on
 * an open one up to 11 s, with 12 client backends at most. A 5 s timeout then fails a case that
 * tests nothing about time.
 */
export const FIXTURE_CONNECT_TIMEOUT_MS = 30_000;

/** The fixture's servers and their loopback ports (`docker/docker-compose.postgresql-test.yml`). */
export const FIXTURE_SERVERS = {
  pg15: { port: 25432, serviceName: 'postgres15', major: 15 },
  pg18: { port: 25433, serviceName: 'postgres18', major: 18 },
  pgbouncer: { port: 25434, serviceName: 'pgbouncer', major: 18 }
} as const;

export type FixtureServer = keyof typeof FIXTURE_SERVERS;

/** The SSH server in the fixture's network, which reaches the servers by service name. */
export const FIXTURE_SSH = { port: 25422, username: 'testuser', password: 'testpass' } as const;

/** The fixture's roles. Test-only credentials; the seed and the compose file make them. */
export const FIXTURE_ROLES = {
  admin: { user: 'monghoul_admin', password: 'monghoul-fixture-admin' },
  reader: { user: 'monghoul_reader', password: 'monghoul-fixture-reader' },
  writer: { user: 'monghoul_writer', password: 'monghoul-fixture-writer' },
  // Its own PgBouncer pool: only the cases that need to know who holds the pool's servers use it.
  pool: { user: 'monghoul_pool', password: 'monghoul-fixture-pool' },
  // USAGE on the schema `catalog` and no SELECT on its tables.
  partial: { user: 'monghoul_partial', password: 'monghoul-fixture-partial' },
  // Its search_path puts planted functions before pg_catalog.
  trapped: { user: 'monghoul_trapped', password: 'monghoul-fixture-trapped' }
} as const;

export type FixtureRole = keyof typeof FIXTURE_ROLES;

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

export class FixtureGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FixtureGuardError';
  }
}

/** The fixture host, after the loopback rule. */
export function fixtureHost(env: Record<string, string | undefined> = process.env): string {
  const host = env['MONGHOUL_PG_FIXTURE_HOST'] ?? '127.0.0.1';
  if (!LOOPBACK.has(host) && env['MONGHOUL_PG_CI_FIXTURE'] !== '1') {
    throw new FixtureGuardError(
      'The PostgreSQL fixture host is not loopback; set MONGHOUL_PG_CI_FIXTURE=1 for a CI fixture.'
    );
  }
  return host;
}

/** `pg` settings for a fixture server and role. `database` must be the fixture's database. */
export function fixtureConfig(
  server: FixtureServer,
  role: FixtureRole = 'admin',
  options: { database?: string; env?: Record<string, string | undefined> } = {}
): ClientConfig {
  const database = options.database ?? FIXTURE_DATABASE;
  if (database !== FIXTURE_DATABASE) {
    throw new FixtureGuardError(
      `The PostgreSQL fixture runs against ${FIXTURE_DATABASE} only; refused another database.`
    );
  }
  const { user, password } = FIXTURE_ROLES[role];
  return {
    host: fixtureHost(options.env),
    port: FIXTURE_SERVERS[server].port,
    database,
    user,
    password,
    // Plain TCP unless a case asks for TLS; `pg` would otherwise read PGSSLMODE.
    ssl: false,
    connectionTimeoutMillis: 5000
  };
}

/**
 * Settings for PgBouncer's admin console (the database `pgbouncer`), the one database besides the
 * fixture's that a case may open, and only on the pooler.
 */
export function poolerAdminConfig(
  env: Record<string, string | undefined> = process.env
): ClientConfig {
  return { ...fixtureConfig('pgbouncer', 'admin', { env }), database: 'pgbouncer' };
}

/** A TCP probe: whether `port` on `host` answers. */
export type ServiceProbe = (port: number, timeoutMs: number, host: string) => Promise<boolean>;

/**
 * Whether every fixture server listens. With `MONGHOUL_PG_REQUIRED=1` a missing server throws,
 * so the suite fails.
 */
export async function postgresFixtureUp(
  env: Record<string, string | undefined> = process.env,
  probe: ServiceProbe = isServiceUp
): Promise<boolean> {
  const host = fixtureHost(env);
  const down: string[] = [];
  for (const [name, server] of Object.entries(FIXTURE_SERVERS)) {
    if (!(await probe(server.port, 1000, host))) down.push(`${name} (port ${server.port})`);
  }
  if (!(await probe(FIXTURE_SSH.port, 1000, host))) down.push(`ssh (port ${FIXTURE_SSH.port})`);
  if (down.length === 0) return true;
  if (env['MONGHOUL_PG_REQUIRED'] === '1') {
    throw new FixtureGuardError(
      `The PostgreSQL fixture is not up: ${down.join(', ')}. Run bun run test:postgres:up.`
    );
  }
  return false;
}

/**
 * Waits until backend `pid` runs a statement (`state = 'active'`). A cancel that reaches a backend
 * that is idle in its transaction is dropped by the server, so a cancel case waits for this first.
 * `control` must not be inside a transaction.
 */
export async function waitUntilActive(
  control: { query(text: string, values: unknown[]): Promise<{ rows: { state: string }[] }> },
  pid: number,
  timeoutMs = 5000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { rows } = await control.query('SELECT state FROM pg_stat_activity WHERE pid = $1', [
      pid
    ]);
    if (rows[0]?.state === 'active') return;
    if (Date.now() > deadline) throw new Error(`Backend ${pid} did not become active.`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
