/**
 * Starts and stops the Redis test fixture (`docker/docker-compose.redis-test.yml`,
 * `scripts/lib/fixtures/redisFixtureControl.ts`).
 *
 *   bun run test:redis:up     check the owner and the ports, start the fixture, wait for health
 *   bun run test:redis:down   remove this compose project's containers and volumes only
 *
 * One fixture runs per machine, as for PostgreSQL's and ClickHouse's
 * (`scripts/lib/fixtures/fixtureControl.ts`).
 */
import { resolve } from 'node:path';
import { fixtureCommand } from '../lib/fixtures/fixtureControl';
import { REDIS_FIXTURE } from '../lib/fixtures/redisFixtureControl';

const ROOT = resolve(import.meta.dir, '..', '..');

process.exit(
  await fixtureCommand(
    REDIS_FIXTURE,
    ROOT,
    process.argv[2],
    'usage: bun run scripts/fixtures/redis-fixture.ts up|down'
  )
);
