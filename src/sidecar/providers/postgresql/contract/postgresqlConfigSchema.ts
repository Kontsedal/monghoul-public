/**
 * The strict schema of a PostgreSQL profile's safe configuration. An unknown key is refused. The
 * database host and the SSH host are trimmed and nothing else is: a database or user name keeps
 * its spelling and case. No text field may hold a NUL character.
 *
 * It reads no PostgreSQL package, so the sidecar may reach it. The PostgreSQL row codec
 * (`postgresqlProfilesRepository.ts`) is its production reader.
 */
import type { PostgresqlConfig } from '@shared/providers/postgresql/postgresqlConfig';
import {
  PG_CONNECT_TIMEOUT_MS,
  PG_PORT,
  PG_QUERY_TIMEOUT_MS
} from '@shared/providers/postgresql/postgresqlLimits';
import { SQL_RESULT_CAP } from '@shared/providers/sql/sqlLimits';
import z from 'zod';
import { host, sshSchema, text } from '../../profile/sshConfigSchema';

const port = z.number().int().min(PG_PORT.min).max(PG_PORT.max);
const inRange = (range: { min: number; max: number }) =>
  z.number().int().min(range.min).max(range.max);

/** A CA means verify-full: `require` and `disable` take no CA. */
const tlsSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('disable') }),
  z.strictObject({ mode: z.literal('require') }),
  z.strictObject({ mode: z.literal('verify-full'), caPath: text().optional() })
]);

export const postgresqlConfigSchema: z.ZodType<PostgresqlConfig> = z.strictObject({
  version: z.literal(1),
  host: host(),
  port,
  database: text(),
  username: text(),
  tls: tlsSchema,
  ssh: sshSchema.optional(),
  connectTimeoutMs: inRange(PG_CONNECT_TIMEOUT_MS),
  queryTimeoutMs: inRange(PG_QUERY_TIMEOUT_MS),
  resultCap: inRange(SQL_RESULT_CAP),
  accessMode: z.enum(['read-only', 'read-write']),
  // Run on open: absent is on; only an explicit off is stored.
  autoRunOnOpen: z.boolean().optional(),
  // Stage grid edits (absent is on; only an explicit off is stored).
  stageEdits: z.boolean().optional(),
  // Enum values in strings. Nothing reads or writes it; it stays so a profile that stored it
  // still loads.
  enumValuesInStrings: z.boolean().optional()
});
