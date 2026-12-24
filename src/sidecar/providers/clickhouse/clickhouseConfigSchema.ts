/**
 * The strict schema of a ClickHouse profile's safe configuration. A CA file only with `verify-ca`,
 * and always with it.
 */
import type { ClickhouseConfig } from '@shared/providers/clickhouse/clickhouseConfig';
import {
  CH_CONNECT_TIMEOUT_MS,
  CH_PORT,
  CH_QUERY_TIMEOUT_MS
} from '@shared/providers/clickhouse/clickhouseLimits';
import { SQL_RESULT_CAP } from '@shared/providers/sql/sqlLimits';
import z from 'zod';
import { host, sshSchema, text } from '../profile/sshConfigSchema';

const inRange = (range: { min: number; max: number }) =>
  z.number().int().min(range.min).max(range.max);

const tlsSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('disable') }),
  z.strictObject({ mode: z.literal('verify-system') }),
  z.strictObject({ mode: z.literal('verify-ca'), caPath: text() })
]);

export const clickhouseConfigSchema: z.ZodType<ClickhouseConfig> = z.strictObject({
  version: z.literal(1),
  host: host(),
  port: z.number().int().min(CH_PORT.min).max(CH_PORT.max),
  database: text(),
  username: text(),
  tls: tlsSchema,
  ssh: sshSchema.optional(),
  connectTimeoutMs: inRange(CH_CONNECT_TIMEOUT_MS),
  queryTimeoutMs: inRange(CH_QUERY_TIMEOUT_MS),
  resultCap: inRange(SQL_RESULT_CAP),
  accessMode: z.enum(['read-only', 'read-write']),
  // Run on open: absent is on; only an explicit off is stored.
  autoRunOnOpen: z.boolean().optional(),
  // Enum values in strings. Nothing reads or writes it; it stays so a profile that stored it
  // still loads.
  enumValuesInStrings: z.boolean().optional()
});
