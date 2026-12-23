/**
 * Activity route reads: active rows and the newest `window` terminal rows, newest first. Read-only.
 */

import { randomUUID } from 'node:crypto';
import type {
  ActivityDetail,
  ActivityFacetCounts,
  ActivityFacets,
  ActivityFilter,
  ActivityPage,
  ActivityRequest,
  ActivityRow,
  ActivityStep
} from '@shared/activity';
import { REQUEST_PREVIEW_CHARS } from '@shared/activity';
import { getTableColumns, inArray, type SQL, sql } from 'drizzle-orm';
import type { DrizzleDB } from '../../platform/storage/database';
import type { OperationLog } from '../../platform/storage/schema';
import * as schema from '../../platform/storage/schema';
import { childrenOf, facetCounts, NO_COUNTS } from './activityCounts';
import { toActivity } from './activityDecoder';
import {
  CATEGORY,
  COLLECTION,
  DATABASE,
  type FilterField,
  filterConditions,
  filterDigest,
  LABEL,
  normalizeFilter,
  PROFILE_ID,
  PROVIDER
} from './activityFilter';
import { idList } from './activityGroups';
import { nativeRequestSchema } from './activitySchema';

/** A cursor or a boundary that does not belong to the request it came with. */
export class ActivityCursorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ActivityCursorError';
  }
}

/** The key of a row in the list order: `created_at` in seconds, then the log ID. */
interface Key {
  c: number;
  i: string;
}

/**
 * A list's visible scope, fixed at its first page: rows up to `boundary` from `floor` on, plus
 * `olderActive`. A row that ends keeps its place.
 */
interface Snapshot {
  boundary: Key;
  floor: Key | null;
  olderActive: string[];
  /** The window, or null for none. */
  window: number | null;
}

interface CursorBody {
  /** The last row's key. */
  k: Key;
  /** The snapshot's ID. */
  s: string;
  /** The digest of the normalized filter. */
  d: string;
}

/** The rows read at a time when a `keep` test may refuse some of them. */
const KEEP_BATCH = 200;
/** The most rows one `keep` read goes through, so one call stays short on any table. */
const KEEP_SCAN_LIMIT = 2000;

/** The key of a stored row in the list order. */
const keyOf = (row: OperationLog): Key => ({
  c: Math.floor(row.createdAt.getTime() / 1000),
  i: row.id
});

/** The snapshots a client can name. The oldest goes when the store is full. */
const SNAPSHOT_LIMIT = 256;

const encode = (value: unknown) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');

function decodeKey(value: unknown): Key | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { c, i } = value as Record<string, unknown>;
  return Number.isSafeInteger(c) && typeof i === 'string' && i.length > 0 && i.length <= 64
    ? { c: c as number, i }
    : undefined;
}

function decodeToken(token: string): unknown {
  try {
    return JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
  } catch {
    throw new ActivityCursorError('The cursor is not valid.');
  }
}

const ACTIVE = sql.raw(`('queued', 'running')`);

/** `(created_at, id) <= key` on the alias `l`. */
const atOrBefore = (key: Key) =>
  sql`(l.created_at < ${key.c} OR (l.created_at = ${key.c} AND l.id <= ${key.i}))`;
const atOrAfter = (key: Key) =>
  sql`(l.created_at > ${key.c} OR (l.created_at = ${key.c} AND l.id >= ${key.i}))`;
const before = (key: Key) =>
  sql`(l.created_at < ${key.c} OR (l.created_at = ${key.c} AND l.id < ${key.i}))`;

/** Active, or among the newest `window` terminal rows, on alias `l`. */
export function visibleScope(window: number | undefined): SQL {
  return sql`(l.status IN ${ACTIVE} OR l.id IN (
    SELECT l.id FROM operation_logs l WHERE l.status NOT IN ${ACTIVE}
    ORDER BY l.created_at DESC, l.id DESC LIMIT ${window ?? -1}
  ))`;
}

/** The rows of a snapshot, as a condition on the alias `l`. */
function inSnapshot(snapshot: Snapshot): SQL {
  const parts = [atOrBefore(snapshot.boundary)];
  if (snapshot.floor) {
    const above = atOrAfter(snapshot.floor);
    parts.push(
      snapshot.olderActive.length > 0
        ? sql`(${above} OR l.id IN (${idList(snapshot.olderActive)}))`
        : above
    );
  }
  return sql`(${sql.join(parts, sql` AND `)})`;
}

/** Every column but the response body, which a list does not need: a flag in its place. */
const { queryResponse: _body, ...LIST_COLUMNS } = getTableColumns(schema.operationLogs);

export class ActivityReads {
  private db: DrizzleDB;
  private snapshots = new Map<string, Snapshot>();
  constructor(db: DrizzleDB) {
    this.db = db;
  }

  /** The scope of a list now: its snapshot, or undefined when the table is empty. */
  private takeSnapshot(window: number | undefined): Snapshot | undefined {
    const boundary = this.db.all<Key>(
      sql`SELECT created_at AS c, id AS i FROM operation_logs ORDER BY created_at DESC, id DESC LIMIT 1`
    )[0];
    if (!boundary) return undefined;
    let floor: Key | null = null;
    if (window !== undefined) {
      // No terminal row is in a window of 0: a floor above the boundary leaves only active rows.
      floor =
        window <= 0
          ? { c: boundary.c + 1, i: '' }
          : (this.db.all<Key>(
              sql`SELECT l.created_at AS c, l.id AS i FROM operation_logs l
                WHERE l.status NOT IN ${ACTIVE} AND ${atOrBefore(boundary)}
                ORDER BY l.created_at DESC, l.id DESC LIMIT 1 OFFSET ${window - 1}`
            )[0] ?? null);
    }
    const olderActive = floor
      ? this.db
          .all<{ id: string }>(
            sql`SELECT l.id FROM operation_logs l
              WHERE l.status IN ${ACTIVE} AND ${before(floor)}`
          )
          .map((row) => row.id)
      : [];
    return { boundary, floor, olderActive, window: window ?? null };
  }

  /** Keeps a snapshot and answers its ID: the boundary a client sends back. */
  private register(snapshot: Snapshot): string {
    const id = randomUUID();
    this.snapshots.set(id, snapshot);
    if (this.snapshots.size > SNAPSHOT_LIMIT) {
      const oldest = this.snapshots.keys().next().value;
      if (oldest !== undefined) this.snapshots.delete(oldest);
    }
    return id;
  }

  /** An unknown or forgotten boundary is refused, and the client reads the first page again. */
  private snapshotOf(boundary: string, window: number | undefined): Snapshot {
    const snapshot = this.snapshots.get(boundary);
    if (!snapshot) {
      throw new ActivityCursorError('The list snapshot is not known. Read the first page again.');
    }
    if (snapshot.window !== (window ?? null)) {
      throw new ActivityCursorError('The list snapshot belongs to another window.');
    }
    return snapshot;
  }

  /** The IDs of the snapshot's rows that match, in list order. */
  private matchingIds(
    filter: ActivityFilter,
    snapshot: Snapshot,
    after: Key | undefined,
    limit: number
  ): string[] {
    const where = [inSnapshot(snapshot), ...(after ? [before(after)] : [])];
    where.push(...filterConditions(filter));
    return this.db
      .all<{ id: string }>(
        sql`SELECT l.id FROM operation_logs l WHERE ${sql.join(where, sql` AND `)}
          ORDER BY l.created_at DESC, l.id DESC LIMIT ${limit}`
      )
      .map((row) => row.id);
  }

  /** The rows of `ids`, in that order, with no response body. */
  private rowsOf(ids: string[]): OperationLog[] {
    if (ids.length === 0) return [];
    const rows = this.db
      .select({
        ...LIST_COLUMNS,
        queryResponse: sql<unknown>`CASE WHEN ${schema.operationLogs.queryResponse} IS NULL THEN NULL ELSE 1 END`
      })
      .from(schema.operationLogs)
      .where(inArray(schema.operationLogs.id, ids))
      .all() as OperationLog[];
    const byId = new Map(rows.map((row) => [row.id, row]));
    return ids.flatMap((id) => byId.get(id) ?? []);
  }

  /** One page of the list. */
  list(input: {
    filter: ActivityFilter;
    window: number | undefined;
    pageSize: number;
    cursor?: string;
    boundary?: string;
    /**
     * A row filter, read past; it sees the stored request, where a Redis row names its database.
     */
    keep?: (row: ActivityRow, request: ActivityRequest | undefined) => boolean;
  }): ActivityPage {
    const filter = normalizeFilter(input.filter);
    const digest = filterDigest(filter);
    let boundary: string;
    let snapshot: Snapshot;
    let after: Key | undefined;
    if (input.cursor !== undefined) {
      const body = decodeToken(input.cursor) as Partial<CursorBody> | null;
      const k = decodeKey(body?.k);
      if (!k || typeof body?.s !== 'string')
        throw new ActivityCursorError('The cursor is not valid.');
      if (body.d !== digest) throw new ActivityCursorError('The cursor belongs to another filter.');
      if (input.boundary !== undefined && input.boundary !== body.s) {
        throw new ActivityCursorError('The cursor belongs to another boundary.');
      }
      boundary = body.s;
      snapshot = this.snapshotOf(boundary, input.window);
      after = k;
    } else if (input.boundary !== undefined) {
      boundary = input.boundary;
      snapshot = this.snapshotOf(boundary, input.window);
    } else {
      const taken = this.takeSnapshot(input.window);
      if (!taken) return { rows: [], nextCursor: null, boundary: null };
      snapshot = taken;
      boundary = this.register(taken);
    }

    // With `keep`, read on until the page is full, at most KEEP_SCAN_LIMIT rows a call.
    const batch = input.keep ? KEEP_BATCH : input.pageSize;
    const rows: ActivityRow[] = [];
    let last: OperationLog | undefined;
    let more = false;
    let scanned = 0;
    for (;;) {
      const ids = this.matchingIds(filter, snapshot, after, batch + 1);
      const read = this.rowsOf(ids.slice(0, batch));
      for (const [index, row] of read.entries()) {
        const listed = listRow(row);
        if (input.keep && !input.keep(listed, requestOf(row))) continue;
        rows.push(listed);
        last = row;
        if (rows.length === input.pageSize) {
          more = index < read.length - 1 || ids.length > batch;
          break;
        }
      }
      if (rows.length === input.pageSize || ids.length <= batch) break;
      const end = read.at(-1);
      if (!end) break;
      scanned += read.length;
      if (scanned >= KEEP_SCAN_LIMIT) {
        last = end;
        more = true;
        break;
      }
      after = keyOf(end);
    }
    const nextCursor =
      more && last ? encode({ k: keyOf(last), s: boundary, d: digest } satisfies CursorBody) : null;
    // A row shows how many children it holds, in one read for the page.
    if (filter.parentOperationId === undefined) {
      const children = childrenOf(
        this.db,
        rows.map((row) => row.operationId),
        inSnapshot(snapshot)
      );
      for (const row of rows) {
        const summary = children.get(row.operationId);
        if (summary) row.children = summary;
      }
    }
    return { rows, nextCursor, boundary };
  }

  /** The snapshot a count or the facets read: the boundary's, or the scope now. */
  private scopeOf(window: number | undefined, boundary: string | undefined): Snapshot | undefined {
    return boundary === undefined ? this.takeSnapshot(window) : this.snapshotOf(boundary, window);
  }

  /** The number of visible rows that match, at the boundary (now when none). */
  count(input: { filter: ActivityFilter; window: number | undefined; boundary?: string }): number {
    const snapshot = this.scopeOf(input.window, input.boundary);
    if (!snapshot) return 0;
    const where = [inSnapshot(snapshot), ...filterConditions(normalizeFilter(input.filter))];
    return (
      this.db.all<{ n: number }>(
        sql`SELECT count(*) AS n FROM operation_logs l WHERE ${sql.join(where, sql` AND `)}`
      )[0]?.n ?? 0
    );
  }

  /** Totals and counts by state, category and origin, each without its own filter. */
  facetCounts(input: {
    filter: ActivityFilter;
    window: number | undefined;
    boundary?: string;
  }): ActivityFacetCounts {
    const filter = normalizeFilter(input.filter);
    const snapshot = this.scopeOf(input.window, input.boundary);
    if (!snapshot) return NO_COUNTS;
    return facetCounts(this.db, (omit) => [
      inSnapshot(snapshot),
      ...filterConditions(filter, omit)
    ]);
  }

  /** The distinct values of `column` in the snapshot, under the filter less `omit`. */
  private distinct(
    column: SQL,
    filter: ActivityFilter,
    omit: FilterField[],
    snapshot: Snapshot
  ): string[] {
    const where = [
      inSnapshot(snapshot),
      sql`${column} IS NOT NULL`,
      ...filterConditions(filter, omit)
    ];
    return this.db
      .all<{ v: string }>(
        sql`SELECT DISTINCT ${column} AS v FROM operation_logs l
          WHERE ${sql.join(where, sql` AND `)} ORDER BY v`
      )
      .map((row) => row.v);
  }

  /** Each facet without its own filter. */
  facets(input: {
    filter: ActivityFilter;
    window: number | undefined;
    boundary?: string;
  }): ActivityFacets {
    const filter = normalizeFilter(input.filter);
    const snapshot = this.scopeOf(input.window, input.boundary);
    if (!snapshot) {
      return { providers: [], categories: [], connections: [], databases: [], collections: [] };
    }
    // Each profile's newest label, the log id breaking ties.
    const where = [
      inSnapshot(snapshot),
      sql`${PROFILE_ID} IS NOT NULL`,
      ...filterConditions(filter, ['connectionId'])
    ];
    const connections = this.db
      .all<{ v: string; label: string | null }>(
        sql`SELECT v, label FROM (
          SELECT ${PROFILE_ID} AS v, ${LABEL} AS label, row_number() OVER (
            PARTITION BY ${PROFILE_ID} ORDER BY l.created_at DESC, l.id DESC) AS n
          FROM operation_logs l WHERE ${sql.join(where, sql` AND `)}
        ) WHERE n = 1 ORDER BY v`
      )
      .map((row) => ({ id: row.v, label: row.label ?? '' }));
    return {
      providers: this.distinct(PROVIDER, filter, ['providers'], snapshot),
      categories: this.distinct(CATEGORY, filter, ['categories'], snapshot),
      connections,
      databases: this.distinct(DATABASE, filter, ['target.database'], snapshot),
      collections: this.distinct(COLLECTION, filter, ['target.collection'], snapshot)
    };
  }

  /** The rows a filtered clear starts from. */
  matchingNow(filter: ActivityFilter, window: number | undefined): SQL {
    const where = [visibleScope(window), ...filterConditions(normalizeFilter(filter))];
    return sql`SELECT l.id FROM operation_logs l WHERE ${sql.join(where, sql` AND `)}`;
  }

  /** Whether a row is in the scope now. */
  private isVisible(logId: string, window: number | undefined): boolean {
    // Per row through the index, since `visibleScope` would sort every ended row each time.
    const row = this.db.all<{ s: string; c: number; i: string }>(
      sql`SELECT l.status AS s, l.created_at AS c, l.id AS i FROM operation_logs l
        WHERE l.id = ${logId}`
    )[0];
    if (!row) return false;
    if (row.s === 'queued' || row.s === 'running' || window === undefined) return true;
    if (window <= 0) return false;
    const newer =
      this.db.all<{ n: number }>(
        sql`SELECT count(*) AS n FROM (SELECT 1 FROM operation_logs l
          WHERE l.status NOT IN ${ACTIVE}
            AND (l.created_at > ${row.c} OR (l.created_at = ${row.c} AND l.id > ${row.i}))
          LIMIT ${window})`
      )[0]?.n ?? 0;
    return newer < window;
  }

  /** Steps per operation in one read; the caller already checked visibility. */
  stepsOf(operationIds: readonly string[]): Map<string, ActivityStep[]> {
    const out = new Map<string, ActivityStep[]>();
    if (operationIds.length === 0) return out;
    const rows = this.db.all<ActivityStep & { operationId: string }>(
      sql`SELECT operation_id AS operationId, sequence, phase, started_at AS startedAt,
          finished_at AS finishedAt, outcome
        FROM operation_log_steps WHERE operation_id IN (${idList([...operationIds])})
        ORDER BY operation_id, sequence`
    );
    for (const { operationId, ...step } of rows) {
      const list = out.get(operationId) ?? [];
      if (list.length < 64) list.push(step);
      out.set(operationId, list);
    }
    return out;
  }

  /** One visible record with its captured request and response; undefined otherwise. */
  get(logId: string, window: number | undefined): ActivityDetail | undefined {
    if (!this.isVisible(logId, window)) return undefined;
    const row = this.db
      .select()
      .from(schema.operationLogs)
      .where(sql`${schema.operationLogs.id} = ${logId}`)
      .get();
    if (!row) return undefined;
    const activity = toActivity(row);
    const request = activity.capture.request === 'stored' ? requestOf(row) : undefined;
    let parent: ActivityDetail['parent'];
    if (row.parentOperationId !== null) {
      const parentRow = this.db
        .select({ id: schema.operationLogs.id })
        .from(schema.operationLogs)
        .where(sql`${schema.operationLogs.operationId} = ${row.parentOperationId}`)
        .get();
      // A parent link never reaches a row outside the scope.
      parent =
        parentRow && this.isVisible(parentRow.id, window) ? { logId: parentRow.id } : 'unavailable';
    }
    return {
      activity,
      ...(request ? { request } : {}),
      ...(activity.capture.response === 'stored' && row.queryResponse != null
        ? { response: row.queryResponse }
        : {}),
      ...(parent ? { parent } : {}),
      // A pre-2.1 row keeps its metadata, already cut to base names.
      ...(row.activityVersion === null && row.resultMetadata != null
        ? { legacyMetadata: row.resultMetadata }
        : {})
    };
  }

  /** Stored query texts of a database, newest first, for the Database Map's `$lookup` mining. */
  queryRequests(input: {
    connectionId: string;
    database: string;
    limit: number;
    window: number | undefined;
  }): string[] {
    const where = [
      visibleScope(input.window),
      ...filterConditions({
        connectionId: input.connectionId,
        target: { database: input.database },
        categories: ['query'],
        actions: ['execute'],
        mode: 'all'
      })
    ];
    // The list columns: a response body can be megabytes, and the miner reads the request only.
    const rows = this.rowsOf(
      this.db
        .all<{ id: string }>(
          sql`SELECT l.id FROM operation_logs l WHERE ${sql.join(where, sql` AND `)}
            ORDER BY l.created_at DESC, l.id DESC LIMIT ${input.limit}`
        )
        .map((row) => row.id)
    );
    return rows.flatMap((row) => {
      if (toActivity(row).capture.request !== 'stored') return [];
      const text = requestOf(row)?.text;
      return text ? [text] : [];
    });
  }

  /** The steps of a visible operation, in sequence order; undefined when it is not visible. */
  steps(operationId: string, window: number | undefined): ActivityStep[] | undefined {
    const row = this.db
      .select({ id: schema.operationLogs.id })
      .from(schema.operationLogs)
      .where(sql`${schema.operationLogs.operationId} = ${operationId}`)
      .get();
    if (!row || !this.isVisible(row.id, window)) return undefined;
    return this.db.all<ActivityStep>(
      sql`SELECT sequence, phase, started_at AS startedAt, finished_at AS finishedAt, outcome
        FROM operation_log_steps WHERE operation_id = ${operationId} ORDER BY sequence LIMIT 64`
    );
  }
}

/** A list row: the record, and the start of its request when the capture is `stored`. */
function listRow(row: OperationLog): ActivityRow {
  const activity = toActivity(row);
  const text = activity.capture.request === 'stored' ? requestOf(row)?.text : undefined;
  return text ? { ...activity, requestPreview: text.slice(0, REQUEST_PREVIEW_CHARS) } : activity;
}

/** The stored request of a row: its native request, or a legacy row's code as MongoDB code. */
function requestOf(row: OperationLog): ActivityRequest | undefined {
  if (row.providerRequest !== null) {
    try {
      const parsed = nativeRequestSchema.safeParse(JSON.parse(row.providerRequest));
      if (!parsed.success) return undefined;
      const { version, providerId, text } = parsed.data;
      return {
        version,
        providerId,
        ...('kind' in parsed.data ? { kind: parsed.data.kind } : {}),
        ...('database' in parsed.data && parsed.data.database
          ? { database: parsed.data.database }
          : {}),
        // A PostgreSQL request keeps its search path, so Open as draft restores it.
        ...('schema' in parsed.data ? { schema: parsed.data.schema } : {}),
        text
      };
    } catch {
      return undefined;
    }
  }
  if (row.activityVersion === null && row.queryCode) {
    return {
      version: 1,
      providerId: 'mongodb',
      kind: 'javascript',
      ...(row.dbName ? { database: row.dbName } : {}),
      text: row.queryCode
    };
  }
  return undefined;
}
