import { afterAll, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { rejection } from '@tests/helpers/rejection';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import {
  type FixtureRole,
  type FixtureServer,
  fixtureConfig,
  poolerAdminConfig,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import pg from 'pg';
import { seedSha } from '../../../../scripts/lib/fixtures/postgresFixtureControl';

/**
 * The PostgreSQL fixture itself: the pinned versions, the seed, the roles, TLS and the pooler
 * answer as the later suites expect. Run with `bun run test:postgres`.
 */

const ROOT = REPO_ROOT;
const CA = readFileSync(join(ROOT, 'docker/postgresql/certs/ca.crt'), 'utf8');
const up = await postgresFixtureUp();
const clients: pg.Client[] = [];

async function connect(
  server: FixtureServer,
  role: FixtureRole = 'admin',
  ssl?: pg.ClientConfig['ssl']
): Promise<pg.Client> {
  const client = new pg.Client({ ...fixtureConfig(server, role), ssl: ssl ?? false });
  clients.push(client);
  await client.connect();
  return client;
}

afterAll(async () => {
  await Promise.all(clients.map((client) => client.end().catch(() => {})));
});

describe.skipIf(!up)('the PostgreSQL fixture', () => {
  it('runs PostgreSQL 15.19 and 18.6, and PgBouncer in front of 18', async () => {
    const versions: Record<string, string> = {};
    for (const server of ['pg15', 'pg18', 'pgbouncer'] as const) {
      const client = await connect(server);
      const { rows } = await client.query<{ v: string }>(
        "SELECT current_setting('server_version') AS v"
      );
      versions[server] = rows[0]!.v.split(' ')[0]!;
    }
    expect(versions).toEqual({ pg15: '15.19', pg18: '18.6', pgbouncer: '18.6' });
  });

  it('holds the seed in monghoul_provider_test, UTF-8, on each server', async () => {
    for (const server of ['pg15', 'pg18'] as const) {
      const client = await connect(server);
      const { rows } = await client.query(
        "SELECT (SELECT value FROM fixture_info WHERE key = 'seed') AS seed, current_database() AS db, " +
          "current_setting('server_encoding') AS enc, (SELECT count(*)::int FROM write_target) AS n"
      );
      expect(rows[0]).toEqual({ seed: 'p00', db: 'monghoul_provider_test', enc: 'UTF8', n: 50000 });
    }
  });

  it('starts from the seed files this checkout holds', async () => {
    for (const server of ['pg15', 'pg18'] as const) {
      const client = await connect(server);
      const { rows } = await client.query(`SELECT current_setting('monghoul.seed_sha') AS sha`);
      // 'unset' means the fixture did not start through `bun run test:postgres:up`.
      expect({ server, sha: rows[0].sha }).toEqual({ server, sha: seedSha(ROOT) });
    }
  });

  it.skipIf(process.env['MONGHOUL_PG_CI_FIXTURE'] === '1')(
    'keeps no data on a Docker volume, so a restart starts from the seed',
    async () => {
      const proc = Bun.spawn(
        [
          'docker',
          'inspect',
          '-f',
          '{{.Name}} {{range .Mounts}}{{.Type}}:{{.Destination}} {{end}}',
          'monghoul-pgtest-15',
          'monghoul-pgtest-18',
          'monghoul-pgtest-pgbouncer',
          'monghoul-pgtest-ssh'
        ],
        { stdout: 'pipe' }
      );
      const text = await new Response(proc.stdout).text();
      expect(await proc.exited).toBe(0);
      const lines = text.trim().split(/\r?\n/);
      expect(lines).toHaveLength(4);
      expect(lines.filter((line) => line.includes('volume:'))).toEqual([]);
    }
  );

  it('the reader only reads; the writer writes the test tables, not the seed marker', async () => {
    const reader = await connect('pg18', 'reader');
    expect((await reader.query('SELECT count(*)::int AS n FROM merge_target')).rows[0]).toEqual({
      n: 2
    });
    for (const sql of [
      "INSERT INTO commit_log (id) VALUES ('reader-must-fail')",
      'UPDATE merge_target SET v = v',
      'DELETE FROM merge_target WHERE false'
    ]) {
      const refused = await rejection<pg.DatabaseError>(reader.query(sql));
      expect({ sql, code: refused.code }).toEqual({ sql, code: '42501' });
    }
    const writer = await connect('pg18', 'writer');
    await writer.query('BEGIN');
    await writer.query("INSERT INTO commit_log (id) VALUES ('writer-can-write')");
    await writer.query('ROLLBACK');
    const marker = await rejection<pg.DatabaseError>(
      writer.query(`UPDATE fixture_info SET value = 'x'`)
    );
    expect(marker.code).toBe('42501');
  });

  it('verified TLS with the fixture CA connects to each server', async () => {
    for (const server of ['pg15', 'pg18'] as const) {
      const client = await connect(server, 'admin', { ca: CA, servername: 'localhost' });
      const { rows } = await client.query(
        'SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()'
      );
      expect(rows[0]).toEqual({ ssl: true });
    }
  });

  it('the pooler pools by transaction: a backend serves another client between statements', async () => {
    const pid = async (client: pg.Client) =>
      (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
    // The role monghoul_pool has its own pool, so no other case holds these servers.
    const x = await connect('pgbouncer', 'pool');
    const y = await connect('pgbouncer', 'pool');
    const xFirst = await pid(x);
    // X holds no transaction, so its backend is free; PgBouncer hands out the last freed one.
    await y.query('BEGIN');
    const yPid = await pid(y);
    const xSecond = await pid(x);
    await y.query('ROLLBACK');
    // In session pooling X would keep its backend, and Y could never have it.
    expect(yPid).toBe(xFirst);
    expect(xSecond).not.toBe(xFirst);
  });

  it('the pooler runs in transaction mode with two servers per pool', async () => {
    const admin = new pg.Client(poolerAdminConfig());
    clients.push(admin);
    await admin.connect();
    const { rows } = await admin.query('SHOW CONFIG');
    const config = Object.fromEntries(
      rows
        .filter((row) => ['pool_mode', 'default_pool_size'].includes(row.key))
        .map((row) => [row.key, row.value])
    );
    expect(config).toEqual({ pool_mode: 'transaction', default_pool_size: '2' });
  });

  it('the pooler forwards a query of each role it lists', async () => {
    for (const role of ['admin', 'reader', 'writer', 'pool'] as const) {
      const client = await connect('pgbouncer', role);
      expect((await client.query('SELECT current_user AS u')).rows[0]).toEqual({
        u: `monghoul_${role}`
      });
    }
  });
});
