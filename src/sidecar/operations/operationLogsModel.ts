import type {
  ActivityClearSummary,
  ActivityDetail,
  ActivityFacetCounts,
  ActivityFacets,
  ActivityFilter,
  ActivityPage,
  ActivityStep
} from '@shared/activity';
import type { StoreResultDocs } from '@shared/connectionTypes';
import { storesResultDocuments } from '@shared/query/queryResultStorage';
import { mongoUtils } from '../providers/mongodb/client/mongoSerialization';
import type { UIStateModel } from '../workspace/uiState/uiStateModel';
import type { ActivityReads } from './activity/activityReads';
import type { OperationLogsRepository, ResponseStorageConfig } from './operationLogsRepository';
import { OperationLogsService } from './operationLogsService';

export type { ResponseStorageConfig };

type LogSettingsWriter = Pick<UIStateModel, 'setLogRetentionLimit' | 'setLogResponseStorage'>;

/**
 * OperationLogsModel
 * Manages operation logs with business logic
 */
export class OperationLogsModel {
  private repository: OperationLogsRepository;
  /** The writer of `ui_state`: the two log settings are stored there. */
  private uiState: LogSettingsWriter;
  /** The one owner of log lifecycles; the runtime hands it to the writers. */
  readonly owner: OperationLogsService;
  constructor(repository: OperationLogsRepository, uiState: LogSettingsWriter) {
    this.repository = repository;
    this.uiState = uiState;
    this.owner = new OperationLogsService(repository.activity, repository);
  }

  listActivities(input: Parameters<ActivityReads['list']>[0]): ActivityPage {
    return this.repository.reads.list(input);
  }

  countActivities(input: Parameters<ActivityReads['count']>[0]): number {
    return this.repository.reads.count(input);
  }

  activityFacets(input: Parameters<ActivityReads['facets']>[0]): ActivityFacets {
    return this.repository.reads.facets(input);
  }

  /** The total and the counts by state, category and origin. */
  activityCounts(input: Parameters<ActivityReads['facetCounts']>[0]): ActivityFacetCounts {
    return this.repository.reads.facetCounts(input);
  }

  getActivity(logId: string, window: number | undefined): ActivityDetail | undefined {
    return this.repository.reads.get(logId, window);
  }

  listActivitySteps(operationId: string, window: number | undefined): ActivityStep[] | undefined {
    return this.repository.reads.steps(operationId, window);
  }

  /** The steps of rows a caller read inside the window, in one read (the export). */
  stepsOfRows(operationIds: readonly string[]): Map<string, ActivityStep[]> {
    return this.repository.reads.stepsOf(operationIds);
  }

  /** The stored query texts of a profile's database, for the Database Map. */
  queryRequests(input: Parameters<ActivityReads['queryRequests']>[0]): string[] {
    return this.repository.reads.queryRequests(input);
  }

  describeClearActivities(
    filter: ActivityFilter,
    window: number | undefined
  ): ActivityClearSummary {
    return this.repository.describeClearActivities(filter, window);
  }

  clearActivities(filter: ActivityFilter, window: number | undefined): ActivityClearSummary {
    return this.repository.clearActivities(filter, window);
  }

  /**
   * Delete operation log by ID
   */
  async delete(id: string, window?: number): Promise<void> {
    await this.repository.delete(id, window);
  }

  /**
   * Bulk delete operation logs by IDs
   */
  async bulkDelete(ids: string[], window?: number): Promise<void> {
    await this.repository.bulkDelete(ids, window);
  }

  /**
   * Clear all operation logs
   */
  async clear(window?: number): Promise<void> {
    await this.repository.clear(window);
  }

  /**
   * Get approximate storage size of operation logs in bytes
   */
  async getStorageSize(): Promise<number> {
    return this.repository.getStorageSize();
  }

  async getRetentionLimit(): Promise<number> {
    return this.repository.getRetentionLimit();
  }

  async setRetentionLimit(limit: number): Promise<void> {
    await this.uiState.setLogRetentionLimit(limit);
    // The new limit applies at once, not at the next insert.
    await this.repository.cleanupOldEntries();
  }

  async getResponseStorageConfig(): Promise<ResponseStorageConfig> {
    return this.repository.getResponseStorageConfig();
  }

  async setResponseStorageConfig(config: ResponseStorageConfig): Promise<void> {
    await this.uiState.setLogResponseStorage(config);
  }

  /**
   * Prepare a query response for storage based on the current response storage config.
   * Returns undefined if mode is 'none', stripped response for 'stripped', or raw for 'full'.
   */
  async prepareQueryResponse(
    rawResult: unknown,
    storeResultDocs?: StoreResultDocs
  ): Promise<unknown | undefined> {
    // The connection's own setting comes FIRST and can only refuse. A per-connection override that
    // could widen the global mode would let one connection opt back into storing responses the user
    // had turned off for everything, which is the wrong direction for a privacy control.
    if (!storesResultDocuments(storeResultDocs)) {
      return undefined;
    }

    const config = await this.getResponseStorageConfig();

    if (config.mode === 'none') {
      return undefined;
    }

    if (config.mode === 'stripped') {
      return mongoUtils.stripQueryResponse(rawResult);
    }

    // 'full' mode — pass through as-is, repository hard cap will handle size
    return rawResult;
  }
}
