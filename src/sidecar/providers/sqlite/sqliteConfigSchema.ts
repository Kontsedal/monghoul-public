/**
 * The strict schema of a SQLite profile's configuration. The stored config holds the file's absolute path; the
 * renderer's config (`sqliteConfigInputSchema`) holds none, because the route takes the path from a
 * dialog grant.
 */

import { SQL_RESULT_CAP } from '@shared/providers/sql/sqlLimits';
import type { SqliteConfig, SqliteConfigInput } from '@shared/providers/sqlite/sqliteConfig';
import { SQLITE_QUERY_TIMEOUT_MS } from '@shared/providers/sqlite/sqliteLimits';
import z from 'zod';

const inRange = (range: { min: number; max: number }) =>
  z.number().int().min(range.min).max(range.max);

const settings = {
  version: z.literal(1),
  queryTimeoutMs: inRange(SQLITE_QUERY_TIMEOUT_MS),
  resultCap: inRange(SQL_RESULT_CAP),
  accessMode: z.enum(['read-only', 'read-write']),
  // Run on open: absent is on; only an explicit off is stored.
  autoRunOnOpen: z.boolean().optional(),
  // Stage grid edits (absent is on; only an explicit off is stored).
  stageEdits: z.boolean().optional()
};

/** A path the sidecar stores: absolute on every platform, with no NUL character. */
const absolutePath = z
  .string()
  .min(1)
  .max(4096)
  .refine((value) => !value.includes('\u0000'), 'must not contain a NUL character')
  .refine((value) => /^(\/|[A-Za-z]:[\\/]|\\\\)/.test(value), 'must be an absolute path');

export const sqliteConfigSchema: z.ZodType<SqliteConfig> = z.strictObject({
  ...settings,
  path: absolutePath
});

export const sqliteConfigInputSchema: z.ZodType<SqliteConfigInput> = z.strictObject(settings);
