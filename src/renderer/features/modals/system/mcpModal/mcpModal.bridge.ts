/**
 * Unwraps `mcpModalController`'s signals into the plain-value controller the view expects.
 *
 * `mcp.getSettings` is read in the controller via `createQuery`, so this bridge holds no cache read
 * and no push effect — it only `use()`s the controller's signals and adapts the change event.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useValue } from '@kontsedal/olas-react';
import type { mcpModalController } from '@renderer/features/modals/system/mcpModal/mcpModal.controller';
import type {
  MCPActivityArgsMode,
  MCPModalController,
  MCPPermissionTier,
  MCPPolicyDecision
} from '@renderer/features/modals/system/mcpModal/mcpModal.types';
import type { InputChangeEvent } from '@renderer/platform/viewTypes';
import { useCallback, useMemo } from 'react';

type Api = CtrlApi<typeof mcpModalController>;

export function useMCPModalBridge(api: Api): MCPModalController {
  const isLoading = useValue(api.isLoading);
  const settings = useValue(api.settings);

  const copiedField = useValue(api.copiedField);
  const activeSnippet = useValue(api.activeSnippet);
  const serverUrl = useValue(api.serverUrl);
  const snippets = useValue(api.snippets);
  const setupMode = useValue(api.setupMode);
  const startError = useValue(api.startError);
  const starting = useValue(api.starting);
  const toolCategories = useValue(api.toolCategories);
  const reviewTools = useValue(api.reviewTools);
  const permissionTiers = useValue(api.permissionTiers);
  const toolOverrides = useValue(api.toolOverrides);
  const connectOpen = useValue(api.connectOpen);
  const toolsOpen = useValue(api.toolsOpen);
  const expandedGroups = useValue(api.expandedGroups);
  const portValue = useValue(api.portValue);
  const settingsFailed = useValue(api.settingsFailed);
  const toolCategoriesFailed = useValue(api.toolCategoriesFailed);
  const permissionTiersFailed = useValue(api.permissionTiersFailed);
  const scopeRestricted = useValue(api.scopeRestricted);
  const scopeReachesNothing = useValue(api.scopeReachesNothing);
  const scopeRows = useValue(api.scopeRows);
  const queriesAlwaysAsk = useValue(api.queriesAlwaysAsk);
  const server = useValue(api.server);
  const retrying = useValue(api.retrying);

  // The change event stops here: `preventDefault`-style plumbing is React's, and
  // the controller takes the value.
  const handlePortChange = useCallback(
    (e: InputChangeEvent) => api.handlePortChange(e.target.value),
    [api]
  );
  const handleRegenerateToken = useCallback(() => void api.handleRegenerateToken(), [api]);
  const handleRetryStart = useCallback(() => void api.handleRetryStart(), [api]);
  const handlePortCommit = useCallback(() => void api.handlePortCommit(), [api]);
  const toggleConnectPanel = useCallback(() => api.toggleConnectPanel(), [api]);
  const toggleToolsPanel = useCallback(() => api.toggleToolsPanel(), [api]);
  const toggleGroupExpanded = useCallback(
    (category: string) => api.toggleGroupExpanded(category),
    [api]
  );
  // The two writes return promises the view treats as void handlers.
  const handleSetPolicy = useCallback(
    (tier: MCPPermissionTier, decision: MCPPolicyDecision) =>
      void api.handleSetPolicy(tier, decision),
    [api]
  );
  const handleSetToolOverride = useCallback(
    (tool: string, decision: MCPPolicyDecision | null) =>
      void api.handleSetToolOverride(tool, decision),
    [api]
  );
  const handleClearToolOverrides = useCallback(() => void api.handleClearToolOverrides(), [api]);
  const handleSetArgsMode = useCallback(
    (mode: MCPActivityArgsMode) => void api.handleSetArgsMode(mode),
    [api]
  );
  const handleToggleSkipQueryTabs = useCallback(() => void api.handleToggleSkipQueryTabs(), [api]);
  const handleToggleScopeRestricted = useCallback(
    () => void api.handleToggleScopeRestricted(),
    [api]
  );
  const handleToggleConnectionScope = useCallback(
    (connectionId: string) => void api.handleToggleConnectionScope(connectionId),
    [api]
  );
  const handleToggleDatabaseScope = useCallback(
    (connectionId: string, dbName: string) =>
      void api.handleToggleDatabaseScope(connectionId, dbName),
    [api]
  );

  return useMemo(
    () => ({
      isLoading,
      settings,

      copiedField,
      copyToClipboard: api.copyToClipboard,
      openMigrationGuide: api.openMigrationGuide,

      activeSnippet,
      setActiveSnippet: (id) => api.activeSnippet.set(id),

      serverUrl,
      snippets,

      setupMode,
      startError,
      starting,
      toolCategories,
      permissionTiers,
      connectOpen,
      toggleConnectPanel,
      toolsOpen,
      toggleToolsPanel,
      expandedGroups,
      toggleGroupExpanded,
      scopeRestricted,
      scopeReachesNothing,
      scopeRows,

      handleToggleEnabled: api.handleToggleEnabled,
      handleStartAccess: api.handleStartAccess,
      handleToggleCategoryBlocked: api.handleToggleCategoryBlocked,
      handleToggleToolBlocked: api.handleToggleToolBlocked,
      reviewTools,
      handleTurnOnReviewedTool: api.handleTurnOnReviewedTool,
      handleKeepOffReviewedTool: api.handleKeepOffReviewedTool,
      handleSetPolicy,
      handleSetToolOverride,
      handleClearToolOverrides,
      toolOverrides,
      handleSetArgsMode,
      handleToggleSkipQueryTabs,
      queriesAlwaysAsk,
      handleOpenLogs: api.handleOpenLogs,
      settingsFailed,
      toolCategoriesFailed,
      permissionTiersFailed,
      portValue,
      handlePortChange,
      handlePortCommit,
      handleToggleScopeRestricted,
      handleToggleConnectionScope,
      handleToggleDatabaseScope,
      toggleScopeConnectionExpanded: api.toggleScopeConnectionExpanded,
      handleRegenerateToken,
      server,
      retrying,
      handleRetryStart
    }),
    [
      api,
      isLoading,
      settings,
      copiedField,
      activeSnippet,
      serverUrl,
      snippets,
      setupMode,
      startError,
      starting,
      toolCategories,
      reviewTools,
      permissionTiers,
      connectOpen,
      toggleConnectPanel,
      toolsOpen,
      toggleToolsPanel,
      expandedGroups,
      toggleGroupExpanded,
      scopeRestricted,
      scopeReachesNothing,
      scopeRows,
      settingsFailed,
      toolCategoriesFailed,
      permissionTiersFailed,
      portValue,
      handlePortChange,
      handlePortCommit,
      handleSetPolicy,
      handleSetToolOverride,
      handleClearToolOverrides,
      toolOverrides,
      handleSetArgsMode,
      handleToggleSkipQueryTabs,
      queriesAlwaysAsk,
      handleToggleScopeRestricted,
      handleToggleConnectionScope,
      handleToggleDatabaseScope,
      handleRegenerateToken,
      server,
      retrying,
      handleRetryStart
    ]
  );
}
