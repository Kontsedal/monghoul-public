/**
 * The ClickHouse demo server.
 *
 * `docker/clickhouse-demo/initdb/*.sql` seeds it at the container's first start, so this module
 * seeds nothing. It reads, over the HTTP interface with `fetch`: the seed's marker row, the
 * server's databases, and the size of `demo.events`. A database the seed did not make is reported,
 * not dropped. The data directory is a tmpfs, so `bun run demo:down && bun run demo:up` clears it.
 *
 * The writer's databases (`45-writes.sql`): `demo_scratch` holds the tables for the grid, the
 * tree's actions and the import, and `demo_drop_me` is empty, so the writer may drop it, make it
 * again, or rename it to `demo_renamed`. The check accepts either name or none of them.
 */

export const CLICKHOUSE_DEMO_URL = 'http://127.0.0.1:58099';

/** The databases the seed makes that must be there. */
const SEEDED_DATABASES = ['demo', 'demo_archive', 'demo_scratch'];

/** The writer's database it may drop or rename: absent is not a fault. */
const OPTIONAL_DATABASES = ['demo_drop_me', 'demo_renamed'];

/** The databases a ClickHouse server keeps for itself. */
const SERVER_DATABASES = ['INFORMATION_SCHEMA', 'default', 'information_schema', 'system'];

/** The value of `demo.demo_info.seed_version` that this checkout's seed writes (90-marker.sql). */
export const SEED_VERSION = '2';

/** The rows of `demo.events` the seed inserts. */
const EVENT_ROWS = '3000000';

/** The connection lines a person types into the connection form. */
export function printClickhouseDemoLogins(): void {
  console.log('ClickHouse: 127.0.0.1:58099 (HTTP, no TLS), database demo');
  console.log('  admin:  monghoul_demo / monghoul-demo');
  console.log('  reader: demo_reader / monghoul-demo-reader (readonly = 1)');
  console.log(
    '  writer: demo_writer / monghoul-demo-writer (writes demo.scratch, demo_scratch and demo_drop_me)'
  );
  console.log(
    '  `bun run demo:commit-drop -- --clickhouse` loses each write answer on 127.0.0.1:58098.'
  );
}

/** Where the check reads, and as whom: the demo's admin by default. */
export interface ClickhouseDemoTarget {
  url: string;
  user: string;
  password: string;
}

/** The demo server as its admin. */
export const DEMO_TARGET: ClickhouseDemoTarget = {
  url: CLICKHOUSE_DEMO_URL,
  user: 'monghoul_demo',
  password: 'monghoul-demo'
};

/** One statement's answer as text lines; throws on an error answer. */
async function read(target: ClickhouseDemoTarget, query: string): Promise<string[]> {
  const response = await fetch(`${target.url}/`, {
    method: 'POST',
    body: `${query} FORMAT TSV`,
    headers: { 'X-ClickHouse-User': target.user, 'X-ClickHouse-Key': target.password },
    signal: AbortSignal.timeout(5000)
  });
  const text = await response.text();
  if (!response.ok) throw new Error(text.trim().split('\n')[0] ?? `HTTP ${response.status}`);
  return text.split('\n').filter((line) => line !== '');
}

/** A server that answers holds no seed: its marker's table or database is not there. */
const NO_SEED_CODE = /^Code: (60|81)\./;

/**
 * Checks the demo server and prints what is wrong. Answers false when the server does not answer or
 * refuses the login, holds another seed or not all of it, or holds a database the seed did not
 * make. A failure at any read is an answer, not a throw.
 */
export async function checkClickhouseDemo(
  target: ClickhouseDemoTarget = DEMO_TARGET
): Promise<boolean> {
  try {
    return await checkOnce(target);
  } catch (error) {
    console.log(
      `❌ The ClickHouse demo server on ${target.url} does not answer as the seed made it: ${messageOf(error)}`
    );
    console.log(
      '    `bun run demo:up` starts it, and `bun run demo:down && bun run demo:up` resets it.'
    );
    return false;
  }
}

async function checkOnce(target: ClickhouseDemoTarget): Promise<boolean> {
  const [version] = await read(
    target,
    "SELECT value FROM demo.demo_info WHERE key = 'seed_version'"
  ).catch((error: unknown) => {
    // Only a missing marker table or database means no seed; a refused login is an error.
    if (error instanceof Error && NO_SEED_CODE.test(error.message)) return [] as string[];
    throw error;
  });
  if (version !== SEED_VERSION) {
    console.log(
      `❌ The ClickHouse demo server holds seed version ${version ?? 'none'}, not ${SEED_VERSION}.`
    );
    console.log('    `bun run demo:down && bun run demo:up` starts it from this seed.');
    return false;
  }
  const names = await read(target, 'SELECT name FROM system.databases ORDER BY name');
  const own = names.filter((name) => !SERVER_DATABASES.includes(name));
  const missing = SEEDED_DATABASES.filter((name) => !own.includes(name));
  const stray = own.filter(
    (name) => !SEEDED_DATABASES.includes(name) && !OPTIONAL_DATABASES.includes(name)
  );
  if (missing.length > 0) {
    console.log(`❌ The ClickHouse demo server lacks: ${missing.join(', ')}.`);
    return false;
  }
  if (stray.length > 0) {
    console.log(`⚠️  ${stray.length} ClickHouse database(s) were not made by the seed:`);
    for (const name of stray) console.log(`    ${name}`);
    console.log('    `bun run demo:down && bun run demo:up` starts the server from the seed.');
    return false;
  }
  const [events] = await read(target, 'SELECT count() FROM demo.events');
  if (events !== EVENT_ROWS) {
    console.log(
      `❌ demo.events holds ${events ?? 'no'} rows, not ${EVENT_ROWS}: the seed did not finish.`
    );
    return false;
  }
  console.log(`✅ The ClickHouse demo server holds the seed (${SEEDED_DATABASES.join(', ')}).`);
  return true;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
