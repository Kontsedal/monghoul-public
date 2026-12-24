import type { PostgresqlTreeOptions, ProviderUiState } from '@shared/providers/providerUiState';
import type { SqlExplainRequest } from '@shared/providers/sql/sqlExplain';
import type { TreeVisibilityChange } from '@shared/tree/treeChildFilters';
import type { ResponseStorageConfig } from '../../operations/operationLogsRepository';
import { broadcastEvent } from '../../platform/eventBus';
import type { DrizzleTransaction } from '../../platform/storage/database';
import { isProfileTreeId } from './expandedTreeItems';
import type {
  CollapsedSections,
  FeatureVisibility,
  KeybindingOverrides,
  KeybindingOverridesChange,
  UIStateData,
  UIStateRepository,
  WindowBounds
} from './uiStateRepository';

export type {
  CollapsedSections,
  FeatureVisibility,
  KeybindingOverrides,
  UIStateData,
  WindowBounds
};

export class UIStateModel {
  private repository: UIStateRepository;
  constructor(repository: UIStateRepository) {
    this.repository = repository;
  }

  async get(): Promise<UIStateData> {
    return this.repository.get();
  }

  async updateSidebarWidth(width: number): Promise<void> {
    await this.repository.updateSidebarWidth(width);
  }

  async getSidebarVisible(): Promise<boolean> {
    return this.repository.getSidebarVisible();
  }

  async setSidebarVisible(visible: boolean): Promise<void> {
    await this.repository.setSidebarVisible(visible);
  }

  async updateExpandedTreeItems(items: string[]): Promise<void> {
    await this.repository.updateExpandedTreeItems(items);
  }

  /**
   * Removes the profile's saved expansion IDs, inside the profile delete's transaction.
   */
  forgetProfileIn(tx: DrizzleTransaction, connectionId: string): void {
    this.repository.removeExpandedIn(tx, (treeId) => isProfileTreeId(treeId, connectionId));
    // The profile's tree options and saved catalog expansion.
    this.repository.providerState.removeIn(tx, connectionId);
  }

  getProviderState(connectionId: string): ProviderUiState {
    return this.repository.providerState.get(connectionId);
  }

  /** False when no PostgreSQL profile has the ID. */
  setProviderTree(connectionId: string, tree: PostgresqlTreeOptions): boolean {
    return this.repository.providerState.setTree(connectionId, tree);
  }

  /** False when no PostgreSQL profile has the ID. */
  setProviderNavigation(connectionId: string, expanded: readonly string[]): boolean {
    return this.repository.providerState.setNavigation(connectionId, expanded);
  }

  /**
   * The Explain menu's choice of a SQL connection; false when no SQL profile has the ID. A saved
   * choice tells every window, so a window that holds the old one reads it again.
   */
  setProviderExplain(connectionId: string, explain: SqlExplainRequest): boolean {
    const saved = this.repository.providerState.setExplain(connectionId, explain);
    if (saved) broadcastEvent({ type: 'uiState:providerState', payload: { connectionId } });
    return saved;
  }

  /**
   * The tree's Hide or Show Again; false when no profile with a tree filter has the ID. Every
   * window reads the filter again, and the palette, which leaves out what a SQL tree hides,
   * reads its index again. No client closes and no listing starts again.
   */
  changeTreeVisibility(connectionId: string, change: TreeVisibilityChange): boolean {
    const providerId = this.repository.treeVisibility.change(connectionId, change);
    if (providerId === undefined) return false;
    broadcastEvent({ type: 'uiState:treeVisibility', payload: { connectionId, providerId } });
    if (providerId !== 'mongodb') {
      broadcastEvent({ type: 'providerCatalog:coverage', payload: { connectionId } });
    }
    return true;
  }

  async updateCollapsedSections(sections: CollapsedSections): Promise<void> {
    await this.repository.updateCollapsedSections(sections);
  }

  async updateMainWindowBounds(bounds: WindowBounds): Promise<void> {
    await this.repository.updateMainWindowBounds(bounds);
  }

  async setActiveThemeId(themeId: string | null): Promise<void> {
    await this.repository.setActiveThemeId(themeId);
  }

  async setLogRetentionLimit(limit: number): Promise<void> {
    await this.repository.setLogRetentionLimit(limit);
  }

  async setLogResponseStorage(config: ResponseStorageConfig): Promise<void> {
    await this.repository.setLogResponseStorage(config);
  }

  /** Record this boot and report what the previous one left. See the repository for why. */
  recordLaunch(version: string) {
    return this.repository.recordLaunch(version);
  }

  /** Close this session's record. The NEXT boot reports it. */
  markSessionEnded() {
    return this.repository.markSessionEnded();
  }

  async isTelemetryEnabled(): Promise<boolean> {
    return this.repository.isTelemetryEnabled();
  }

  async setTelemetryEnabled(enabled: boolean): Promise<void> {
    await this.repository.setTelemetryEnabled(enabled);
  }

  async isAutoUpdateEnabled(): Promise<boolean> {
    return this.repository.isAutoUpdateEnabled();
  }

  async setAutoUpdateEnabled(enabled: boolean): Promise<void> {
    await this.repository.setAutoUpdateEnabled(enabled);
  }

  async isTipsEnabled(): Promise<boolean> {
    return this.repository.isTipsEnabled();
  }

  async setTipsEnabled(enabled: boolean): Promise<void> {
    await this.repository.setTipsEnabled(enabled);
  }

  async getDismissedTips(): Promise<string[]> {
    return this.repository.getDismissedTips();
  }

  async dismissTip(tipId: string): Promise<void> {
    await this.repository.dismissTip(tipId);
  }

  async getDefaultResultView(): Promise<string | null> {
    return this.repository.getDefaultResultView();
  }

  async setDefaultResultView(view: string | null): Promise<void> {
    await this.repository.setDefaultResultView(view);
  }

  async isAutoSchemaAnalysis(): Promise<boolean> {
    return this.repository.isAutoSchemaAnalysis();
  }

  async setAutoSchemaAnalysis(enabled: boolean): Promise<void> {
    await this.repository.setAutoSchemaAnalysis(enabled);
  }

  async getSchemaSampleSize(): Promise<number> {
    return this.repository.getSchemaSampleSize();
  }

  async setSchemaSampleSize(size: number): Promise<void> {
    await this.repository.setSchemaSampleSize(size);
  }

  async getDateDisplayFormat(): Promise<string> {
    return this.repository.getDateDisplayFormat();
  }

  async setDateDisplayFormat(format: string): Promise<void> {
    await this.repository.setDateDisplayFormat(format);
  }

  async getKeybindingOverrides(): Promise<KeybindingOverrides> {
    return this.repository.getKeybindingOverrides();
  }

  /**
   * Apply a command-level change and tell every window, so a window that holds an old copy reads
   * the map again.
   */
  async updateKeybindingOverrides(change: KeybindingOverridesChange): Promise<KeybindingOverrides> {
    const next = await this.repository.updateKeybindingOverrides(change);
    broadcastEvent({ type: 'uiState:keybindingOverrides' });
    return next;
  }

  async getFeatureVisibility(): Promise<FeatureVisibility> {
    return this.repository.getFeatureVisibility();
  }

  async setFeatureVisibility(visibility: FeatureVisibility): Promise<void> {
    await this.repository.setFeatureVisibility(visibility);
  }

  async getDeviceId(): Promise<string | null> {
    return this.repository.getDeviceId();
  }

  async ensureDeviceId(): Promise<string> {
    return this.repository.ensureDeviceId();
  }
}
