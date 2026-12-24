/**
 * Starts and stops the PostgreSQL test fixture (`docker/docker-compose.postgresql-test.yml`,
 * `scripts/lib/fixtures/postgresFixtureControl.ts`).
 *
 *   bun run test:postgres:up     check the owner and the ports, start the fixture, wait for health
 *   bun run test:postgres:down   remove this compose project's containers and volumes only
 *
 * One fixture runs per machine. A fixture that another checkout started is that checkout's to
 * stop: both commands name it and do nothing. A port that another process holds fails `up` with
 * its number.
 */
import { resolve } from 'node:path';
import { fixtureCommand } from '../lib/fixtures/fixtureControl';
import { POSTGRES_FIXTURE } from '../lib/fixtures/postgresFixtureControl';

const ROOT = resolve(import.meta.dir, '..', '..');

process.exit(
  await fixtureCommand(
    POSTGRES_FIXTURE,
    ROOT,
    process.argv[2],
    'usage: bun run scripts/fixtures/postgres-fixture.ts up|down'
  )
);
