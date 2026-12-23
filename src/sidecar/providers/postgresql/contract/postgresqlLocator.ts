/**
 * The PostgreSQL locator's strict schema and its keys. It reads no PostgreSQL package, so the
 * sidecar may reach it.
 *
 * - The locator key is the SHA-256, as lowercase hex, of the UTF-8 JSON
 *   `[1,providerId,kind,database,schemaOrNull,nameOrNull]`; a routine appends its input types as
 *   `[[schema,name],...]`, so overloads differ. Identifiers are used exactly as stored.
 * - A cache row's ID is `pr:` and the SHA-256 of `[connectionId,locatorKey]`, so a new profile
 *   never takes another profile's cache.
 * - A parent key is the parent's locator key, or `root` for a database.
 */
import {
  locatorKeyText,
  type PostgresqlLocator
} from '@shared/providers/postgresql/postgresqlLocator';
import z from 'zod';
import { sha256Hex } from '../../run/requestDigest';

/** A PostgreSQL identifier: not empty, no NUL character, no other change. */
const identifier = z
  .string()
  .min(1)
  .refine((value) => !value.includes('\u0000'), 'must not contain a NUL character');

const base = { version: z.literal(1), providerId: z.literal('postgresql'), database: identifier };
const inSchema = { ...base, schema: identifier, name: identifier };

export const postgresqlLocatorSchema: z.ZodType<PostgresqlLocator> = z.discriminatedUnion('kind', [
  z.strictObject({ ...base, kind: z.literal('database') }),
  z.strictObject({ ...base, kind: z.literal('schema'), schema: identifier }),
  z.strictObject({
    ...inSchema,
    kind: z.enum(['table', 'view', 'materialized-view', 'foreign-table', 'sequence', 'type'])
  }),
  z.strictObject({
    ...inSchema,
    kind: z.enum(['function', 'procedure']),
    inputTypes: z.array(z.strictObject({ schema: identifier, name: identifier }))
  })
]);

// The canonical JSON a locator key hashes. It is in `src/shared`, so the renderer derives the
// same key.
export { locatorKeyText };

export function locatorKey(locator: PostgresqlLocator): string {
  return sha256Hex(locatorKeyText(locator));
}

export function providerResourceId(connectionId: string, key: string): string {
  return `pr:${sha256Hex(JSON.stringify([connectionId, key]))}`;
}

/** The locator one level up: a schema's database, an object's schema; none for a database. */
function parentLocator(locator: PostgresqlLocator): PostgresqlLocator | null {
  const { version, providerId, database } = locator;
  if (locator.kind === 'database') return null;
  if (locator.kind === 'schema') return { version, providerId, kind: 'database', database };
  return { version, providerId, kind: 'schema', database, schema: locator.schema };
}

export function parentKey(locator: PostgresqlLocator): string {
  const parent = parentLocator(locator);
  return parent === null ? 'root' : locatorKey(parent);
}
