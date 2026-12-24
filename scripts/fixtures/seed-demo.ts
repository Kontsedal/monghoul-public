/**
 * Seeds the demo MongoDB instance (`docker/docker-compose.demo.yml`) with data that shows every feature.
 * The PostgreSQL and ClickHouse demo servers seed themselves at start, so this only checks them;
 * it writes the SQLite demo file and seeds the empty Redis server (databases 0 and 1 are flushed).
 *
 * Usage:
 *   bun run scripts/fixtures/seed-demo.ts          # start container + seed
 *   bun run scripts/fixtures/seed-demo.ts --seed   # seed only (container already running)
 *   bun run scripts/fixtures/seed-demo.ts --check  # report databases that are not seeded, and exit 1
 *   bun run scripts/fixtures/seed-demo.ts --drop-stray  # ... and drop them (MongoDB only)
 *   bun run scripts/fixtures/seed-demo.ts --down   # tear down container
 */

import { execSync } from 'node:child_process';
import { MongoClient } from 'mongodb';
import { seedAnalytics } from '../lib/demoSeeds/analytics';
import { seedBlogCMS } from '../lib/demoSeeds/blogCms';
import { checkClickhouseDemo, printClickhouseDemoLogins } from '../lib/demoSeeds/clickhouseDemo';
import { seedCompanyHR } from '../lib/demoSeeds/companyHr';
import { seedEcommerce } from '../lib/demoSeeds/ecommerce';
import { seedGaming } from '../lib/demoSeeds/gaming';
import { seedGeoPlaces } from '../lib/demoSeeds/geoPlaces';
import { seedIoTSensors } from '../lib/demoSeeds/iotSensors';
import { checkPostgresqlDemo, printPostgresqlDemoLogins } from '../lib/demoSeeds/postgresqlDemo';
import { DEMO_REF_DATE } from '../lib/demoSeeds/random';
import { checkRedisDemo, printRedisDemoLogins, seedRedisDemo } from '../lib/demoSeeds/redisDemo';
import { seedSmallDatasets } from '../lib/demoSeeds/referenceData';
import { seedEmptyDB } from '../lib/demoSeeds/sandbox';
import { seedShop } from '../lib/demoSeeds/shop';
import { printSqliteDemoPath, writeSqliteDemo } from '../lib/demoSeeds/sqliteDemo';

// Config

const MONGO_URI = 'mongodb://localhost:27099';

/**
 * The ten databases this script owns, in seeding order: one list for the idempotent drop and the
 * summary. `shop` is last and uses its own random streams (`createDemoRandom`).
 */
const SEEDED_DATABASES = [
  'ecommerce',
  'company_hr',
  'analytics',
  'blog_cms',
  'iot_sensors',
  'geo_places',
  'gaming',
  'reference_data',
  'sandbox',
  'shop'
] as const;

/** MongoDB's own. Present on every server and never seeded or reported. */
const SYSTEM_DATABASES = ['admin', 'config', 'local'];
const COMPOSE_FILE = 'docker/docker-compose.demo.yml';

/** The demo container's name: `--drop-stray` runs only against it, since a port proves nothing. */
const DEMO_CONTAINER = 'monghoul-demo';
const PROJECT_DIR = new URL('../..', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1');

// Docker helpers

function docker(cmd: string) {
  console.log(`  $ docker-compose ${cmd}`);
  execSync(`docker-compose -f ${COMPOSE_FILE} ${cmd}`, {
    cwd: PROJECT_DIR,
    stdio: 'inherit'
  });
}

async function waitForMongo(uri: string, timeoutMs = 30_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const client = new MongoClient(uri, { serverSelectionTimeoutMS: 2000 });
      await client.db('admin').command({ ping: 1 });
      await client.close();
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw new Error(`MongoDB at ${uri} did not become ready within ${timeoutMs}ms`);
}

async function main() {
  const args = process.argv.slice(2);

  if (args.includes('--check') || args.includes('--drop-stray')) {
    const drop = args.includes('--drop-stray');
    const client = new MongoClient(MONGO_URI);
    try {
      await client.connect();
      const stray = await strayDatabases(client);

      if (!drop) {
        reportStray(stray);
        const postgresqlSeeded = await checkPostgresqlDemo();
        const clickhouseSeeded = await checkClickhouseDemo();
        const redisSeeded = await checkRedisDemo();
        if (stray.length > 0 || !postgresqlSeeded || !clickhouseSeeded || !redisSeeded) {
          process.exitCode = 1;
        }
        return;
      }

      if (stray.length === 0) {
        console.log(
          `\u2705 Only the ${SEEDED_DATABASES.length} seeded databases are on the demo server. Nothing to drop.`
        );
        return;
      }

      if (!isDemoContainer()) {
        console.error('\u274c Refusing to drop anything.');
        console.error(
          `    Port 27099 is answering, and the container \`${DEMO_CONTAINER}\` is not running.`
        );
        console.error('    Whatever is on that port is not the demo server this script owns.');
        process.exitCode = 1;
        return;
      }

      await dropStray(client, stray);
    } finally {
      await client.close();
    }
    return;
  }

  if (args.includes('--down')) {
    console.log('🛑 Tearing down demo container...');
    docker('down -v');
    console.log('Done.');
    return;
  }

  if (!args.includes('--seed')) {
    console.log('🐳 Starting demo MongoDB container...');
    docker('up -d --wait');
    // A running container keeps its tmpfs, so only a new one starts from the seed.
    docker('up -d --wait --force-recreate postgres-demo clickhouse-demo');
  }

  console.log('⏳ Waiting for MongoDB to be ready...');
  await waitForMongo(MONGO_URI);
  console.log('✅ MongoDB is ready.');

  const client = new MongoClient(MONGO_URI);
  try {
    await client.connect();

    // Drop the databases this script owns, so a re-seed is idempotent. Anything else is left
    // alone and reported at the end: dropping a database nobody asked about is not this
    // script's decision to make.
    for (const dbName of SEEDED_DATABASES) {
      await client.db(dbName).dropDatabase();
    }

    await seedEcommerce(client);
    await seedCompanyHR(client);
    await seedAnalytics(client);
    await seedBlogCMS(client);
    await seedIoTSensors(client);
    await seedGeoPlaces(client);
    await seedGaming(client);
    await seedSmallDatasets(client);
    await seedEmptyDB(client);
    await seedShop(client);
    // After MongoDB's seed, so a failure of one engine does not hide the other.
    await seedRedisDemo();

    console.log('\n🎉 Demo data seeded successfully!');
    console.log('────────────────────────────────────');
    console.log('Connection URI: mongodb://localhost:27099');
    console.log(`Databases: ${SEEDED_DATABASES.join(', ')}`);
    printPostgresqlDemoLogins();
    printClickhouseDemoLogins();
    printRedisDemoLogins();
    printSqliteDemoPath(writeSqliteDemo().path);
    console.log('────────────────────────────────────');
    warnIfReferenceDateIsStale();
    reportStray(await strayDatabases(client));
    await checkPostgresqlDemo();
    await checkClickhouseDemo();
    await checkRedisDemo();
  } finally {
    await client.close();
  }
}

/**
 * Databases on the demo server this script did not create, which would show in the scenes' trees.
 * Read only; `--drop-stray` deletes, and only against the demo container.
 */
async function strayDatabases(client: MongoClient): Promise<string[]> {
  const { databases } = await client.db('admin').command({ listDatabases: 1, nameOnly: true });
  const owned = new Set<string>([...SEEDED_DATABASES, ...SYSTEM_DATABASES]);
  return (databases as Array<{ name: string }>)
    .map((db) => db.name)
    .filter((name) => !owned.has(name))
    .sort();
}

/** The mongod on 27099 is the compose file's container, by `docker ps`. */
function isDemoContainer(): boolean {
  try {
    const running = execSync(
      `docker ps --filter "name=^/${DEMO_CONTAINER}$" --format "{{.Names}}"`,
      {
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'ignore']
      }
    ).trim();
    return running === DEMO_CONTAINER;
  } catch {
    // No docker, or the daemon is not running. Either way this is not a server to drop from.
    return false;
  }
}

/** Drop the stray databases, naming each one's size first; its own command, typed on purpose. */
async function dropStray(client: MongoClient, stray: string[]): Promise<void> {
  console.log(`\u26a0\ufe0f  Dropping ${stray.length} database(s) the seed did not create:`);
  for (const name of stray) {
    const db = client.db(name);
    const collections = await db.listCollections({}, { nameOnly: true }).toArray();
    let documents = 0;
    for (const { name: collection } of collections) {
      documents += await db.collection(collection).estimatedDocumentCount();
    }
    await db.dropDatabase();
    console.log(
      `    dropped ${name} (${collections.length} collection(s), ~${documents} document(s))`
    );
  }
  console.log(`\u2705 Only the ${SEEDED_DATABASES.length} seeded databases are left.`);
}

/** Name them, because "the tree looks wrong" is not something a re-run tells you. */
function reportStray(stray: string[]): void {
  if (stray.length === 0) {
    console.log(`✅ Only the ${SEEDED_DATABASES.length} seeded databases are on the demo server.`);
    return;
  }
  console.log('');
  console.log(`⚠️  ${stray.length} database(s) on the demo server were not seeded by this script:`);
  for (const name of stray) console.log(`    ${name}`);
  console.log('    Every video and screenshot of the connection tree will show them.');
  console.log('    `bun run demo:clean` drops these and leaves the seeded databases alone.');
  console.log('    `bun run demo:down && bun run demo:up` clears the server and re-seeds it.');
}

/**
 * Warn when `DEMO_REF_DATE` has aged, since a fixed reference date makes recent-data charts empty.
 */
function warnIfReferenceDateIsStale() {
  const days = Math.floor((Date.now() - DEMO_REF_DATE.getTime()) / 86_400_000);
  if (days < 180) return;
  console.log('');
  console.log(`⚠️  The demo data's reference date is ${days} days old.`);
  console.log('    Move DEMO_REF_DATE in scripts/lib/demoSeeds/random.ts forward and re-seed.');
}

main().catch((err) => {
  console.error('❌ Seed failed:', err);
  process.exit(1);
});
