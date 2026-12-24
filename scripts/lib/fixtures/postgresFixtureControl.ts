/**
 * The PostgreSQL test fixture's control (`docker/docker-compose.postgresql-test.yml`).
 * `scripts/fixtures/postgres-fixture.ts` is its command line; the cases test these functions. The rules (one
 * fixture per machine, the seed hash, the held-port check) are in `fixtureControl.ts`.
 */
import {
  composeArgsOf,
  type FixtureSpec,
  foreignOwner,
  portHeld,
  projectOwners,
  sameFolder,
  seedShaOf
} from './fixtureControl';

export { foreignOwner, portHeld, sameFolder };

export const COMPOSE_FILE = 'docker/docker-compose.postgresql-test.yml';

/** The fixture's containers and their loopback ports. */
export const FIXTURE_CONTAINERS: Record<string, number> = {
  'monghoul-pgtest-15': 25432,
  'monghoul-pgtest-18': 25433,
  'monghoul-pgtest-pgbouncer': 25434,
  'monghoul-pgtest-ssh': 25422
};

/** The files whose content the servers must start from. */
export const SEED_FILES = ['tests/fixtures/postgresql/seed.sql', 'docker/postgresql/start.sh'];

export const POSTGRES_FIXTURE: FixtureSpec = {
  engine: 'PostgreSQL',
  composeFile: COMPOSE_FILE,
  project: 'monghoul-pgtest',
  containers: Object.fromEntries(
    Object.entries(FIXTURE_CONTAINERS).map(([name, port]) => [name, [port]])
  ),
  seedEnv: 'MONGHOUL_PG_SEED_SHA',
  seedFiles: SEED_FILES,
  downScript: 'test:postgres:down'
};

/** The SHA-256 of the seed files, in order, with their line ends made LF. */
export function seedSha(root: string, files: string[] = SEED_FILES): string {
  return seedShaOf(root, files);
}

/** The `docker compose` arguments for `up` or `down`. `down` removes this project's volumes. */
export function composeArgs(command: 'up' | 'down'): string[] {
  return composeArgsOf(COMPOSE_FILE, command);
}

/** The running fixture containers and the checkout that started each one. */
export function fixtureOwners(): Promise<Map<string, string>> {
  return projectOwners(POSTGRES_FIXTURE.project);
}
