import { describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { rejection } from '@tests/helpers/rejection';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import {
  FIXTURE_DATABASE,
  FixtureGuardError,
  fixtureConfig,
  fixtureHost,
  poolerAdminConfig,
  postgresFixtureUp
} from '@tests/helpers/servers/postgresFixture';
import { readSources, type SourceFile, sampleSource } from '@tests/helpers/sourceCode';
import {
  composeArgs,
  foreignOwner,
  portHeld,
  seedSha
} from '../../../../scripts/lib/fixtures/postgresFixtureControl';

/** The PostgreSQL fixture's runner guard and control. */

const ROOT = REPO_ROOT;

function thrown(body: () => unknown): Error {
  try {
    body();
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected a throw');
}

describe('the fixture guard', () => {
  it('takes loopback hosts only, unless a CI fixture is named with exactly 1', () => {
    expect(fixtureHost({})).toBe('127.0.0.1');
    expect(fixtureHost({ MONGHOUL_PG_FIXTURE_HOST: '::1' })).toBe('::1');
    expect(fixtureHost({ MONGHOUL_PG_FIXTURE_HOST: 'localhost' })).toBe('localhost');
    const refused = [
      '10.0.0.5',
      'db.example.com',
      '127.0.0.2',
      '0.0.0.0',
      'db.localhost',
      'localhost.example.com'
    ];
    for (const host of refused) {
      const error = thrown(() => fixtureHost({ MONGHOUL_PG_FIXTURE_HOST: host }));
      expect(error).toBeInstanceOf(FixtureGuardError);
      expect(error.message).not.toContain(host);
    }
    for (const flag of ['0', 'true', 'yes', '']) {
      const env = { MONGHOUL_PG_FIXTURE_HOST: 'postgres18', MONGHOUL_PG_CI_FIXTURE: flag };
      expect(thrown(() => fixtureHost(env))).toBeInstanceOf(FixtureGuardError);
    }
    expect(
      fixtureHost({ MONGHOUL_PG_FIXTURE_HOST: 'postgres18', MONGHOUL_PG_CI_FIXTURE: '1' })
    ).toBe('postgres18');
  });

  it('refuses any database but the fixture database', () => {
    expect(fixtureConfig('pg18').database).toBe(FIXTURE_DATABASE);
    for (const database of ['postgres', 'template1', 'monghoul', 'MONGHOUL_PROVIDER_TEST']) {
      const error = thrown(() => fixtureConfig('pg18', 'admin', { database }));
      expect(error).toBeInstanceOf(FixtureGuardError);
    }
    // The pooler's admin console is the one exception, and only on the pooler.
    expect(poolerAdminConfig({})).toMatchObject({ port: 25434, database: 'pgbouncer' });
  });

  it('builds settings, not a URL, for each server and role, with TLS off unless asked', () => {
    expect(fixtureConfig('pg15', 'reader', { env: {} })).toEqual({
      host: '127.0.0.1',
      port: 25432,
      database: 'monghoul_provider_test',
      user: 'monghoul_reader',
      password: 'monghoul-fixture-reader',
      ssl: false,
      connectionTimeoutMillis: 5000
    });
    expect(fixtureConfig('pgbouncer', 'pool', { env: {} })).toMatchObject({
      port: 25434,
      user: 'monghoul_pool'
    });
    expect(fixtureConfig('pg18', 'writer', { env: {} }).port).toBe(25433);
  });

  it('probes every server and the SSH server on the fixture host', async () => {
    const asked: string[] = [];
    const probe = async (port: number, _timeout: number, host: string) => {
      asked.push(`${host}:${port}`);
      return true;
    };
    expect(await postgresFixtureUp({ MONGHOUL_PG_FIXTURE_HOST: '::1' }, probe)).toBe(true);
    expect(asked).toEqual(['::1:25432', '::1:25433', '::1:25434', '::1:25422']);
  });

  it('a fixture that is only partly up skips, or fails naming the missing part', async () => {
    const onlyPg18Down = async (port: number) => port !== 25433;
    expect(await postgresFixtureUp({}, onlyPg18Down)).toBe(false);
    const error = await rejection<FixtureGuardError>(
      postgresFixtureUp({ MONGHOUL_PG_REQUIRED: '1' }, onlyPg18Down)
    );
    expect(error).toBeInstanceOf(FixtureGuardError);
    expect(error.message).toBe(
      'The PostgreSQL fixture is not up: pg18 (port 25433). Run bun run test:postgres:up.'
    );
    const allDown = async () => false;
    expect(
      (await rejection(postgresFixtureUp({ MONGHOUL_PG_REQUIRED: '1' }, allDown))).message
    ).toBe(
      'The PostgreSQL fixture is not up: pg15 (port 25432), pg18 (port 25433), pgbouncer (port 25434), ssh (port 25422). Run bun run test:postgres:up.'
    );
  });

  it('test:postgres requires the fixture, and every live suite asks for it', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts['test:postgres']).toStartWith('MONGHOUL_PG_REQUIRED=1 ');
    expect(pkg.scripts['test:postgres']).toContain('tests/integration/providers/postgresql');
    // A suite asks by calling the guard in its code; a comment or a probe of its own does not.
    const asks = (file: SourceFile) => file.callsName('postgresFixtureUp');
    const probes = (file: SourceFile) => file.callsName('isServiceUp');
    // The profile tests run on the store alone and start no server, so they ask for nothing.
    const storeOnly = [
      'tests/integration/providers/postgresql/postgresqlProfileReads.integration.test.ts',
      'tests/integration/providers/postgresql/postgresqlProfileWrites.integration.test.ts'
    ];
    const all = readSources('tests/integration/providers/postgresql', /\.test\.ts$/);
    expect(all.map((file) => file.name)).toEqual(expect.arrayContaining(storeOnly));
    const suites = all.filter((file) => !storeOnly.includes(file.name));
    expect(suites.length).toBeGreaterThan(0);
    for (const suite of suites) {
      expect({ suite: suite.name, asks: asks(suite), probes: probes(suite) }).toEqual({
        suite: suite.name,
        asks: true,
        probes: false
      });
    }
    const planted = sampleSource(
      'tests/integration/providers/postgresql/x.test.ts',
      '// const up = await postgresFixtureUp();\nconst up = await isServiceUp(25433);'
    );
    expect([asks(planted), probes(planted)]).toEqual([false, true]);
  });
});

describe('the fixture control', () => {
  it('down removes this project with its volumes; up waits for health', () => {
    expect(composeArgs('down')).toEqual([
      'docker',
      'compose',
      '-f',
      'docker/docker-compose.postgresql-test.yml',
      'down',
      '-v',
      '--remove-orphans'
    ]);
    expect(composeArgs('up').slice(-4)).toEqual(['up', '-d', '--build', '--wait']);
  });

  it('finds a port held on loopback, IPv6 loopback, every address or a LAN address', async () => {
    // Each layer of the check sees a listener the others miss (measured on Windows): only the
    // IPv6 connect sees `::1`, and only the wildcard bind sees a LAN address.
    const lan = Object.values(networkInterfaces())
      .flat()
      .find((entry) => entry && entry.family === 'IPv4' && !entry.internal)?.address;
    const hosts = ['127.0.0.1', '0.0.0.0', '::1', ...(lan ? [lan] : [])];
    for (const host of hosts) {
      const server = createServer();
      const port = await new Promise<number>((resolve) =>
        server.listen(0, host, () => resolve((server.address() as { port: number }).port))
      );
      try {
        expect({ host, held: await portHeld(port) }).toEqual({ host, held: true });
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
      expect({ host, held: await portHeld(port) }).toEqual({ host, held: false });
    }
  });

  it('names a fixture that another checkout started', () => {
    const here = ROOT;
    const ours = new Map([['monghoul-pgtest-15', here.toUpperCase()]]);
    expect(foreignOwner(ours, here)).toBeNull();
    const theirs = new Map([
      ['monghoul-pgtest-15', here],
      ['monghoul-pgtest-18', join(here, '..', 'monghoul-p00s02r')]
    ]);
    expect(foreignOwner(theirs, here)).toBe(join(here, '..', 'monghoul-p00s02r'));
  });

  it('the seed hash changes with either seed file, and not with line ends', () => {
    const dir = mkdtempSync(join(tmpdir(), 'monghoul-seed-'));
    try {
      const files = ['a.sql', 'b.sh'];
      writeFileSync(join(dir, 'a.sql'), 'SELECT 1;\n');
      writeFileSync(join(dir, 'b.sh'), 'exec x\n');
      const sha = seedSha(dir, files);
      expect(sha).toMatch(/^[0-9a-f]{64}$/);
      writeFileSync(join(dir, 'a.sql'), 'SELECT 1;\r\n');
      expect(seedSha(dir, files)).toBe(sha);
      writeFileSync(join(dir, 'a.sql'), 'SELECT 2;\n');
      const changedSeed = seedSha(dir, files);
      expect(changedSeed).not.toBe(sha);
      writeFileSync(join(dir, 'a.sql'), 'SELECT 1;\n');
      writeFileSync(join(dir, 'b.sh'), 'exec y\n');
      expect(seedSha(dir, files)).not.toBe(sha);
      expect(seedSha(dir, files)).not.toBe(changedSeed);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(seedSha(ROOT)).toMatch(/^[0-9a-f]{64}$/);
  });
});
