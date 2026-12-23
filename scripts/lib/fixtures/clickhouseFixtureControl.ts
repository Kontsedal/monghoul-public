/**
 * The ClickHouse test fixture's control (`docker/docker-compose.clickhouse-test.yml`).
 * `scripts/fixtures/clickhouse-fixture.ts` is its command line. The rules (one fixture per machine, the seed
 * hash, the held-port check) are in `fixtureControl.ts`.
 */
import { type FixtureSpec, seedShaOf } from './fixtureControl';

/** The fixture's containers and their loopback ports (HTTP and HTTPS for each server). */
export const CLICKHOUSE_CONTAINERS: Record<string, readonly number[]> = {
  'monghoul-chtest-26-3': [28263, 28264],
  'monghoul-chtest-26-8': [28268, 28269],
  'monghoul-chtest-ssh': [28222]
};

/** The files whose content the servers must start from. */
export const CLICKHOUSE_SEED_FILES = [
  'tests/fixtures/clickhouse/seed.sql',
  'docker/clickhouse/config.d/monghoul.xml'
];

export const CLICKHOUSE_FIXTURE: FixtureSpec = {
  engine: 'ClickHouse',
  composeFile: 'docker/docker-compose.clickhouse-test.yml',
  project: 'monghoul-chtest',
  containers: CLICKHOUSE_CONTAINERS,
  seedEnv: 'MONGHOUL_CH_SEED_SHA',
  seedFiles: CLICKHOUSE_SEED_FILES,
  downScript: 'test:clickhouse:down'
};

/** The SHA-256 of the ClickHouse seed files. */
export function clickhouseSeedSha(root: string): string {
  return seedShaOf(root, CLICKHOUSE_SEED_FILES);
}
