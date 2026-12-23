/**
 * Starts and stops the ClickHouse test fixture (`docker/docker-compose.clickhouse-test.yml`,
 * `scripts/lib/fixtures/clickhouseFixtureControl.ts`).
 *
 *   bun run test:clickhouse:up     check the owner and the ports, start the fixture, wait for health
 *   bun run test:clickhouse:down   remove this compose project's containers and volumes only
 *
 * One fixture runs per machine, as for PostgreSQL's (`scripts/lib/fixtures/fixtureControl.ts`).
 */
import { resolve } from 'node:path';
import { CLICKHOUSE_FIXTURE } from '../lib/fixtures/clickhouseFixtureControl';
import { fixtureCommand } from '../lib/fixtures/fixtureControl';

const ROOT = resolve(import.meta.dir, '..', '..');

process.exit(
  await fixtureCommand(
    CLICKHOUSE_FIXTURE,
    ROOT,
    process.argv[2],
    'usage: bun run scripts/fixtures/clickhouse-fixture.ts up|down'
  )
);
