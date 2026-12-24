import type { ProviderTabExecution } from '@shared/providers/providerTab';
import type { RunResultTarget } from '@shared/types';

/**
 * Where a provider's runs mark and publish their tab. Each write answers
 * false, or does nothing, for a tab that is gone, closed or of another kind. Its own module, so a
 * workspace writer implements it with no import of the coordinator.
 */
export interface ProviderTabResults<TResult> {
  /** `mark`: what the run adds to the tab's executing mark (a script's class). */
  setExecuting(
    tabId: string,
    operationId: string,
    mark?: Pick<ProviderTabExecution, 'script'>
  ): Promise<void>;
  setResult(
    tabId: string,
    result: TResult,
    options: { storeDocuments?: boolean; operationId: string; target: RunResultTarget }
  ): Promise<boolean>;
  /**
   * The end of the run's executing mark when `setResult` failed: the tab shows `text`, which says
   * what the run did and that its result could not be saved. A writer with none leaves the mark.
   */
  setUnsaved?(tabId: string, operationId: string, text: string): Promise<void>;
}
