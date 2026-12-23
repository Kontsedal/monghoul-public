/**
 * The strict schema of a SQLite locator and its keys. A name keeps its
 * spelling. Every object's parent is the profile's file, whose key is `root`. A resource's ID is
 * every SQL engine's (`providerResourceId`).
 */
import { createHash } from 'node:crypto';
import { type SqliteLocator, sqliteLocatorKeyText } from '@shared/providers/sqlite/sqliteLocator';
import z from 'zod';

const NUL = '\u0000';

export const sqliteLocatorSchema: z.ZodType<SqliteLocator> = z.strictObject({
  version: z.literal(1),
  providerId: z.literal('sqlite'),
  kind: z.enum(['table', 'view', 'index', 'trigger']),
  // SQLite allows an empty name (`CREATE TABLE "" (a)`), so only a NUL is refused.
  name: z.string().refine((value) => !value.includes(NUL), 'must not contain a NUL character')
});

/** The locator's key: the SHA-256 of its identity text, as every SQL engine's. */
export function sqliteLocatorKey(locator: SqliteLocator): string {
  return createHash('sha256').update(sqliteLocatorKeyText(locator), 'utf8').digest('hex');
}

/** The parent's key: the profile's file, for every object. */
export function sqliteParentKey(_locator: SqliteLocator): 'root' {
  return 'root';
}
