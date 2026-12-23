import type { ActivityClearSummary, ActivityFilter } from '@shared/activity';
import { sql } from 'drizzle-orm';
import type { DrizzleDB } from '../platform/storage/database';
import * as schema from '../platform/storage/schema';
import {
  deleteTerminalGroups,
  describeTerminalGroups,
  expiredRoots,
  IS_ROOT
} from './activity/activityGroups';
import { ActivityReads, visibleScope } from './activity/activityReads';
import { ActivityRepository } from './activity/activityRepository';

type ResponseStorageMode = 'none' | 'stripped' | 'full';

export interface ResponseStorageConfig {
  mode: ResponseStorageMode;
  maxSizeKb: number;
}

/**
 * OperationLogsRepository
 * Manages operation logs in SQLite
 */
export class OperationLogsRepository {
  private db: DrizzleDB;
  /** The log owner's row writes, on the same database. */
  readonly activity: ActivityRepository;
  /** The reads of the activity routes. */
  readonly reads: ActivityReads;
  constructor(db: DrizzleDB) {
    this.db = db;
    this.activity = new ActivityRepository(db);
    this.reads = new ActivityReads(db);
  }

  /** What `clearActivities` would remove for the filter now. */
  describeClearActivities(
    filter: ActivityFilter,
    window: number | undefined
  ): ActivityClearSummary {
    return describeTerminalGroups(
      this.db,
      this.reads.matchingNow(filter, window),
      visibleScope(window)
    );
  }

  /**
   * Removes the group of each visible row that matches the filter, whole, when it has ended.
   * A row outside the view window is not removed: the user cannot see it.
   */
  clearActivities(filter: ActivityFilter, window: number | undefined): ActivityClearSummary {
    return deleteTerminalGroups(
      this.db,
      this.reads.matchingNow(filter, window),
      visibleScope(window)
    );
  }

  /**
   * Delete the row's group: the row and every row under it, when each one has ended. An active
   * row stays: its operation still runs and will end it. A group with a row outside the view
   * `window` stays too.
   */
  async delete(id: string, window?: number): Promise<void> {
    deleteTerminalGroups(
      this.db,
      sql`SELECT id FROM operation_logs WHERE id = ${id}`,
      visibleScope(window)
    );
  }

  /** Delete the group of each row, as `delete` does. */
  async bulkDelete(ids: string[], window?: number): Promise<void> {
    if (ids.length === 0) return;
    deleteTerminalGroups(
      this.db,
      sql`SELECT id FROM operation_logs WHERE id IN (${sql.join(
        ids.map((id) => sql`${id}`),
        sql`, `
      )})`,
      visibleScope(window)
    );
  }

  /**
   * Clear every root group that has ended. A group with an active row stays whole.
   */
  async clear(window?: number): Promise<void> {
    deleteTerminalGroups(
      this.db,
      sql`SELECT l.id FROM operation_logs l WHERE ${IS_ROOT}`,
      visibleScope(window)
    );
  }

  /**
   * Get approximate storage size of operation logs in bytes
   */
  async getStorageSize(): Promise<number> {
    const result = await this.db
      .select({
        size: sql<number>`SUM(
          COALESCE(LENGTH(${schema.operationLogs.id}), 0) +
          COALESCE(LENGTH(${schema.operationLogs.operationType}), 0) +
          COALESCE(LENGTH(${schema.operationLogs.connectionId}), 0) +
          COALESCE(LENGTH(${schema.operationLogs.connectionName}), 0) +
          COALESCE(LENGTH(${schema.operationLogs.dbName}), 0) +
          COALESCE(LENGTH(${schema.operationLogs.collectionName}), 0) +
          COALESCE(LENGTH(${schema.operationLogs.queryCode}), 0) +
          COALESCE(LENGTH(${schema.operationLogs.queryResponse}), 0) +
          COALESCE(LENGTH(${schema.operationLogs.status}), 0) +
          COALESCE(LENGTH(${schema.operationLogs.error}), 0) +
          COALESCE(LENGTH(${schema.operationLogs.resultMetadata}), 0) +
          COALESCE(LENGTH(${schema.operationLogs.providerRequest}), 0) +
          COALESCE(LENGTH(${schema.operationLogs.targetSnapshot}), 0) +
          COALESCE(LENGTH(${schema.operationLogs.activityMetadata}), 0) +
          COALESCE(LENGTH(${schema.operationLogs.operationId}), 0) +
          24
        )`
      })
      .from(schema.operationLogs)
      .all();
    // The steps count too.
    const steps = await this.db
      .select({
        size: sql<number>`SUM(
          LENGTH(${schema.operationLogSteps.operationId}) +
          LENGTH(${schema.operationLogSteps.phase}) +
          COALESCE(LENGTH(${schema.operationLogSteps.outcome}), 0) +
          COALESCE(LENGTH(${schema.operationLogSteps.metadata}), 0) +
          24
        )`
      })
      .from(schema.operationLogSteps)
      .all();

    return (result[0]?.size || 0) + (steps[0]?.size || 0);
  }

  async getRetentionLimit(): Promise<number> {
    const result = this.db
      .select({ limit: schema.uiState.logRetentionLimit })
      .from(schema.uiState)
      .limit(1)
      .get();
    // `||`, not `??`, and deliberately so. A stored 0 can only be a legacy row from before the
    // router refused that value; honouring it would mean `LIMIT 0`, which deletes every log on
    // every insert. Absorbing it into the default is the non-destructive reading.
    return result?.limit || 500;
  }

  async getResponseStorageConfig(): Promise<ResponseStorageConfig> {
    const result = this.db
      .select({
        mode: schema.uiState.logResponseMode,
        maxSizeKb: schema.uiState.logResponseMaxSizeKb
      })
      .from(schema.uiState)
      .limit(1)
      .get();
    return {
      mode: (result?.mode as ResponseStorageMode) || 'stripped',
      maxSizeKb: result?.maxSizeKb || 10
    };
  }

  /**
   * A captured response as the log keeps it: above the configured size, a marker with the
   * original size takes its place (the log owner).
   */
  async capResponse(response: unknown): Promise<unknown> {
    const config = await this.getResponseStorageConfig();
    const serialized = JSON.stringify(response);
    return serialized.length > config.maxSizeKb * 1024
      ? { _truncated: true, _originalSize: serialized.length }
      : response;
  }

  /**
   * Cleanup old entries based on configurable retention limit. A limit of -1 means unlimited (no
   * cleanup). Retention keeps the newest `limit` terminal root groups by the root's end and
   * removes the rest whole. An active group is never
   * pruned and does not count. Steps go with their row through their foreign key.
   */
  async cleanupOldEntries(): Promise<void> {
    const limit = await this.getRetentionLimit();
    if (limit === -1) return;
    // A group holds at least one terminal row, so no more terminal rows than the limit means no
    // group to prune: the common case skips the walk over the groups.
    const terminal =
      this.db.all<{ n: number }>(
        sql`SELECT count(*) AS n FROM operation_logs WHERE status NOT IN ('queued', 'running')`
      )[0]?.n ?? 0;
    if (terminal <= limit) return;
    deleteTerminalGroups(this.db, expiredRoots(limit));
  }
}
