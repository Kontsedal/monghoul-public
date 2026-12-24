/**
 * Unwraps `queryToolbarController`'s signals into the plain-value `QueryToolbarController` and
 * pushes the measured width in, in a layout effect, because controller gates branch on it. The
 * hook's `isSmall` is not read: every gate is added up from the parts in the row
 * (`queryToolbar.widths.ts`).
 *
 * `QueryToolbarView` is memoised and gets one controller object, so every value must be in the
 * `useMemo` array; `queryToolbar.bridge.client.test.tsx` fails when one is dropped. Five move alone:
 * `editorMode`, `isExecuting`, `favoriteId`, `toolbarVisible` and `isSyncingFavorite`. The
 * target-write pending flags do not disable the selectors: the optimistic patch shows the choice
 * and the run waits for the write.
 */
import { useValue } from '@kontsedal/olas-react';
import type { QueryToolbarApi } from '@renderer/features/mongodbQuery/queryToolbar/queryToolbar.controller';
import {
  MONGODB_EXPLAIN_MENU_LABEL,
  mongodbExplainMenu
} from '@renderer/features/mongodbQuery/queryToolbar/queryToolbar.explainMenu';
import { useContainerWidth } from '@renderer/hooks/useContainerWidth';
import { useLayoutEffect, useMemo } from 'react';
import type { QueryToolbarController } from './queryToolbar.view.types';

export function useQueryToolbarBridge(api: QueryToolbarApi): QueryToolbarController {
  // DOM measurement — the only thing left in this bridge.
  const { width, containerRef: toolbarRef } = useContainerWidth();

  // A layout effect, because the push feeds render-time computeds.
  // The `tab` record is NOT a bridge input at all: the controller reads it reactively from its
  // handed-down `props.record` signal. `connectionId`/`dbName` for the view's dropdowns are
  // `use()`'d off the api in `index.tsx`'s `QueryToolbarBound`.
  useLayoutEffect(() => {
    api.setToolbarWidth(width);
  }, [api, width]);

  const hideLabels = useValue(api.hideLabels);
  const hideDropdownIcons = useValue(api.hideDropdownIcons);
  const hideDateHelper = useValue(api.hideDateHelper);
  /** The date-helper child — `null` whenever the toolbar is not rendering it. */
  const dateHelperApi = useValue(api.dateHelper);
  const hideSelectors = useValue(api.hideSelectors);
  const isExecuting = useValue(api.isExecuting);
  const isExplaining = useValue(api.isExplaining);
  const isStopPending = useValue(api.isStopPending);
  const isExecuteDisabled = useValue(api.isExecuteDisabled);
  const isExplainDisabled = useValue(api.isExplainDisabled);
  const runLabel = useValue(api.runLabel);
  const runTitle = useValue(api.runTitle);
  const explainTitle = useValue(api.explainTitle);
  const explainVerbosity = useValue(api.explainVerbosity);
  /** Explain's chevron: the verbosity, as a SQL draft's menu shows its mode. */
  const explainMenu = useMemo(
    () => ({
      sections: mongodbExplainMenu(explainVerbosity),
      onOpen: () => {},
      onPick: api.onChooseExplain,
      label: MONGODB_EXPLAIN_MENU_LABEL
    }),
    [api, explainVerbosity]
  );
  const connectionOptions = useValue(api.connectionOptions);
  const databaseOptions = useValue(api.databaseOptions);
  const replicaOptions = useValue(api.replicaOptions);
  const isTargetChangePending = useValue(api.isTargetChangePending);
  const targetLockReason = useValue(api.targetLockReason);
  const isReadPreferencePending = useValue(api.isReadPreferencePending);
  const hasReplicaSet = useValue(api.hasReplicaSet);
  const readPreference = useValue(api.readPreference);
  const editorMode = useValue(api.editorMode);
  const favoriteId = useValue(api.favoriteId);
  const hasCode = useValue(api.hasCode);
  const isSavingFavorite = useValue(api.isSavingFavorite);
  const isSyncingFavorite = useValue(api.isSyncingFavorite);
  const isRemovingFavorite = useValue(api.isRemovingFavorite);
  const toolbarVisible = useValue(api.toolbarVisible);
  const showExecuteDivider = useValue(api.showExecuteDivider);
  const showBuilderFavoritesDivider = useValue(api.showBuilderFavoritesDivider);

  return useMemo<QueryToolbarController>(
    () => ({
      toolbarRef,
      hideLabels,
      hideDropdownIcons,
      hideDateHelper,
      dateHelperApi,
      hideSelectors,

      isExecuting,
      isExplaining,
      isStopPending,
      isExecuteDisabled,
      isExplainDisabled,
      runLabel,
      runTitle,
      ...(explainTitle ? { explainTitle } : {}),
      explainMenu,
      onExecute: () => {
        void api.onExecute();
      },
      onStop: () => api.onStop(),
      onExplain: () => {
        void api.onExplain();
      },

      connectionOptions,
      databaseOptions,
      replicaOptions,
      onConnectionChange: (id: string) => api.onConnectionChange(id),
      onDatabaseChange: (name: string) => api.onDatabaseChange(name),
      onReadPreferenceChange: (pref: string) => api.onReadPreferenceChange(pref),
      isTargetChangePending,
      targetLockReason,
      isReadPreferencePending,
      hasReplicaSet,
      readPreference,

      editorMode,
      onEditorModeSelect: (mode) => api.onEditorModeSelect(mode),

      favoriteId,
      hasCode,
      onSaveFavorite: () => {
        void api.onSaveFavorite();
      },
      onUpdateFavorite: () => {
        void api.onUpdateFavorite();
      },
      onRemoveFavorite: () => {
        void api.onRemoveFavorite();
      },
      isSavingFavorite,
      isSyncingFavorite,
      isRemovingFavorite,

      toolbarVisible,
      showExecuteDivider,
      showBuilderFavoritesDivider
    }),
    [
      api,
      toolbarRef,
      hideLabels,
      hideDropdownIcons,
      hideDateHelper,
      dateHelperApi,
      hideSelectors,
      isExecuting,
      isExplaining,
      isStopPending,
      isExecuteDisabled,
      isExplainDisabled,
      runLabel,
      runTitle,
      explainTitle,
      explainMenu,
      connectionOptions,
      databaseOptions,
      replicaOptions,
      isTargetChangePending,
      targetLockReason,
      isReadPreferencePending,
      hasReplicaSet,
      readPreference,
      editorMode,
      favoriteId,
      hasCode,
      isSavingFavorite,
      isSyncingFavorite,
      isRemovingFavorite,
      toolbarVisible,
      showExecuteDivider,
      showBuilderFavoritesDivider
    ]
  );
}
