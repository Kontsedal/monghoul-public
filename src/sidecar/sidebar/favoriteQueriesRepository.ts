import type {
  FavoriteRequest,
  FavoriteUnavailable,
  PostgresqlFavoriteView
} from '@shared/providers/postgresql/postgresqlFavorite';
import { MONGODB_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { ChartConfig, TableConfig, TreeConfig } from '@shared/types';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import z from 'zod';
import { logger } from '../platform/logger';
import type { DrizzleDB, DrizzleTransaction } from '../platform/storage/database';
import * as schema from '../platform/storage/schema';
import {
  chartConfigSchema,
  readPreferenceSchema,
  tableConfigSchema,
  treeConfigSchema
} from '../schema/schemas';
import { RESULT_VIEW_TYPES } from '../workspace/tabs/tabRowDecoder';
import { providerColumns, providerFieldsOf } from './favoriteProviderFields';

export type FavoriteQueryType = 'query' | 'markdown';

/** A saved query or markdown note; `favoriteQueriesModel` re-exports this one declaration. */
export type FavoriteQuery = {
  /** UUID. */
  id: string;
  /** `'query'` or `'markdown'`. */
  type: FavoriteQueryType;
  /** User-defined name. */
  name: string;
  /** Absent for markdown favorites. */
  connectionId?: string;
  /** Absent for markdown favorites. */
  dbName?: string;
  /** The query code or the markdown content. */
  code: string;
  /** What the favourite is for, in the user's words; the palette preview shows it. */
  description?: string;
  /** ISO timestamp. */
  lastUsedAt?: string;
  /** Saved view type (tree, table, raw, …). */
  viewType?: string;
  pinnedColumns?: string[];
  readPreference?: string;
  chartConfig?: ChartConfig;
  /** Saved table view config. */
  tableConfig?: TableConfig;
  /** Saved tree view config. */
  treeConfig?: TreeConfig;
  /** Documents per page in the result viewer. */
  pageSize?: number;
  /** ISO timestamp. */
  createdAt: string;
  /** `mongodb` for a query, absent for markdown. */
  providerId?: string;
  /** The lost connection's name, for "No connection (was Prod)". */
  formerConnectionName?: string;
  /** A PostgreSQL favourite's request; `code` and `dbName` mirror it. */
  request?: FavoriteRequest;
  /** A PostgreSQL favorite's result view and table state; absent when unset or unreadable. */
  providerView?: PostgresqlFavoriteView;
  /** The payload cannot be read here: the row keeps its bytes, and nothing opens it. */
  unavailable?: FavoriteUnavailable;
  /** An assistant saved it, so an open runs nothing. The user's own save of new text clears it. */
  savedBy?: 'assistant';
};

type FavoriteQueryRow = typeof schema.favoriteQueries.$inferSelect;

/** Each decoded alone: a bad value reads as absent and is logged. */
const VIEW_COLUMNS = {
  viewType: z.enum(RESULT_VIEW_TYPES),
  pinnedColumns: z.array(z.string()),
  readPreference: readPreferenceSchema,
  chartConfig: chartConfigSchema,
  tableConfig: tableConfigSchema,
  treeConfig: treeConfigSchema,
  pageSize: z.number().int().positive()
};

function viewColumnsOf(q: FavoriteQueryRow) {
  const raw: Record<keyof typeof VIEW_COLUMNS, unknown> = {
    viewType: q.viewType,
    pinnedColumns: q.pinnedColumns,
    readPreference: q.readPreference,
    chartConfig: q.chartConfig,
    tableConfig: q.tableConfig,
    treeConfig: q.treeConfig,
    pageSize: q.pageSize
  };
  const dropped: string[] = [];
  const field = <K extends keyof typeof VIEW_COLUMNS>(key: K) => {
    if (raw[key] === null || raw[key] === undefined || raw[key] === '') return undefined;
    const parsed = VIEW_COLUMNS[key].safeParse(raw[key]);
    if (parsed.success) return parsed.data as z.infer<(typeof VIEW_COLUMNS)[K]>;
    dropped.push(key);
    return undefined;
  };
  const columns = {
    viewType: field('viewType'),
    pinnedColumns: field('pinnedColumns'),
    readPreference: field('readPreference'),
    chartConfig: field('chartConfig') as ChartConfig | undefined,
    tableConfig: field('tableConfig') as TableConfig | undefined,
    treeConfig: field('treeConfig') as TreeConfig | undefined,
    pageSize: field('pageSize')
  };
  if (dropped.length > 0) {
    logger.warn(
      { favoriteId: q.id, fields: dropped },
      'Favorite row held view settings that do not match their type; they read as unset'
    );
  }
  return columns;
}

/** One row as the router hands it out. One mapper, so `getAll` and `getById` cannot drift. */
function toFavorite(q: FavoriteQueryRow): FavoriteQuery {
  return {
    id: q.id,
    type: (q.type as FavoriteQueryType) || 'query',
    name: q.name,
    connectionId: q.connectionId || undefined,
    dbName: q.dbName || undefined,
    code: q.code,
    description: q.description || undefined,
    lastUsedAt: q.lastUsedAt ? new Date(q.lastUsedAt).toISOString() : undefined,
    ...viewColumnsOf(q),
    createdAt: new Date(q.createdAt).toISOString(),
    ...(q.providerId ? { providerId: q.providerId } : {}),
    ...(q.formerConnectionName ? { formerConnectionName: q.formerConnectionName } : {}),
    ...providerFieldsOf(q),
    // Any value but NULL is not the user's save, so a value this build does not know runs nothing.
    ...(q.savedBy === null ? {} : { savedBy: 'assistant' as const })
  };
}

export class FavoriteQueriesRepository {
  private db: DrizzleDB;
  constructor(db: DrizzleDB) {
    this.db = db;
  }

  /** Most recently used first. */
  async getAll(): Promise<FavoriteQuery[]> {
    const queries = await this.db.query.favoriteQueries.findMany({
      orderBy: [asc(schema.favoriteQueries.sortOrder), desc(schema.favoriteQueries.lastUsedAt)]
    });

    return queries.map(toFavorite);
  }

  async getById(id: string): Promise<FavoriteQuery | null> {
    const query = await this.db.query.favoriteQueries.findFirst({
      where: eq(schema.favoriteQueries.id, id)
    });

    return query ? toFavorite(query) : null;
  }

  async add(
    data: {
      id?: string;
      type?: FavoriteQueryType;
      name: string;
      connectionId?: string;
      dbName?: string;
      code: string;
      description?: string;
      viewType?: string;
      pinnedColumns?: string[];
      readPreference?: string;
      chartConfig?: ChartConfig;
      tableConfig?: TableConfig;
      treeConfig?: TreeConfig;
      pageSize?: number;
      /** A PostgreSQL favorite: its request and view; `code` is its text. */
      request?: FavoriteRequest;
      providerView?: PostgresqlFavoriteView;
      savedBy?: 'assistant';
    },
    afterInsert?: (tx: DrizzleTransaction, id: string) => void
  ): Promise<FavoriteQuery> {
    const id = data.id || crypto.randomUUID();
    const now = new Date();

    this.db.transaction((tx) => {
      const maxResult = tx
        .select({ max: sql<number>`COALESCE(MAX(sort_order), -1)` })
        .from(schema.favoriteQueries)
        .get();
      const nextOrder = (maxResult?.max ?? -1) + 1;
      tx.insert(schema.favoriteQueries)
        .values({
          id,
          type: data.type || 'query',
          name: data.name,
          connectionId: data.connectionId || null,
          // A query favorite is MongoDB's; markdown belongs to no provider.
          providerId: data.type === 'markdown' ? null : MONGODB_PROVIDER_ID,
          dbName: data.dbName || null,
          code: data.code,
          description: data.description || null,
          viewType: data.viewType,
          // JSON columns: the value goes in as it is, and `jsonColumn` encodes it once.
          pinnedColumns: data.pinnedColumns ?? null,
          readPreference: data.readPreference,
          chartConfig: data.chartConfig ?? null,
          tableConfig: data.tableConfig ?? null,
          treeConfig: data.treeConfig ?? null,
          pageSize: data.pageSize ?? null,
          savedBy: data.savedBy ?? null,
          sortOrder: nextOrder,
          createdAt: now,
          updatedAt: now,
          // A PostgreSQL favorite: its provider, request, view and the mirrors.
          ...(data.request ? providerColumns(data.request, data.providerView) : {})
        })
        .run();
      afterInsert?.(tx, id);
    });

    return this.getById(id) as Promise<FavoriteQuery>;
  }

  async update(
    id: string,
    updates: {
      name?: string;
      code?: string;
      /** `null` clears the description; `undefined` leaves it as it is. */
      description?: string | null;
      viewType?: string;
      pinnedColumns?: string[];
      readPreference?: string;
      chartConfig?: ChartConfig;
      tableConfig?: TableConfig;
      treeConfig?: TreeConfig;
      pageSize?: number | null;
      /** A PostgreSQL favorite's request, with its mirrors. */
      request?: FavoriteRequest;
      providerView?: PostgresqlFavoriteView;
    }
  ): Promise<void> {
    const values: Partial<typeof schema.favoriteQueries.$inferInsert> = {};
    if (updates.name !== undefined) values.name = updates.name;
    if (updates.code !== undefined) values.code = updates.code;
    // Only the user updates a favorite's text, so the text is the user's from here on.
    if (updates.code !== undefined || updates.request !== undefined) values.savedBy = null;
    // An empty string is stored as NULL, so "cleared" is one value in the column rather than two.
    if (updates.description !== undefined) values.description = updates.description || null;
    if (updates.viewType !== undefined) values.viewType = updates.viewType;
    if (updates.pinnedColumns !== undefined) values.pinnedColumns = updates.pinnedColumns ?? null;
    if (updates.readPreference !== undefined) values.readPreference = updates.readPreference;
    if (updates.chartConfig !== undefined) values.chartConfig = updates.chartConfig ?? null;
    if (updates.tableConfig !== undefined) values.tableConfig = updates.tableConfig ?? null;
    if (updates.treeConfig !== undefined) values.treeConfig = updates.treeConfig ?? null;
    if (updates.pageSize !== undefined) values.pageSize = updates.pageSize;
    if (updates.request !== undefined) {
      Object.assign(values, providerColumns(updates.request, updates.providerView));
    } else if (updates.providerView !== undefined) {
      values.providerViewState = JSON.stringify(updates.providerView);
    }

    if (Object.keys(values).length > 0) {
      values.updatedAt = new Date();
      await this.db
        .update(schema.favoriteQueries)
        .set(values)
        .where(eq(schema.favoriteQueries.id, id))
        .run();
    }
  }

  async updateLastUsed(id: string): Promise<void> {
    await this.db
      .update(schema.favoriteQueries)
      .set({ lastUsedAt: new Date(), updatedAt: new Date() })
      .where(eq(schema.favoriteQueries.id, id))
      .run();
  }

  /** `afterDelete` runs in the delete's transaction. */
  async remove(
    id: string,
    afterDelete?: (tx: DrizzleTransaction, id: string) => void
  ): Promise<void> {
    this.db.transaction((tx) => {
      tx.delete(schema.favoriteQueries).where(eq(schema.favoriteQueries.id, id)).run();
      afterDelete?.(tx, id);
    });
  }

  /**
   * Set connection and database and clear the former name; true if the id was a query favourite.
   */
  async assignConnection(
    id: string,
    connectionId: string,
    dbName: string,
    /** A PostgreSQL favorite's request with the new database, written with it. */
    request?: FavoriteRequest
  ): Promise<boolean> {
    const updated = this.db
      .update(schema.favoriteQueries)
      .set({
        connectionId,
        dbName,
        formerConnectionName: null,
        updatedAt: new Date(),
        ...(request ? { providerRequest: JSON.stringify(request) } : {})
      })
      .where(and(eq(schema.favoriteQueries.id, id), eq(schema.favoriteQueries.type, 'query')))
      .returning({ id: schema.favoriteQueries.id })
      .all();
    return updated.length > 0;
  }
}
