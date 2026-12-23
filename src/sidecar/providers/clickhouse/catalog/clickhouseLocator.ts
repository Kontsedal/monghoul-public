/**
 * The strict schema of a ClickHouse locator and its keys. A name keeps its spelling: dots, spaces
 * and Unicode letters are a name's own. A resource's ID is PostgreSQL's (`providerResourceId`).
 */
import {
  type ClickhouseLocator,
  clickhouseLocatorKeyText
} from '@shared/providers/clickhouse/clickhouseLocator';
import z from 'zod';
import { text } from '../../profile/sshConfigSchema';
import { sha256Hex } from '../../run/requestDigest';

const objectOf = <K extends 'table' | 'view' | 'materialized-view' | 'dictionary'>(kind: K) =>
  z.strictObject({
    version: z.literal(1),
    providerId: z.literal('clickhouse'),
    kind: z.literal(kind),
    database: text(),
    name: text()
  });

export const clickhouseLocatorSchema: z.ZodType<ClickhouseLocator> = z.discriminatedUnion('kind', [
  z.strictObject({
    version: z.literal(1),
    providerId: z.literal('clickhouse'),
    kind: z.literal('database'),
    database: text()
  }),
  objectOf('table'),
  objectOf('view'),
  objectOf('materialized-view'),
  objectOf('dictionary')
]);

/** The locator's key: the SHA-256 of its identity text, as a PostgreSQL locator's. */
export function clickhouseLocatorKey(locator: ClickhouseLocator): string {
  return sha256Hex(clickhouseLocatorKeyText(locator));
}

/** The database of an object, or none for a database. */
function clickhouseParentLocator(locator: ClickhouseLocator): ClickhouseLocator | null {
  if (locator.kind === 'database') return null;
  return { version: 1, providerId: 'clickhouse', kind: 'database', database: locator.database };
}

/** The parent's key, or `root` for a database. */
export function clickhouseParentKey(locator: ClickhouseLocator): string {
  const parent = clickhouseParentLocator(locator);
  return parent === null ? 'root' : clickhouseLocatorKey(parent);
}
