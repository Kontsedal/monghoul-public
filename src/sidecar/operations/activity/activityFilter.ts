/**
 * The filter of the activity routes: one strict schema for the list, the count, the facets and
 * the clear, and its SQL. A legacy row (`activity_version` NULL) matches through `operation_type` and its
 * legacy name columns; a new row through its activity columns and its target snapshot.
 */
import { createHash } from 'node:crypto';
import type { ActivityFilter } from '@shared/activity';
import { type SQL, sql } from 'drizzle-orm';
import z from 'zod';
import { LEGACY_KINDS } from './activityDecoder';
import { ACTIVITY_ACTIONS, type ActivityCategory } from './activitySchema';

const CATEGORIES = Object.keys(ACTIVITY_ACTIONS) as [ActivityCategory, ...ActivityCategory[]];
const ACTIONS = [...new Set(Object.values(ACTIVITY_ACTIONS).flat())] as [string, ...string[]];

/** A list of 1-32 distinct values. */
const some = <T extends z.ZodType>(item: T) => z.array(item).min(1).max(32);

/** The fields of the filter, with no default: the MCP tool omits one of them. */
export const activityFilterFields = z.strictObject({
  // Any provider ID: a row a later version wrote may name one this build does not register.
  providers: some(z.string().min(1).max(64)).optional(),
  categories: some(z.enum(CATEGORIES)).optional(),
  actions: some(z.enum(ACTIONS)).optional(),
  states: some(
    z.enum(['queued', 'running', 'success', 'error', 'cancelled', 'unknown', 'interrupted'])
  ).optional(),
  origins: some(z.enum(['user', 'mcp', 'system'])).optional(),
  connectionId: z.string().min(1).max(256).optional(),
  target: z
    .strictObject({
      database: z.string().min(1).max(256).optional(),
      collection: z.string().min(1).max(256).optional()
    })
    .optional(),
  /** Inclusive, in ms, on the row's `created_at`. */
  from: z.number().int().min(0).optional(),
  to: z.number().int().min(0).optional(),
  text: z.string().min(1).max(256).optional(),
  /** `roots` (the default) leaves out a row whose parent row exists. */
  mode: z.enum(['roots', 'all']).optional(),
  /** The children of one operation; the mode is then `all`. */
  parentOperationId: z.string().min(1).max(256).optional()
});

export const activityFilterSchema = activityFilterFields.default({});

/**
 * The filter with its lists sorted and deduplicated, the default mode removed and the target's
 * empty fields removed, so one meaning has one digest. A parent filter sets the
 * mode, so its mode is removed too.
 */
export function normalizeFilter(filter: ActivityFilter): ActivityFilter {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(filter)) {
    if (value === undefined) continue;
    out[key] = Array.isArray(value) ? [...new Set(value)].sort() : value;
  }
  if (out['mode'] === 'roots' || out['parentOperationId'] !== undefined) delete out['mode'];
  if (filter.target) {
    const target = Object.fromEntries(
      Object.entries(filter.target).filter(([, value]) => value !== undefined)
    );
    if (Object.keys(target).length === 0) delete out['target'];
    else out['target'] = target;
  }
  return out as ActivityFilter;
}

/** JSON with the keys of each object in order, so key order does not change a digest. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** A digest of a normalized filter, which a cursor carries. */
export function filterDigest(filter: ActivityFilter): string {
  return createHash('sha256').update(stableJson(filter)).digest('hex').slice(0, 16);
}

/** The legacy types whose category and action the filter names. */
function legacyTypes(filter: ActivityFilter): string[] {
  return Object.entries(LEGACY_KINDS)
    .filter(
      ([, [category, action]]) =>
        (!filter.categories || filter.categories.includes(category)) &&
        (!filter.actions || filter.actions.includes(action))
    )
    .map(([type]) => type);
}

const list = (values: readonly (string | number)[]) =>
  sql.join(
    values.map((value) => sql`${value}`),
    sql`, `
  );

/**
 * A JSON field of a column, or NULL when the stored text is not JSON: a damaged row reads as
 * unavailable in the detail, so a list, a count or the facets must not fail on it.
 */
const json = (column: string, path: string) =>
  `CASE WHEN json_valid(${column}) THEN json_extract(${column}, '${path}') END`;

/** The ID of the profile, also after the profile is deleted (the snapshot keeps it). */
export const PROFILE_ID = sql.raw(
  `coalesce(l.connection_id, ${json('l.target_snapshot', '$.profileId')})`
);
/**
 * A MongoDB target's database, a PostgreSQL locator's database, a legacy row's name, or a command
 * engine's request database: a Redis row has no native target, and its
 * stored request names the index. The guard on `kind` keeps SQLite's `main` out.
 */
export const DATABASE = sql.raw(
  `coalesce(${json('l.target_snapshot', '$.native.database')}, ${json(
    'l.target_snapshot',
    '$.native.locator.database'
  )}, l.db_name, CASE WHEN ${json('l.provider_request', '$.kind')} = 'command' THEN ${json(
    'l.provider_request',
    '$.database'
  )} END)`
);
export const COLLECTION = sql.raw(
  `coalesce(${json('l.target_snapshot', '$.native.collection')}, l.collection_name)`
);
/** A legacy row is MongoDB work: v1 had no other provider. */
export const PROVIDER = sql.raw(
  `coalesce(l.provider_id, CASE WHEN l.activity_version IS NULL THEN 'mongodb' END)`
);
export const LABEL = sql.raw(
  `coalesce(${json('l.target_snapshot', '$.label')}, l.connection_name)`
);
/** The category and the action a row reads with: a legacy row's come from `LEGACY_KINDS`. */
const legacyKind = (index: 0 | 1) =>
  `CASE l.operation_type ${Object.entries(LEGACY_KINDS)
    .map(([type, kind]) => `WHEN '${type}' THEN '${kind[index]}'`)
    .join(' ')} END`;
export const CATEGORY = sql.raw(`coalesce(l.category, ${legacyKind(0)})`);
const ACTION = sql.raw(`coalesce(l.action, ${legacyKind(1)})`);

/** `%` and `_` match themselves in the text filter. */
const likePattern = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** A field of the filter: a top-level key, or one field of the target (a facet's own field). */
export type FilterField = keyof ActivityFilter | 'target.database' | 'target.collection';

/** The conditions of a filter on the row alias `l`, less the fields in `omit`. */
export function filterConditions(filter: ActivityFilter, omit: readonly FilterField[] = []): SQL[] {
  const f: ActivityFilter = { ...filter };
  for (const key of omit) {
    if (key === 'target.database' || key === 'target.collection') {
      const field = key === 'target.database' ? 'database' : 'collection';
      const { [field]: _omitted, ...rest } = f.target ?? {};
      f.target = rest;
    } else delete f[key];
  }
  const out: SQL[] = [];
  if (f.providers) out.push(sql`${PROVIDER} IN (${list(f.providers)})`);
  if (f.categories || f.actions) {
    const canonical: SQL[] = [sql`l.activity_version IS NOT NULL`];
    if (f.categories) canonical.push(sql`l.category IN (${list(f.categories)})`);
    if (f.actions) canonical.push(sql`l.action IN (${list(f.actions)})`);
    const types = legacyTypes(f);
    const legacy =
      types.length > 0
        ? sql` OR (l.activity_version IS NULL AND l.operation_type IN (${list(types)}))`
        : sql``;
    out.push(sql`((${sql.join(canonical, sql` AND `)})${legacy})`);
  }
  if (f.states) out.push(sql`l.status IN (${list(f.states)})`);
  if (f.origins) {
    // A row written before 1.9.2 has no origin: it is the user's, as the legacy filter reads it.
    const nullIsUser = f.origins.includes('user') ? sql` OR l.origin IS NULL` : sql``;
    out.push(sql`(l.origin IN (${list(f.origins)})${nullIsUser})`);
  }
  if (f.connectionId) out.push(sql`${PROFILE_ID} = ${f.connectionId}`);
  if (f.target?.database) out.push(sql`${DATABASE} = ${f.target.database}`);
  if (f.target?.collection) out.push(sql`${COLLECTION} = ${f.target.collection}`);
  // `created_at` holds whole seconds: a bound inside a second rounds toward the range, so `from`
  // never reaches a row that began before it.
  if (f.from !== undefined) out.push(sql`l.created_at >= ${Math.ceil(f.from / 1000)}`);
  if (f.to !== undefined) out.push(sql`l.created_at <= ${Math.floor(f.to / 1000)}`);
  if (f.text) {
    const pattern = likePattern(f.text);
    // A legacy row matches by the category and action it reads with.
    const fields = [
      LABEL,
      DATABASE,
      COLLECTION,
      CATEGORY,
      ACTION,
      sql.raw('l.operation_type'),
      sql.raw(`coalesce(${json('l.provider_request', '$.text')}, l.query_code)`),
      // An administration write's command, which is not copied into `query_code`.
      sql.raw(json('l.activity_metadata', '$.command')),
      sql.raw('l.error')
    ];
    out.push(
      sql`(${sql.join(
        fields.map((field) => sql`${field} LIKE ${pattern} ESCAPE '\\'`),
        sql` OR `
      )})`
    );
  }
  if (f.parentOperationId) out.push(sql`l.parent_operation_id = ${f.parentOperationId}`);
  else if ((f.mode ?? 'roots') === 'roots') {
    out.push(sql`(l.parent_operation_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM operation_logs p WHERE p.operation_id = l.parent_operation_id))`);
  }
  return out;
}
