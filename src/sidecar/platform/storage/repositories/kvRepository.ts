import { eq } from 'drizzle-orm';
import type { DrizzleDB } from '../database';
import * as schema from '../schema';

export class KVRepository {
  private db: DrizzleDB;
  constructor(db: DrizzleDB) {
    this.db = db;
  }

  get(key: string): string | null {
    const row = this.db.select().from(schema.kv).where(eq(schema.kv.key, key)).get();
    return row?.value ?? null;
  }

  set(key: string, value: string): void {
    this.db
      .insert(schema.kv)
      .values({ key, value })
      .onConflictDoUpdate({ target: schema.kv.key, set: { value } })
      .run();
  }
}
