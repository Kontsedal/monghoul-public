/**
 * The PostgreSQL demo server.
 *
 * `docker/postgresql-demo/seed.sql` seeds it at the container's first start, so this module seeds
 * nothing. It reads: the seed's marker row and the server's databases. A database the seed did not
 * make is reported, not dropped. The data directory is a tmpfs, so `bun run demo:down && bun run
 * demo:up` clears it.
 */
import pg from 'pg';

export const POSTGRESQL_DEMO_URL = 'postgresql://monghoul_demo:monghoul-demo@127.0.0.1:54099/shop';

/** The databases the seed makes, and `postgres`, which the image makes. */
const SEEDED_DATABASES = ['analytics', 'postgres', 'shop'];

/** The value of `demo_info.seed_version` that this checkout's seed file writes. */
const SEED_VERSION = '8';

/** The connection lines a person types into the connection form. */
export function printPostgresqlDemoLogins(): void {
  console.log('PostgreSQL: 127.0.0.1:54099, database shop');
  console.log('  admin:  monghoul_demo / monghoul-demo');
  console.log('  reader: demo_reader / monghoul-demo-reader (partial grants, no analytics)');
  console.log('  writer: demo_writer / monghoul-demo-writer (writes in schema scratch only)');
}

/**
 * Checks the demo server and prints what is wrong. Answers false when the server does not answer,
 * holds another seed, or holds a database the seed did not make.
 */
export async function checkPostgresqlDemo(): Promise<boolean> {
  const client = new pg.Client({
    connectionString: POSTGRESQL_DEMO_URL,
    connectionTimeoutMillis: 5000
  });
  try {
    await client.connect();
  } catch (error) {
    console.log(
      `❌ The PostgreSQL demo server on 127.0.0.1:54099 does not answer: ${messageOf(error)}`
    );
    console.log('    `bun run demo:up` starts it.');
    return false;
  }
  try {
    const marker = await client
      .query<{ value: string }>("SELECT value FROM public.demo_info WHERE key = 'seed_version'")
      .catch(() => ({ rows: [] as { value: string }[] }));
    const version = marker.rows[0]?.value;
    if (version !== SEED_VERSION) {
      console.log(
        `❌ The PostgreSQL demo server holds seed version ${version ?? 'none'}, not ${SEED_VERSION}.`
      );
      console.log('    `bun run demo:down && bun run demo:up` starts it from this seed.');
      return false;
    }
    const { rows } = await client.query<{ datname: string }>(
      'SELECT datname FROM pg_database WHERE NOT datistemplate ORDER BY datname'
    );
    const names = rows.map((row) => row.datname);
    const stray = names.filter((name) => !SEEDED_DATABASES.includes(name));
    const missing = SEEDED_DATABASES.filter((name) => !names.includes(name));
    if (missing.length > 0) {
      console.log(`❌ The PostgreSQL demo server lacks: ${missing.join(', ')}.`);
      return false;
    }
    if (stray.length > 0) {
      console.log(`⚠️  ${stray.length} PostgreSQL database(s) were not made by the seed:`);
      for (const name of stray) console.log(`    ${name}`);
      console.log('    `bun run demo:down && bun run demo:up` starts the server from the seed.');
      return false;
    }
    console.log(`✅ The PostgreSQL demo server holds the seed (${SEEDED_DATABASES.join(', ')}).`);
    return true;
  } finally {
    await client.end();
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
