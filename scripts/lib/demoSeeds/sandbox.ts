import type { MongoClient } from 'mongodb';
import './random';

/** 9. empty_db — an empty database with a single empty collection (for testing creation flows) */

export async function seedEmptyDB(client: MongoClient) {
  const db = client.db('sandbox');
  console.log('\n🧪 Seeding sandbox (empty collections for testing)...');

  await db.createCollection('scratch_pad');
  await db.createCollection('test_imports');
  await db.createCollection('generated_data');

  console.log('  scratch_pad, test_imports, generated_data (all empty)');
}
