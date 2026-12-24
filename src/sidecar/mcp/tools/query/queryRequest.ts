import { MONGODB_PROVIDER_ID } from '@shared/providers/providerTypes';
import { z } from 'zod';
import { redisRequestSchema } from '../../../providers/command/redisCommandAdapter';
import { postgresqlRequestSchema } from '../../../providers/postgresql/contract/postgresqlRequestSchema';
import {
  clickhouseRequestSchema,
  sqliteRequestSchema
} from '../../../providers/sql/run/sqlRequestSchema';

/**
 * The native request of `query_execute` and `query_explain`: one schema, so the two tools take
 * the same target.
 */

/** The MongoDB request: a JavaScript text run against one database. */
const mongoRequestSchema = z.strictObject({
  version: z.literal(1),
  providerId: z.literal(MONGODB_PROVIDER_ID),
  kind: z.literal('javascript'),
  database: z.string().min(1).describe('Database name'),
  text: z
    .string()
    .min(1)
    .describe(
      'The query: JavaScript, a single expression or a multi-line script with `return` at the end'
    )
});

/** Each engine's request, by its provider ID. */
export const queryRequestSchema = z
  .union([
    mongoRequestSchema,
    postgresqlRequestSchema,
    clickhouseRequestSchema,
    sqliteRequestSchema,
    redisRequestSchema
  ])
  .describe(
    'The native request: {version: 1, providerId: "mongodb", kind: "javascript", database, text}, {version: 1, providerId: "postgresql", kind: "sql", database, schema, text, parameters}, {version: 1, providerId: "clickhouse", kind: "sql", database, schema: null, text, parameters}, {version: 1, providerId: "sqlite", kind: "sql", database: "main", schema: null, text, parameters}, or {version: 1, providerId: "redis", kind: "command", database: "0", text}; parameters is [] or the values of the query parameters'
  );

/** The tab or no tab of a run, as `query_execute` takes it. */
export const presentationSchema = z.strictObject({
  mode: z
    .enum(['tab', 'headless'])
    .optional()
    .describe(
      "tab opens a query tab the user can watch; headless runs with no tab. Default: the user's AI Access setting. A query that needs review always opens a tab."
    ),
  title: z.string().optional().describe('Tab title')
});
