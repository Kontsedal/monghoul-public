/**
 * The `schema_curation` rows: what the user decided about a collection's schema.
 *
 * The Zod schemas here are also the tRPC input schemas (`connectionTree.ts`), so a stored row and
 * an edit are validated by one shape. A stored row that no longer validates degrades to "no
 * curation" rather than failing the read, the rule `tabRowDecoder.ts` states for tabs.
 */
import type { SchemaCuration } from '@shared/connectionTypes';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { logger } from '../../../platform/logger';
import type { DrizzleDB } from '../../../platform/storage/database';
import * as schema from '../../../platform/storage/schema';

const schemaRulesSchema = z.object({
  enabled: z.boolean(),
  maxValues: z.number().min(1).max(50),
  maxRatio: z.number().min(0.01).max(1),
  includeNumbers: z.boolean(),
  includeArrayItems: z.boolean()
});

const pathSchema = z.array(z.string()).min(1);

const valueEditSchema = z.object({
  value: z.string(),
  kind: z.enum(['add', 'remove']),
  at: z.string(),
  legacy: z.literal(true).optional()
});

const schemaCurationSchema = z.object({
  rules: schemaRulesSchema,
  fields: z.array(
    z.object({
      path: pathSchema,
      mode: z.enum(['always', 'never']).optional(),
      edits: z.array(valueEditSchema).optional()
    })
  )
});

export const schemaCurationEditSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('addValue'), path: pathSchema, value: z.string().min(1).max(200) }),
  z.object({ kind: z.literal('removeValue'), path: pathSchema, value: z.string() }),
  z.object({ kind: z.literal('undoEdit'), path: pathSchema, value: z.string() }),
  z.object({
    kind: z.literal('setMode'),
    path: pathSchema,
    mode: z.enum(['auto', 'always', 'never'])
  }),
  z.object({ kind: z.literal('setRules'), rules: schemaRulesSchema }),
  z.object({ kind: z.literal('reset') })
]);

export function curationId(connectionId: string, dbName: string, collectionName: string): string {
  return JSON.stringify([connectionId, dbName, collectionName]);
}

export function getSchemaCuration(
  db: DrizzleDB,
  connectionId: string,
  dbName: string,
  collectionName: string
): SchemaCuration | null {
  const row = db
    .select()
    .from(schema.schemaCuration)
    .where(eq(schema.schemaCuration.id, curationId(connectionId, dbName, collectionName)))
    .get();
  if (!row?.curation) return null;
  const parsed = schemaCurationSchema.safeParse(row.curation);
  if (!parsed.success) {
    logger.warn({ dbName, collectionName }, 'schema_curation row did not validate; using none');
    return null;
  }
  return parsed.data as SchemaCuration;
}

export function setSchemaCuration(
  db: DrizzleDB,
  connectionId: string,
  dbName: string,
  collectionName: string,
  curation: SchemaCuration
): void {
  const id = curationId(connectionId, dbName, collectionName);
  const updatedAt = Date.now();
  db.insert(schema.schemaCuration)
    .values({ id, connectionId, dbName, collectionName, curation, updatedAt })
    .onConflictDoUpdate({ target: schema.schemaCuration.id, set: { curation, updatedAt } })
    .run();
}

export function deleteSchemaCuration(
  db: DrizzleDB,
  connectionId: string,
  dbName: string,
  collectionName: string
): void {
  db.delete(schema.schemaCuration)
    .where(eq(schema.schemaCuration.id, curationId(connectionId, dbName, collectionName)))
    .run();
}
