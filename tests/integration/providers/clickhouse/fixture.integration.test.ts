import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  CLICKHOUSE_CODES,
  type ClickhouseServerError
} from '@sidecar/providers/clickhouse/client/clickhouseErrors';
import {
  type ClickhouseEndpoint,
  ClickhouseTransportError,
  readText,
  sendChecked
} from '@sidecar/providers/clickhouse/client/clickhouseHttp';
import { rejection } from '@tests/helpers/rejection';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import {
  CH_CA_PATH,
  CH_FIXTURE_DATABASE,
  CH_FIXTURE_USERS,
  CH_OTHER_CA_PATH,
  CH_SERVER_NAMES,
  CH_SERVERS,
  type ChFixtureServer,
  type ChFixtureUser,
  chFixtureHost,
  clickhouseFixtureUp
} from '@tests/helpers/servers/clickhouseFixture';
import { clickhouseSeedSha } from '../../../../scripts/lib/fixtures/clickhouseFixtureControl';

/**
 * The ClickHouse fixture itself: the pinned versions, the seed, the users, TLS and the seed hash
 * answer as the later suites expect. Run with `bun run test:clickhouse`.
 */

const ROOT = REPO_ROOT;
const up = await clickhouseFixtureUp();

function endpoint(
  server: ChFixtureServer,
  user: ChFixtureUser = 'admin',
  tls: { caPath: string } | null = null
): ClickhouseEndpoint {
  const { user: username, password } = CH_FIXTURE_USERS[user];
  return {
    protocol: tls ? 'https' : 'http',
    dialHost: chFixtureHost(),
    port: tls ? CH_SERVERS[server].tlsPort : CH_SERVERS[server].port,
    identityHost: 'localhost',
    username,
    password,
    caPem: tls ? readFileSync(tls.caPath, 'utf8') : null,
    connectTimeoutMs: 5000
  };
}

async function text(target: ClickhouseEndpoint, query: string): Promise<string> {
  const answer = await sendChecked(target, {
    query: `${query} FORMAT TSVRaw`,
    database: CH_FIXTURE_DATABASE
  });
  return (await readText(answer.body)).trim();
}

/** `CHECK GRANT` of a right, as `1` or `0`; the statement takes no FORMAT clause. */
async function checkGrant(target: ClickhouseEndpoint, right: string): Promise<string> {
  const answer = await sendChecked(target, { query: `CHECK GRANT ${right}` });
  return (await readText(answer.body)).trim();
}

describe.skipIf(!up)('the ClickHouse fixture', () => {
  it('runs ClickHouse 26.3.60.2 and 26.8.34.13', async () => {
    const versions: Record<string, string> = {};
    for (const server of CH_SERVER_NAMES)
      versions[server] = await text(endpoint(server), 'SELECT version()');
    expect(versions).toEqual({ ch263: '26.3.60.2', ch268: '26.8.34.13' });
  });

  it('starts from the seed files this checkout holds', async () => {
    for (const server of CH_SERVER_NAMES) {
      const sha = await text(endpoint(server), "SELECT getMacro('seed_sha')");
      // 'unset' means the fixture did not start through `bun run test:clickhouse:up`.
      expect({ server, sha }).toEqual({ server, sha: clickhouseSeedSha(ROOT) });
    }
  });

  it('holds every object kind and the value types', async () => {
    const seeded = [
      'big_buyers:View',
      'daily_counts:SummingMergeTree',
      'daily_counts_mv:MaterializedView',
      'events:MergeTree',
      'fixture_info:MergeTree',
      'log_rows:Log',
      'memory_rows:Memory',
      'odd.name é:MergeTree',
      'unsorted:MergeTree',
      'user_names:Dictionary',
      'users:ReplacingMergeTree',
      'value_types:MergeTree',
      'write_target:MergeTree'
    ];
    // The seed's objects only: a live suite that runs at the same time, or one whose run crashed,
    // may hold tables of its own here.
    const names = seeded.map((entry) => `'${entry.slice(0, entry.lastIndexOf(':'))}'`).join(', ');
    for (const server of CH_SERVER_NAMES) {
      const engines = await text(
        endpoint(server),
        `SELECT arrayStringConcat(groupArray(concat(name, ':', engine)), ',') FROM (SELECT name, engine FROM system.tables WHERE database = '${CH_FIXTURE_DATABASE}' AND name IN (${names}) ORDER BY name)`
      );
      expect(engines.split(',')).toEqual(seeded);
      expect(await text(endpoint(server), 'SELECT count() FROM value_types')).toBe('3');
      expect(await text(endpoint(server), 'SELECT count() FROM events')).toBe('100000');
      expect(
        await text(endpoint(server), "SELECT value FROM fixture_info WHERE key = 'seed'")
      ).toBe('sf01');
    }
  });

  it('gives each user its rights: the reader reads, the read-only user sends no setting', async () => {
    const reader = endpoint('ch268', 'reader');
    expect(await text(reader, 'SELECT count() FROM users')).toBe('1000');
    const write = await rejection<ClickhouseServerError>(
      sendChecked(reader, { query: "INSERT INTO monghoul_ch_test.write_target VALUES (1, 'x', 1)" })
    );
    expect(write.code).toBe(CLICKHOUSE_CODES.ACCESS_DENIED);
    const ro = endpoint('ch268', 'readonly');
    expect(await text(ro, "SELECT getSetting('readonly')")).toBe('1');
    const setting = await rejection<ClickhouseServerError>(
      sendChecked(ro, { query: 'SELECT 1', settings: { max_execution_time: 5 } })
    );
    expect(setting.code).toBe(CLICKHOUSE_CODES.READONLY);
    const writer = endpoint('ch268', 'writer');
    const marker = await rejection<ClickhouseServerError>(
      sendChecked(writer, { query: "INSERT INTO monghoul_ch_test.fixture_info VALUES ('x', 'y')" })
    );
    expect(marker.code).toBe(CLICKHOUSE_CODES.ACCESS_DENIED);
    // The writer changes neither the marker's rows nor its columns, and it may write
    // the stage's test tables.
    for (const right of [
      'INSERT',
      'ALTER UPDATE',
      'ALTER DELETE',
      'ALTER ADD COLUMN',
      'ALTER DROP COLUMN',
      'ALTER MODIFY COLUMN',
      'ALTER RENAME COLUMN',
      'ALTER COMMENT COLUMN',
      'TRUNCATE',
      'DROP TABLE',
      'OPTIMIZE'
    ]) {
      const granted = await checkGrant(writer, `${right} ON monghoul_ch_test.fixture_info`);
      expect({ right, granted }).toEqual({ right, granted: '0' });
    }
    expect(await checkGrant(writer, 'INSERT ON monghoul_ch_test.write_target')).toBe('1');
    expect(await checkGrant(endpoint('ch268', 'readonly'), 'KILL QUERY ON *.*')).toBe('0');
  });

  it('answers HTTPS with the fixture CA and refuses a CA that signed nothing', async () => {
    for (const server of CH_SERVER_NAMES) {
      expect(await text(endpoint(server, 'reader', { caPath: CH_CA_PATH }), 'SELECT 1')).toBe('1');
      const refused = await rejection<ClickhouseTransportError>(
        text(endpoint(server, 'reader', { caPath: CH_OTHER_CA_PATH }), 'SELECT 1')
      );
      expect(refused).toBeInstanceOf(ClickhouseTransportError);
      expect(refused.reason).toBe('tls');
    }
  });

  it.skipIf(process.env['MONGHOUL_CH_CI_FIXTURE'] === '1')(
    'keeps no data on a Docker volume, so a restart starts from the seed',
    async () => {
      const proc = Bun.spawn(
        [
          'docker',
          'inspect',
          '-f',
          '{{.Name}} {{range .Mounts}}{{.Type}}:{{.Destination}} {{end}}',
          'monghoul-chtest-26-3',
          'monghoul-chtest-26-8'
        ],
        { stdout: 'pipe' }
      );
      const out = await new Response(proc.stdout).text();
      expect(await proc.exited).toBe(0);
      const lines = out.trim().split(/\r?\n/);
      expect(lines).toHaveLength(2);
      expect(lines.filter((line) => line.includes('volume:'))).toEqual([]);
    }
  );
});
