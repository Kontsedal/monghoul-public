/**
 * The Mongo the suite talks to.
 *
 * `mongodb-plain` from `docker/docker-compose.test.yml` — no auth, port 27025, the same
 * container the server-side integration suite uses. Bring it up with
 * `docker compose -f docker/docker-compose.test.yml up -d --wait mongodb-plain` (or the whole
 * stack via `bun run test:docker:up`).
 *
 * Seeding goes through the driver rather than the app: a test that needs "a collection
 * with 42 documents" is arranging the WORLD, not exercising a controller, and doing it
 * through the app would make the arrangement itself the thing under test.
 */
import { MongoClient } from 'mongodb';

export const MONGO_URI = 'mongodb://127.0.0.1:27025';

export interface SeededCollection {
  dbName: string;
  collectionName: string;
  drop(): Promise<void>;
}

/**
 * Several collections in ONE fresh database — what a cross-collection case needs (a
 * `$lookup` can only join inside a database, so `seedCollection` twice would put the two
 * halves in two databases, since each call drops the whole database first).
 */
export async function seedDatabase(
  label: string,
  collections: Record<string, Record<string, unknown>[]>
): Promise<SeededCollection> {
  const dbName = `monghoul_it_${label}`;
  const client = new MongoClient(MONGO_URI);
  try {
    await client.connect();
    const db = client.db(dbName);
    await db.dropDatabase();
    for (const [name, docs] of Object.entries(collections)) {
      if (docs.length > 0) await db.collection(name).insertMany(docs);
      else await db.createCollection(name);
    }
  } finally {
    await client.close();
  }
  return {
    dbName,
    collectionName: Object.keys(collections)[0] ?? '',
    drop: async () => {
      const cleanup = new MongoClient(MONGO_URI);
      try {
        await cleanup.connect();
        await cleanup.db(dbName).dropDatabase();
      } finally {
        await cleanup.close();
      }
    }
  };
}

/**
 * Insert `docs` into a fresh database, and hand back its name plus a teardown. The db
 * name carries the caller's label so a failed run leaves an obvious trail in Mongo.
 */
/**
 * Insert `count` generated documents into a database `seedDatabase` has already created, in
 * chunks. A fixture big enough to outlast a timing gate is hundreds of thousands of documents,
 * and building that as one array to hand to `insertMany` costs more memory than the test needs
 * to spend — `make` is called per document and each chunk is discarded after it is written.
 */
export async function seedBulk(
  dbName: string,
  collectionName: string,
  count: number,
  make: (index: number) => Record<string, unknown>,
  chunkSize = 10_000
): Promise<void> {
  const client = new MongoClient(MONGO_URI);
  try {
    await client.connect();
    const collection = client.db(dbName).collection(collectionName);
    for (let start = 0; start < count; start += chunkSize) {
      const size = Math.min(chunkSize, count - start);
      await collection.insertMany(Array.from({ length: size }, (_, i) => make(start + i)));
    }
  } finally {
    await client.close();
  }
}

export async function seedCollection(
  label: string,
  collectionName: string,
  docs: Record<string, unknown>[]
): Promise<SeededCollection> {
  const dbName = `monghoul_it_${label}`;
  const client = new MongoClient(MONGO_URI);
  try {
    await client.connect();
    const db = client.db(dbName);
    await db.dropDatabase();
    if (docs.length > 0) await db.collection(collectionName).insertMany(docs);
    else await db.createCollection(collectionName);
  } finally {
    await client.close();
  }
  return {
    dbName,
    collectionName,
    drop: async () => {
      const cleanup = new MongoClient(MONGO_URI);
      try {
        await cleanup.connect();
        await cleanup.db(dbName).dropDatabase();
      } finally {
        await cleanup.close();
      }
    }
  };
}
