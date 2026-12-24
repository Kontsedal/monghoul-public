/**
 * A PostgreSQL draft's toolbar: MongoDB's `QueryToolbarView` over
 * the draft's toolbar model (`providerQuery.toolbar.ts`). The tab panel and a detached window mount
 * it above the view through `SURFACE_TOOLBARS`, as they mount a query tab's.
 *
 * The parts a draft does not have are off: the read preference, the date helper and the
 * aggregation builder. The favorite controls are MongoDB's. A draft
 * that is loading or unavailable shows no toolbar, as a query tab a newer version saved shows
 * none; one whose connection is gone keeps it, to move. While the tab's Manual-commit transaction
 * is open, its band sits under the toolbar.
 */
import { useValue } from '@kontsedal/olas-react';
import { QueryToolbarView } from '@renderer/features/mongodbQuery/queryToolbar/queryToolbar.view';
import type { QueryToolbarController } from '@renderer/features/mongodbQuery/queryToolbar/queryToolbar.view.types';
import type { ProviderQueryApi } from '@renderer/features/sqlQuery/providerQuery.controller';
import { SEARCH_PATH } from '@renderer/features/sqlQuery/toolbar/providerQuery.toolbar';
import { useContainerWidth } from '@renderer/hooks/useContainerWidth';
import { useTabMember } from '@renderer/hooks/useTabMember';
import { sqlClientAdapterOf } from '@renderer/workspace/providers/sql/sqlClientAdapters';
import { EXPLAIN_MENU_TEXT } from '@renderer/workspace/providers/sql/sqlExplainMenu';
import type { SqlExplainRequest } from '@shared/providers/sql/sqlExplain';
import { lazy, Suspense, useLayoutEffect, useMemo } from 'react';

const NOTHING: never[] = [];

/** The band of an open transaction loads when one opens, off the boot path. */
const TransactionBand = lazy(() =>
  import('./transactionBand').then((module) => ({ default: module.TransactionBand }))
);
const noop = () => {};

export function ProviderQueryToolbar({
  tabId,
  className = ''
}: {
  tabId: string;
  className?: string;
}) {
  const api = useTabMember<ProviderQueryApi>(tabId);
  if (api === null) return null;
  return <ProviderQueryToolbarGate api={api} className={className} />;
}

function ProviderQueryToolbarGate({
  api,
  className
}: {
  api: ProviderQueryApi;
  className: string;
}) {
  const record = useValue(api.record);
  // A draft whose connection is gone keeps its toolbar: the move is how it gets one.
  if (!record || record.unavailable) return null;
  return <ProviderQueryToolbarBound api={api} className={className} />;
}

/** Split out so the hooks below are never called conditionally. */
function ProviderQueryToolbarBound({
  api,
  className
}: {
  api: ProviderQueryApi;
  className: string;
}) {
  const { toolbar } = api;
  const { width, containerRef: toolbarRef } = useContainerWidth();
  useLayoutEffect(() => {
    toolbar.setToolbarWidth(width);
  }, [toolbar, width]);

  const hideLabels = useValue(toolbar.hideLabels);
  const hideDropdownIcons = useValue(toolbar.hideDropdownIcons);
  const hideSelectors = useValue(toolbar.hideSelectors);
  // MongoDB's date helper in the draft engine's words.
  const hideDateHelper = useValue(toolbar.hideDateHelper);
  const dateHelperApi = useValue(toolbar.dateHelper);
  const toolbarVisible = useValue(toolbar.toolbarVisible);
  const showExecuteDivider = useValue(toolbar.showExecuteDivider);
  const isExecuting = useValue(toolbar.isExecuting);
  const isStopPending = useValue(toolbar.isStopPending);
  const stopLabel = useValue(toolbar.stopLabel);
  const isExecuteDisabled = useValue(toolbar.isExecuteDisabled);
  const isExplainDisabled = useValue(toolbar.isExplainDisabled);
  const runTitle = useValue(toolbar.runTitle);
  const runLabel = useValue(toolbar.runLabel);
  const targetLockReason = useValue(toolbar.targetLockReason);
  const connectionOptions = useValue(toolbar.connectionOptions);
  const databaseOptions = useValue(toolbar.databaseOptions);
  const schemaOptions = useValue(toolbar.schemaOptions);
  const schemaValue = useValue(toolbar.schemaValue);
  const hasSchemas = useValue(toolbar.hasSchemas);
  const favoriteId = useValue(toolbar.favoriteId);
  const hasCode = useValue(toolbar.hasCode);
  const isSavingFavorite = useValue(toolbar.isSavingFavorite);
  const isSyncingFavorite = useValue(toolbar.isSyncingFavorite);
  const isRemovingFavorite = useValue(toolbar.isRemovingFavorite);
  const hasRunMenu = useValue(toolbar.hasRunMenu);
  const explainSections = useValue(toolbar.explainMenu);
  const explainTitle = useValue(toolbar.explainTitle);
  const providerId = useValue(api.record)?.providerId;
  const onError = useValue(api.script.onError);
  const sessionAvailable = useValue(api.session.available);
  const sessionOpen = useValue(api.session.open);
  const manualCommit = useValue(api.session.manual);
  const connectionId = useValue(api.connectionId);
  const database = useValue(api.request)?.database ?? '';

  const controller = useMemo<QueryToolbarController>(
    () => ({
      toolbarRef,
      hideLabels,
      hideDropdownIcons,
      hideDateHelper,
      dateHelperApi,
      hideSelectors,
      isExecuting,
      isExplaining: false,
      isStopPending,
      stopLabel,
      isExecuteDisabled,
      isExplainDisabled,
      onExecute: () => api.run(),
      onStop: () => api.stop(),
      onExplain: () => api.explain(),
      runTitle,
      runLabel,
      explainTitle,
      // Run's menu: Run all, its On error choice and the commit mode.
      ...(hasRunMenu
        ? {
            runMenu: {
              runAllDisabled: isExplainDisabled,
              onRunAll: () => void api.script.run(),
              onError,
              onErrorChange: (next: 'stop' | 'continue') => api.script.setOnError(next),
              ...(sessionAvailable
                ? {
                    commit: {
                      manual: manualCommit,
                      onChange: (manual: boolean) => api.session.setManual(manual),
                      open: sessionOpen
                    }
                  }
                : {})
            }
          }
        : {}),
      // Explain's menu: the mode and the options, or ClickHouse's kinds.
      ...(explainSections
        ? {
            explainMenu: {
              sections: explainSections,
              onOpen: () => toolbar.openExplainMenu(),
              onPick: (next: SqlExplainRequest) => toolbar.chooseExplain(next),
              label:
                sqlClientAdapterOf(providerId)?.explainOptions === 'clickhouse'
                  ? EXPLAIN_MENU_TEXT.chevronClickhouse
                  : EXPLAIN_MENU_TEXT.chevron
            }
          }
        : {}),
      connectionOptions,
      databaseOptions,
      replicaOptions: NOTHING,
      onConnectionChange: (id: string) => api.setConnection(id),
      onDatabaseChange: (name: string) => api.setDatabase(name),
      onReadPreferenceChange: noop,
      isTargetChangePending: false,
      targetLockReason,
      isReadPreferencePending: false,
      hasReplicaSet: false,
      readPreference: '',
      // An engine with no schema level, such as ClickHouse, has no schema picker.
      schemaSelector: hasSchemas
        ? {
            options: schemaOptions,
            value: schemaValue,
            onChange: (value: string) => api.setSchema(value === SEARCH_PATH ? null : value)
          }
        : undefined,
      editorMode: 'code',
      onEditorModeSelect: noop,
      favoriteId,
      hasCode,
      onSaveFavorite: () => void toolbar.onSaveFavorite(),
      onUpdateFavorite: () => void toolbar.onUpdateFavorite(),
      onRemoveFavorite: () => void toolbar.onRemoveFavorite(),
      isSavingFavorite,
      isSyncingFavorite,
      isRemovingFavorite,
      toolbarVisible,
      showExecuteDivider,
      showBuilderFavoritesDivider: false
    }),
    [
      api,
      toolbarRef,
      hideLabels,
      hideDropdownIcons,
      hideSelectors,
      hideDateHelper,
      dateHelperApi,
      isExecuting,
      isStopPending,
      stopLabel,
      isExecuteDisabled,
      isExplainDisabled,
      hasRunMenu,
      explainSections,
      providerId,
      explainTitle,
      onError,
      sessionAvailable,
      sessionOpen,
      manualCommit,
      runTitle,
      runLabel,
      targetLockReason,
      connectionOptions,
      databaseOptions,
      schemaOptions,
      schemaValue,
      hasSchemas,
      toolbarVisible,
      showExecuteDivider,
      toolbar,
      favoriteId,
      hasCode,
      isSavingFavorite,
      isSyncingFavorite,
      isRemovingFavorite
    ]
  );
  return (
    <>
      <QueryToolbarView
        controller={controller}
        connectionId={connectionId ?? ''}
        dbName={database}
        className={className}
      />
      {sessionOpen && (
        <Suspense fallback={null}>
          <TransactionBand session={api.session} running={isExecuting} />
        </Suspense>
      )}
    </>
  );
}
