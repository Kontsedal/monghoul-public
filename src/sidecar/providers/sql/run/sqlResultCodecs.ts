/**
 * The decoder of a stored SQL result (`tab_results.result`): it picks the
 * engine's strict schema by the result's provider. No row means no result. A row of another
 * version, of an engine this build does not know, or of a shape that does not validate reads as
 * unavailable and stays as it is: the decoder writes nothing.
 *
 * A `test-` provider (a test's SQL provider) decodes with the neutral columns. No
 * production registry holds one (`acquisitionAudit.unit.test.ts`), so no production row has one.
 */

import type { UnavailableProviderResult } from '@shared/providers/providerTab';
import { isTestSqlProviderId } from '@shared/providers/sql/sqlRequest';
import { SQL_RESULT_VERSION, type SqlResult } from '@shared/providers/sql/sqlResult';
import z from 'zod';
import { postgresqlResultSchema } from '../../postgresql/contract/postgresqlResult';
import { neutralColumnSchemaOf, sqlResultSchemaOf } from './sqlResultSchema';
import { testProviderIdSchema } from './sqlTestProviders';

const testResultSchema = sqlResultSchemaOf(
  testProviderIdSchema,
  neutralColumnSchemaOf('test-text'),
  { allowBytes: true }
);

/**
 * ClickHouse's result: the neutral columns, whose type text is ClickHouse's and
 * whose format is `clickhouse-json`.
 */
const clickhouseResultSchema = sqlResultSchemaOf(
  z.literal('clickhouse'),
  neutralColumnSchemaOf('clickhouse-json'),
  // A String that is not UTF-8 is a bytes cell.
  { allowBytes: true }
);

/**
 * SQLite's result: the neutral columns, whose type text is the declared
 * type and whose format is `sqlite-text`. A BLOB is a bytes cell.
 */
const sqliteResultSchema = sqlResultSchemaOf(
  z.literal('sqlite'),
  neutralColumnSchemaOf('sqlite-text'),
  { allowBytes: true }
);

/** The strict result schema of an engine, or undefined for one this app does not know. */
function sqlResultSchemaFor(providerId: unknown): z.ZodType<SqlResult> | undefined {
  if (providerId === 'postgresql') return postgresqlResultSchema;
  if (providerId === 'clickhouse') return clickhouseResultSchema;
  if (providerId === 'sqlite') return sqliteResultSchema;
  if (typeof providerId === 'string' && isTestSqlProviderId(providerId)) return testResultSchema;
  return undefined;
}

export function decodeSqlResult(
  stored: unknown
): SqlResult | UnavailableProviderResult | undefined {
  if (stored === null || stored === undefined) return undefined;
  // Not an object, or an object with no version: a row this build cannot read.
  if (typeof stored !== 'object' || Array.isArray(stored) || !('version' in stored)) {
    return { unavailable: 'invalid' };
  }
  if ((stored as { version?: unknown }).version !== SQL_RESULT_VERSION) {
    return { unavailable: 'version' };
  }
  const schema = sqlResultSchemaFor((stored as { providerId?: unknown }).providerId);
  if (!schema) return { unavailable: 'invalid' };
  const parsed = schema.safeParse(stored);
  return parsed.success ? parsed.data : { unavailable: 'invalid' };
}
