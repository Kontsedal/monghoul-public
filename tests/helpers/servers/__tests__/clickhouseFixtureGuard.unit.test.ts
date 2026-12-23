import { describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { rejection } from '@tests/helpers/rejection';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import {
  CH_FIXTURE_USERS,
  ChFixtureGuardError,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { readSources, type SourceFile, sampleSource } from '@tests/helpers/sourceCode';
import {
  CLICKHOUSE_CONTAINERS,
  CLICKHOUSE_FIXTURE,
  CLICKHOUSE_SEED_FILES
} from '../../../../scripts/lib/fixtures/clickhouseFixtureControl';
import { composeArgsOf, seedShaOf } from '../../../../scripts/lib/fixtures/fixtureControl';

/** The ClickHouse fixture's guard and control, as PostgreSQL's. */

const ROOT = REPO_ROOT;

describe('the ClickHouse fixture guard', () => {
  it('takes loopback hosts only, unless a CI fixture is named with exactly 1', () => {
    expect(chFixtureHost({})).toBe('127.0.0.1');
    expect(chFixtureHost({ MONGHOUL_CH_FIXTURE_HOST: '::1' })).toBe('::1');
    expect(() => chFixtureHost({ MONGHOUL_CH_FIXTURE_HOST: '10.0.0.5' })).toThrow(
      ChFixtureGuardError
    );
    expect(() =>
      chFixtureHost({ MONGHOUL_CH_FIXTURE_HOST: 'ci-host', MONGHOUL_CH_CI_FIXTURE: 'true' })
    ).toThrow(ChFixtureGuardError);
    expect(
      chFixtureHost({ MONGHOUL_CH_FIXTURE_HOST: 'ci-host', MONGHOUL_CH_CI_FIXTURE: '1' })
    ).toBe('ci-host');
  });

  it('probes both ports of each server and the SSH server on the fixture host', async () => {
    const asked: string[] = [];
    const probe = async (port: number, _timeout: number, host: string) => {
      asked.push(`${host}:${port}`);
      return true;
    };
    expect(await clickhouseFixtureUp({ MONGHOUL_CH_FIXTURE_HOST: '::1' }, probe)).toBe(true);
    expect(asked).toEqual(['::1:28263', '::1:28264', '::1:28268', '::1:28269', '::1:28222']);
  });

  it('a fixture that is only partly up skips, or fails naming the missing part', async () => {
    const tlsDown = async (port: number) => port !== 28269;
    expect(await clickhouseFixtureUp({}, tlsDown)).toBe(false);
    const error = await rejection<ChFixtureGuardError>(
      clickhouseFixtureUp({ MONGHOUL_CH_REQUIRED: '1' }, tlsDown)
    );
    expect(error).toBeInstanceOf(ChFixtureGuardError);
    expect(error.message).toBe(
      'The ClickHouse fixture is not up: ch268 (port 28269). Run bun run test:clickhouse:up.'
    );
  });

  it('every password is a fixture password, which the packaged smoke scans for', () => {
    for (const { password } of Object.values(CH_FIXTURE_USERS)) {
      expect(password).toStartWith('monghoul-fixture-');
    }
    const seed = readFileSync(join(ROOT, 'tests/fixtures/clickhouse/seed.sql'), 'utf8');
    for (const match of seed.matchAll(/BY '([^']+)'/g)) {
      expect(match[1]).toStartWith('monghoul-fixture-');
    }
  });

  it('test:clickhouse requires the fixture, and every live suite asks for it', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts['test:clickhouse']).toStartWith('MONGHOUL_CH_REQUIRED=1 ');
    expect(pkg.scripts['test:clickhouse']).toContain('tests/integration/providers/clickhouse');
    // A suite asks by calling the guard in its code; a comment does not.
    const asks = (file: SourceFile) => file.callsName('clickhouseFixtureUp');
    // The profile test runs on the store alone and starts no server, so it asks for nothing.
    const storeOnly = [
      'tests/integration/providers/clickhouse/clickhouseProfileWrites.integration.test.ts'
    ];
    const all = readSources('tests/integration/providers/clickhouse', /\.test\.ts$/);
    expect(all.map((file) => file.name)).toEqual(expect.arrayContaining(storeOnly));
    const suites = all.filter((file) => !storeOnly.includes(file.name));
    expect(suites.length).toBeGreaterThan(0);
    for (const suite of suites) {
      expect({ suite: suite.name, asks: asks(suite) }).toEqual({ suite: suite.name, asks: true });
    }
    const planted = '// const up = await clickhouseFixtureUp();\nexport {};';
    expect(asks(sampleSource('tests/integration/providers/clickhouse/x.test.ts', planted))).toBe(
      false
    );
  });
});

describe('the ClickHouse fixture control', () => {
  it('names its compose file, its project, both ports of each server and its seed files', () => {
    expect(CLICKHOUSE_FIXTURE.composeFile).toBe('docker/docker-compose.clickhouse-test.yml');
    expect(composeArgsOf(CLICKHOUSE_FIXTURE.composeFile, 'down')).toEqual([
      'docker',
      'compose',
      '-f',
      'docker/docker-compose.clickhouse-test.yml',
      'down',
      '-v',
      '--remove-orphans'
    ]);
    expect(CLICKHOUSE_CONTAINERS).toEqual({
      'monghoul-chtest-26-3': [28263, 28264],
      'monghoul-chtest-26-8': [28268, 28269],
      'monghoul-chtest-ssh': [28222]
    });
    const compose = readFileSync(join(ROOT, CLICKHOUSE_FIXTURE.composeFile), 'utf8');
    expect(compose).toContain(`name: ${CLICKHOUSE_FIXTURE.project}`);
    for (const [name, ports] of Object.entries(CLICKHOUSE_CONTAINERS)) {
      expect(compose).toContain(`container_name: ${name}`);
      for (const port of ports) expect(compose).toContain(`"127.0.0.1:${port}:`);
    }
    // The compose file names each mount from its own folder.
    const mount = (file: string) => {
      const path = relative(dirname(CLICKHOUSE_FIXTURE.composeFile), file).replaceAll('\\', '/');
      return path.startsWith('../') ? path : `./${path}`;
    };
    for (const file of CLICKHOUSE_SEED_FILES) expect(compose).toContain(`${mount(file)}:`);
  });

  it('the seed hash changes with either seed file, and not with line ends', () => {
    const dir = mkdtempSync(join(tmpdir(), 'monghoul-ch-seed-'));
    try {
      writeFileSync(join(dir, 'a'), 'one\ntwo\n');
      writeFileSync(join(dir, 'b'), 'three\n');
      const first = seedShaOf(dir, ['a', 'b']);
      writeFileSync(join(dir, 'a'), 'one\r\ntwo\r\n');
      expect(seedShaOf(dir, ['a', 'b'])).toBe(first);
      writeFileSync(join(dir, 'b'), 'three!\n');
      expect(seedShaOf(dir, ['a', 'b'])).not.toBe(first);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
