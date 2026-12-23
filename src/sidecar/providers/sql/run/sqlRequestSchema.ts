/**
 * The strict schemas of a SQL request: each engine's, and the union a route's input takes before it asks the profile's
 * adapter. The request's shape is PostgreSQL's with the provider as its tag
 * (`shared/providers/sql/sqlRequest.ts`). A route still checks that the request's provider is the
 * profile's.
 */

import { SQL_SOURCE_BYTES } from '@shared/providers/sql/sqlLimits';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import z from 'zod';
import { postgresqlRequestSchema } from '../../postgresql/contract/postgresqlRequestSchema';
import { sqlParametersSchema } from './sqlParameterSchema';
import { testProviderIdSchema } from './sqlTestProviders';

const noNul = (value: string) => !value.includes('\u0000');

/**
 * The request of an engine with no schema level: `schema` NULL. `parameters` is the engine's list
 * schema (ClickHouse's named values), or none at all.
 */
function plainSqlRequestSchema(
  providerId: z.ZodType<SqlRequest['providerId']>,
  parameters: z.ZodType<SqlRequest['parameters']> = z.array(z.never()).max(0)
): z.ZodType<SqlRequest> {
  return z.strictObject({
    version: z.literal(1),
    providerId,
    kind: z.literal('sql'),
    database: z.string().min(1).refine(noNul, 'must not contain a NUL character'),
    schema: z.null(),
    text: z
      .string()
      .refine(
        (value) => Buffer.byteLength(value, 'utf8') <= SQL_SOURCE_BYTES,
        `must be at most ${SQL_SOURCE_BYTES} bytes of UTF-8`
      ),
    parameters
  });
}

export const testSqlRequestSchema = plainSqlRequestSchema(testProviderIdSchema);

/** ClickHouse's request: no schema level, and named bound values. */
export const clickhouseRequestSchema = plainSqlRequestSchema(
  z.literal('clickhouse'),
  sqlParametersSchema('clickhouse')
);

/**
 * SQLite's request: the database `main`, no schema, named values. A
 * request of another database is refused, so an assistant's draft cannot name one.
 */
export const sqliteRequestSchema: z.ZodType<SqlRequest> = plainSqlRequestSchema(
  z.literal('sqlite'),
  sqlParametersSchema('sqlite')
).refine((request) => request.database === 'main', {
  message: 'A SQLite request names the database main',
  path: ['database']
});

/** The request of any SQL engine this build knows, for a route's input. */
export const sqlRequestSchema: z.ZodType<SqlRequest> = z.union([
  postgresqlRequestSchema,
  clickhouseRequestSchema,
  sqliteRequestSchema,
  testSqlRequestSchema
]);

/** The strict request schema of an engine, or undefined for one this build does not know. */
export function sqlRequestSchemaFor(providerId: unknown): z.ZodType<SqlRequest> | undefined {
  if (providerId === 'postgresql') return postgresqlRequestSchema;
  if (providerId === 'clickhouse') return clickhouseRequestSchema;
  if (providerId === 'sqlite') return sqliteRequestSchema;
  if (typeof providerId === 'string' && testProviderIdSchema.safeParse(providerId).success) {
    return testSqlRequestSchema;
  }
  return undefined;
}
