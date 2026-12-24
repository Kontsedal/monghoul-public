/**
 * The Redis test fixture's control (`docker/docker-compose.redis-test.yml`). `scripts/fixtures/redis-fixture.ts` is
 * its command line. The rules (one fixture per machine, the seed hash, the held-port check) are in
 * `fixtureControl.ts`.
 */
import { type FixtureSpec, seedShaOf } from './fixtureControl';

/** The fixture's containers and their loopback ports (plain and TLS for each server). */
export const REDIS_CONTAINERS: Record<string, readonly number[]> = {
  'monghoul-rdtest-7-4': [26374, 26375],
  'monghoul-rdtest-8': [26380, 26381],
  'monghoul-rdtest-valkey-8': [26390, 26391],
  'monghoul-rdtest-ssh': [26322]
};

/** The files whose content the servers must start from. */
export const REDIS_SEED_FILES = [
  'tests/fixtures/redis/seed.redis',
  'tests/fixtures/redis/seed-redis74.redis',
  'tests/fixtures/redis/seed-redis8.redis',
  'tests/fixtures/redis/seed-valkey8.redis',
  'docker/redis/users.acl',
  'docker/redis/start.sh'
];

export const REDIS_FIXTURE: FixtureSpec = {
  engine: 'Redis',
  composeFile: 'docker/docker-compose.redis-test.yml',
  project: 'monghoul-rdtest',
  containers: REDIS_CONTAINERS,
  seedEnv: 'MONGHOUL_RD_SEED_SHA',
  seedFiles: REDIS_SEED_FILES,
  downScript: 'test:redis:down'
};

/** The SHA-256 of the Redis seed files. */
export function redisSeedSha(root: string): string {
  return seedShaOf(root, REDIS_SEED_FILES);
}
