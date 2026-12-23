import { asc, eq, sql } from 'drizzle-orm';
import type { DrizzleDB } from '../platform/storage/database';
import * as schema from '../platform/storage/schema';

export interface Snippet {
  id: string;
  name: string;
  description: string;
  code: string;
  order: number;
  isDefaultQuery: boolean;
}

export class SnippetsRepository {
  private db: DrizzleDB;
  constructor(db: DrizzleDB) {
    this.db = db;
  }

  async getAll(): Promise<Snippet[]> {
    const rows = await this.db.query.snippets.findMany({
      orderBy: [asc(schema.snippets.order)]
    });
    return rows.map(rowToSnippet);
  }

  async getById(id: string): Promise<Snippet | null> {
    const row = await this.db.query.snippets.findFirst({
      where: eq(schema.snippets.id, id)
    });
    return row ? rowToSnippet(row) : null;
  }

  async add(data: {
    id?: string;
    name: string;
    description: string;
    code: string;
    isDefaultQuery?: boolean;
  }): Promise<Snippet> {
    const id = data.id || crypto.randomUUID();

    const maxResult = await this.db
      .select({ max: sql<number>`COALESCE(MAX("order"), -1)` })
      .from(schema.snippets)
      .get();
    const nextOrder = (maxResult?.max ?? -1) + 1;

    const now = new Date();
    await this.db
      .insert(schema.snippets)
      .values({
        id,
        name: data.name,
        description: data.description,
        code: data.code,
        order: nextOrder,
        isDefaultQuery: data.isDefaultQuery ?? false,
        createdAt: now,
        updatedAt: now
      })
      .run();

    return (await this.getById(id))!;
  }

  async addMany(items: Snippet[]): Promise<void> {
    const now = new Date();
    for (const item of items) {
      await this.db
        .insert(schema.snippets)
        .values({
          id: item.id,
          name: item.name,
          description: item.description,
          code: item.code,
          order: item.order,
          isDefaultQuery: item.isDefaultQuery,
          createdAt: now,
          updatedAt: now
        })
        .run();
    }
  }

  async update(
    id: string,
    updates: {
      name?: string;
      description?: string;
      code?: string;
      isDefaultQuery?: boolean;
    }
  ): Promise<void> {
    const values: Partial<schema.NewSnippetRow> = { updatedAt: new Date() };
    if (updates.name !== undefined) values.name = updates.name;
    if (updates.description !== undefined) values.description = updates.description;
    if (updates.code !== undefined) values.code = updates.code;
    if (updates.isDefaultQuery !== undefined) values.isDefaultQuery = updates.isDefaultQuery;

    await this.db.update(schema.snippets).set(values).where(eq(schema.snippets.id, id)).run();
  }

  async remove(id: string): Promise<void> {
    await this.db.delete(schema.snippets).where(eq(schema.snippets.id, id)).run();
  }

  async removeAll(): Promise<void> {
    await this.db.delete(schema.snippets).run();
  }

  async reorder(ids: string[]): Promise<void> {
    for (let i = 0; i < ids.length; i++) {
      await this.db
        .update(schema.snippets)
        .set({ order: i, updatedAt: new Date() })
        .where(eq(schema.snippets.id, ids[i]!))
        .run();
    }
  }

  async count(): Promise<number> {
    const result = await this.db
      .select({ count: sql<number>`COUNT(*)` })
      .from(schema.snippets)
      .get();
    return result?.count ?? 0;
  }
}

function rowToSnippet(row: schema.SnippetRow): Snippet {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    code: row.code,
    order: row.order,
    isDefaultQuery: row.isDefaultQuery ?? false
  };
}
