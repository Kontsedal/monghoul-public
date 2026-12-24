/**
 * The ClickHouse fixture and its runner guard (`docker/docker-compose.clickhouse-test.yml`). Every live
 * ClickHouse case takes its connection settings from here, never from the app's saved
 * connections, `.env.prod` or a user secret.
 *
 * The guard is PostgreSQL's (`postgresFixture.ts`):
 * - The host is loopback. Another host needs `MONGHOUL_CH_CI_FIXTURE=1` with
 *   `MONGHOUL_CH_FIXTURE_HOST`, an explicit CI fixture.
 * - A refusal and a missing fixture name the server and the port only, never a URL or a password.
 *
 * `clickhouseFixtureUp()` answers whether the fixture listens. Under `bun run test:clickhouse`
 * (`MONGHOUL_CH_REQUIRED=1`) a missing server fails the suite instead.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '../repoRoot';
import { isServiceUp } from './docker';
import type { ServiceProbe } from './postgresFixture';

/** The fixture's databases. */
export const CH_FIXTURE_DATABASE = 'monghoul_ch_test';
export const CH_OTHER_DATABASE = 'monghoul_ch_other';

/** The fixture's servers: the HTTP port, the HTTPS port, the service name and the version. */
export const CH_SERVERS = {
  ch263: { port: 28263, tlsPort: 28264, serviceName: 'clickhouse263', version: '26.3.60.2' },
  ch268: { port: 28268, tlsPort: 28269, serviceName: 'clickhouse268', version: '26.8.34.13' }
} as const;

export type ChFixtureServer = keyof typeof CH_SERVERS;

/** The live suites loop over both servers. */
export const CH_SERVER_NAMES = Object.keys(CH_SERVERS) as ChFixtureServer[];

/** The SSH server in the fixture's network, which reaches the servers by service name. */
export const CH_FIXTURE_SSH = { port: 28222, username: 'testuser', password: 'testpass' } as const;

/** The fixture's users. Test-only credentials; the compose file and the seed make them. */
export const CH_FIXTURE_USERS = {
  admin: { user: 'monghoul_admin', password: 'monghoul-fixture-admin' },
  reader: { user: 'monghoul_reader', password: 'monghoul-fixture-reader' },
  writer: { user: 'monghoul_writer', password: 'monghoul-fixture-writer' },
  // `readonly = 1` in its settings: it can send no setting, and it may not stop a query.
  readonly: { user: 'monghoul_readonly', password: 'monghoul-fixture-readonly' }
} as const;

export type ChFixtureUser = keyof typeof CH_FIXTURE_USERS;

const ROOT = REPO_ROOT;

/** The fixture CA, a second CA that signed nothing, and their paths. */
export const CH_CA_PATH = join(ROOT, 'docker/clickhouse/certs/ca.crt');
export const CH_OTHER_CA_PATH = join(ROOT, 'docker/clickhouse/certs/other-ca.crt');
export const chCa = (): string => readFileSync(CH_CA_PATH, 'utf8');

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

export class ChFixtureGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChFixtureGuardError';
  }
}

/** The fixture host, after the loopback rule. */
export function chFixtureHost(env: Record<string, string | undefined> = process.env): string {
  const host = env['MONGHOUL_CH_FIXTURE_HOST'] ?? '127.0.0.1';
  if (!LOOPBACK.has(host) && env['MONGHOUL_CH_CI_FIXTURE'] !== '1') {
    throw new ChFixtureGuardError(
      'The ClickHouse fixture host is not loopback; set MONGHOUL_CH_CI_FIXTURE=1 for a CI fixture.'
    );
  }
  return host;
}

/** A query as the fixture's admin user over plain HTTP; the answer's text, trimmed. */
export async function chAdmin(server: ChFixtureServer, query: string): Promise<string> {
  const admin = CH_FIXTURE_USERS.admin;
  const response = await fetch(`http://${chFixtureHost()}:${CH_SERVERS[server].port}/`, {
    method: 'POST',
    headers: { 'X-ClickHouse-User': admin.user, 'X-ClickHouse-Key': admin.password },
    body: query
  });
  const text = await response.text();
  if (!response.ok) throw new Error(text);
  return text.trim();
}

/** The rights the seed gives the writer in monghoul_ch_test (`seed.sql`). */
const WRITER_RIGHTS =
  'SELECT, SHOW, dictGet, INSERT, ALTER UPDATE, ALTER DELETE, ALTER ADD COLUMN, ALTER DROP COLUMN, ' +
  'ALTER MODIFY COLUMN, ALTER RENAME COLUMN, ALTER COMMENT COLUMN, CREATE TABLE, CREATE VIEW, ' +
  'DROP TABLE, DROP VIEW, TRUNCATE, OPTIMIZE';

/** A database of one suite's own on every fixture server. */
export interface ChSuiteDatabase {
  readonly name: string;
  /** Makes the database on every server and gives the writer the seed's rights in it. */
  create(): Promise<void>;
  /** Takes the rights back and drops the database; it never throws. */
  drop(): Promise<void>;
}

/**
 * A database of one suite's own. A suite that makes tables in monghoul_ch_test leaves them there
 * when its run crashes, and the fixture case and other suites read that database. A suite database
 * holds the suite's tables only: a crashed run leaves a database no other case reads, and the
 * fixture's tmpfs drops it at the next start. The name carries a random part, so two checkouts that
 * run the same suite at once do not meet. The reader and the read-only user get no right in it, so
 * their listings stay as the seed made them. `label` is lower-case letters, digits and `_`.
 */
export function chSuiteDatabase(label: string): ChSuiteDatabase {
  if (!/^[a-z0-9_]+$/.test(label)) throw new Error(`Not a suite database label: ${label}`);
  const name = `monghoul_ch_${label}_${crypto.randomUUID().slice(0, 8)}`;
  const writer = CH_FIXTURE_USERS.writer.user;
  return {
    name,
    async create() {
      for (const server of CH_SERVER_NAMES) {
        await chAdmin(server, `CREATE DATABASE ${name}`);
        await chAdmin(server, `GRANT ${WRITER_RIGHTS} ON ${name}.* TO ${writer}`);
      }
    },
    async drop() {
      for (const server of CH_SERVER_NAMES) {
        await chAdmin(server, `REVOKE ALL ON ${name}.* FROM ${writer}`).catch(() => '');
        await chAdmin(server, `DROP DATABASE IF EXISTS ${name} SYNC`).catch(() => '');
      }
    }
  };
}

/** Whether every fixture server listens. With `MONGHOUL_CH_REQUIRED=1` a missing one throws. */
export async function clickhouseFixtureUp(
  env: Record<string, string | undefined> = process.env,
  probe: ServiceProbe = isServiceUp
): Promise<boolean> {
  const host = chFixtureHost(env);
  const down: string[] = [];
  for (const [name, server] of Object.entries(CH_SERVERS)) {
    for (const port of [server.port, server.tlsPort]) {
      if (!(await probe(port, 1000, host))) down.push(`${name} (port ${port})`);
    }
  }
  if (!(await probe(CH_FIXTURE_SSH.port, 1000, host))) {
    down.push(`ssh (port ${CH_FIXTURE_SSH.port})`);
  }
  if (down.length === 0) return true;
  if (env['MONGHOUL_CH_REQUIRED'] === '1') {
    throw new ChFixtureGuardError(
      `The ClickHouse fixture is not up: ${down.join(', ')}. Run bun run test:clickhouse:up.`
    );
  }
  return false;
}
