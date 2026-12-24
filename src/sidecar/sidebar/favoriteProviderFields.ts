import type {
  FavoriteRequest,
  PostgresqlFavoriteFields,
  PostgresqlFavoriteView
} from '@shared/providers/postgresql/postgresqlFavorite';
import { MONGODB_PROVIDER_ID, REDIS_PROVIDER_ID } from '@shared/providers/providerTypes';
import z from 'zod';
import { logger } from '../platform/logger';
import { redisRequestSchema } from '../providers/command/redisCommandAdapter';
import { sqlRequestSchemaFor } from '../providers/sql/run/sqlRequestSchema';
import { chartConfigSchema } from '../schema/schemas';
import { tableStateSchema } from '../workspace/tabs/providerTabData';

/**
 * The provider fields of a favorite row. A SQL row's `provider_request` is decoded whole by its
 * engine's strict schema, or the favorite is `unavailable` and its row is never written again; its view
 * state is decoded field by field, so a bad view reads as unset and the request still opens. A
 * query row of a provider this build does not know is `unavailable` too. A Redis row's request is
 * a console text, decoded by Redis's strict schema, with no view.
 */

const viewSchema = z.strictObject({
  view: z.enum(['table', 'raw', 'chart']),
  table: tableStateSchema,
  chart: chartConfigSchema.optional()
});

/** A JSON column read back: drizzle answers the text. */
function parsed(value: string | null): unknown {
  if (value === null || value === '') return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

export function providerFieldsOf(row: {
  id: string;
  type: string;
  providerId: string | null;
  providerRequest: string | null;
  providerViewState: string | null;
}): PostgresqlFavoriteFields {
  if (row.type !== 'query' || row.providerId === null || row.providerId === MONGODB_PROVIDER_ID) {
    return {};
  }
  if (row.providerId === REDIS_PROVIDER_ID) return redisFieldsOf(row);
  const schema = sqlRequestSchemaFor(row.providerId);
  if (!schema) return { unavailable: 'provider' };
  const raw = parsed(row.providerRequest);
  const request = schema.safeParse(raw);
  // A request of another engine than the row's names is not this row's.
  if (!request.success || request.data.providerId !== row.providerId) {
    const version = (raw as { version?: unknown } | undefined)?.version;
    return { unavailable: typeof version === 'number' && version > 1 ? 'version' : 'request' };
  }
  const view = viewSchema.safeParse(parsed(row.providerViewState));
  if (!view.success && row.providerViewState !== null) {
    logger.warn({ favoriteId: row.id }, 'Favorite row held a view state that does not validate');
  }
  return { request: request.data, ...(view.success ? { providerView: view.data } : {}) };
}

/** A Redis row's request: Redis's schema, no view; a build with no Redis reads none of it. */
function redisFieldsOf(row: { providerRequest: string | null }): PostgresqlFavoriteFields {
  const raw = parsed(row.providerRequest);
  // The schema's provider is the literal `redis`: another engine's request does not parse.
  const request = redisRequestSchema.safeParse(raw);
  if (!request.success) {
    const version = (raw as { version?: unknown } | undefined)?.version;
    return { unavailable: typeof version === 'number' && version > 1 ? 'version' : 'request' };
  }
  return { request: request.data };
}

/** The columns a favorite's request and view write: the row names the request's engine. */
export function providerColumns(
  request: FavoriteRequest,
  view: PostgresqlFavoriteView | undefined
) {
  return {
    providerId: request.providerId,
    providerRequest: JSON.stringify(request),
    ...(view ? { providerViewState: JSON.stringify(view) } : {}),
    // The mirrors every engine's lists, search and quota read.
    code: request.text,
    dbName: request.database
  };
}
