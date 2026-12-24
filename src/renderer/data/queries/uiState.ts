/**
 * The `uiState` reads. Provider-owned ones go through `uiReads(ctx)` and never go stale, since the
 * provider's optimistic overlay is the truth; the one push is `uiState:keybindingOverrides`.
 */
import { defineQuery } from '@kontsedal/olas-core';

/** "Never stale": the largest valid timer delay, since `Infinity` overflows `setTimeout`. */
const NEVER_STALE_MS = 2_147_483_647; // 2 ** 31 - 1, the max 32-bit setTimeout delay

/** One reader and one writer; a second reader would need the write to invalidate. */
export const getDefaultResultViewQuery = defineQuery({
  id: 'uiState.getDefaultResultView',
  key: () => [],
  fetcher: ({ signal, deps }) => deps.trpc.uiState.getDefaultResultView.query(undefined, { signal })
});

/** Read once by `FeatureVisibilityContext`, whose overlay is then the truth. */
export const getFeatureVisibilityQuery = defineQuery({
  id: 'uiState.getFeatureVisibility',
  key: () => [],
  fetcher: ({ signal, deps }) =>
    deps.trpc.uiState.getFeatureVisibility.query(undefined, { signal }),
  staleTime: NEVER_STALE_MS
});

/** Owned by `KeybindingProvider`; another window's write arrives by push. */
export const getKeybindingOverridesQuery = defineQuery({
  id: 'uiState.getKeybindingOverrides',
  key: () => [],
  fetcher: ({ signal, deps }) =>
    deps.trpc.uiState.getKeybindingOverrides.query(undefined, { signal }),
  staleTime: NEVER_STALE_MS
});

/** Preference reads; a setter invalidates only where a second reader would go stale. */
export const getTelemetryEnabledQuery = defineQuery({
  id: 'uiState.getTelemetryEnabled',
  key: () => [],
  fetcher: ({ signal, deps }) => deps.trpc.uiState.getTelemetryEnabled.query(undefined, { signal })
});

/** Read when the settings drawer opens; it cannot change within a launch. */
export const getSecretsStatusQuery = defineQuery({
  id: 'system.getSecretsStatus',
  key: () => [],
  fetcher: ({ signal, deps }) => deps.trpc.system.getSecretsStatus.query(undefined, { signal })
});

export const getAutoSchemaAnalysisQuery = defineQuery({
  id: 'uiState.getAutoSchemaAnalysis',
  key: () => [],
  fetcher: ({ signal, deps }) =>
    deps.trpc.uiState.getAutoSchemaAnalysis.query(undefined, { signal })
});

export const getSchemaSampleSizeQuery = defineQuery({
  id: 'uiState.getSchemaSampleSize',
  key: () => [],
  fetcher: ({ signal, deps }) => deps.trpc.uiState.getSchemaSampleSize.query(undefined, { signal })
});

// `getAutoUpdateEnabled`'s second reader (`useAutoUpdater`) reads it once at startup, so
// `setAutoUpdateEnabled` does NOT invalidate; `getDateDisplayFormat`'s second reader
// (`useSyncDateDisplayFormat`) is live, so `setDateDisplayFormat` DOES. Both read via the
// `uiReads` factory.
export const getAutoUpdateEnabledQuery = defineQuery({
  id: 'uiState.getAutoUpdateEnabled',
  key: () => [],
  fetcher: ({ signal, deps }) => deps.trpc.uiState.getAutoUpdateEnabled.query(undefined, { signal })
});

export const getDateDisplayFormatQuery = defineQuery({
  id: 'uiState.getDateDisplayFormat',
  key: () => [],
  fetcher: ({ signal, deps }) => deps.trpc.uiState.getDateDisplayFormat.query(undefined, { signal })
});

// The tips pair, read by `TipProvider` (via `uiReads`) AND the two preference panels. Neither
// setter invalidates — `TipProvider` holds an optimistic `localDismissed` set, and a mid-session
// tips toggle never needs to reach it. Both run on the root defaults.
export const getTipsEnabledQuery = defineQuery({
  id: 'uiState.getTipsEnabled',
  key: () => [],
  fetcher: ({ signal, deps }) => deps.trpc.uiState.getTipsEnabled.query(undefined, { signal })
});

export const getDismissedTipsQuery = defineQuery({
  id: 'uiState.getDismissedTips',
  key: () => [],
  fetcher: ({ signal, deps }) => deps.trpc.uiState.getDismissedTips.query(undefined, { signal })
});

/**
 * The bulk read, deduped across `appController` and `sidebarController`. The collapsed-sections
 * write is optimistic and cancels first, so a resume refetch cannot revert it.
 */
export const getUiStateQuery = defineQuery({
  id: 'uiState.get',
  key: () => [],
  fetcher: ({ signal, deps }) => deps.trpc.uiState.get.query(undefined, { signal })
});
