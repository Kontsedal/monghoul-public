/**
 * The strict schema of a PostgreSQL native request. The database name keeps its spelling and holds
 * no NUL; the SQL source is at most `SQL_SOURCE_BYTES` of UTF-8 and is never trimmed. It reads no
 * PostgreSQL package, so the sidecar may reach it.
 */

import { SQL_SOURCE_BYTES } from '@shared/providers/sql/sqlLimits';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import z from 'zod';
import { sqlParametersSchema } from '../../sql/run/sqlParameterSchema';

const noNul = (value: string) => !value.includes('\u0000');

export const postgresqlRequestSchema: z.ZodType<SqlRequest> = z.strictObject({
  version: z.literal(1),
  providerId: z.literal('postgresql'),
  kind: z.literal('sql'),
  database: z.string().min(1).refine(noNul, 'must not contain a NUL character'),
  schema: z.string().min(1).refine(noNul, 'must not contain a NUL character').nullable(),
  text: z
    .string()
    .refine(
      (value) => Buffer.byteLength(value, 'utf8') <= SQL_SOURCE_BYTES,
      `must be at most ${SQL_SOURCE_BYTES} bytes of UTF-8`
    ),
  // The bound values.
  parameters: sqlParametersSchema('postgresql')
});
