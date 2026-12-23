/**
 * A Redis console's toolbar: MongoDB's `QueryToolbarView` over the console's toolbar model, as a
 * SQL draft's is.
 * The tab panel and a detached window mount it above the view through `SURFACE_TOOLBARS`. Run,
 * Stop, the profile alone and the cached databases; no favorites, Explain, date helper, schema or
 * read preference. A key browser, an unreadable tab and a console still loading show none.
 */
import { useValue } from '@kontsedal/olas-react';
import { QueryToolbarView } from '@renderer/features/mongodbQuery/queryToolbar/queryToolbar.view';
import type { QueryToolbarController } from '@renderer/features/mongodbQuery/queryToolbar/queryToolbar.view.types';
import type { RedisConsoleApi } from '@renderer/features/redis/console/redisConsole.controller';
import type { RedisTabApi } from '@renderer/features/redis/redisTab.controller';
import { useContainerWidth } from '@renderer/hooks/useContainerWidth';
import { useTabMember } from '@renderer/hooks/useTabMember';
import { useLayoutEffect, useMemo } from 'react';

const NOTHING: never[] = [];
const noop = () => {};

export function RedisConsoleToolbar({
  tabId,
  className = ''
}: {
  tabId: string;
  className?: string;
}) {
  const api = useTabMember<RedisTabApi>(tabId);
  if (api === null) return null;
  return <RedisConsoleToolbarGate api={api} className={className} />;
}

function RedisConsoleToolbarGate({ api, className }: { api: RedisTabApi; className: string }) {
  const console = useValue(api.console);
  if (!console) return null;
  return <RedisConsoleToolbarBound api={console} className={className} />;
}

/** Split out so the hooks below are never called conditionally. */
function RedisConsoleToolbarBound({ api, className }: { api: RedisConsoleApi; className: string }) {
  const { toolbar } = api;
  const { width, containerRef: toolbarRef } = useContainerWidth();
  useLayoutEffect(() => {
    toolbar.setToolbarWidth(width);
  }, [toolbar, width]);

  const hideLabels = useValue(toolbar.hideLabels);
  const hideDropdownIcons = useValue(toolbar.hideDropdownIcons);
  const hideSelectors = useValue(toolbar.hideSelectors);
  const toolbarVisible = useValue(toolbar.toolbarVisible);
  const showExecuteDivider = useValue(toolbar.showExecuteDivider);
  const isExecuting = useValue(toolbar.isExecuting);
  const isStopPending = useValue(toolbar.isStopPending);
  const stopLabel = useValue(toolbar.stopLabel);
  const isExecuteDisabled = useValue(toolbar.isExecuteDisabled);
  const runTitle = useValue(toolbar.runTitle);
  const runLabel = useValue(toolbar.runLabel);
  const connectionOptions = useValue(toolbar.connectionOptions);
  const databaseOptions = useValue(toolbar.databaseOptions);
  const connectionId = useValue(api.connectionId);
  const database = useValue(api.database);
  // The favorite controls, as the SQL draft's toolbar shows them.
  const favoriteId = useValue(toolbar.favoriteId);
  const hasCode = useValue(toolbar.hasCode);
  const isSavingFavorite = useValue(toolbar.isSavingFavorite);
  const isSyncingFavorite = useValue(toolbar.isSyncingFavorite);
  const isRemovingFavorite = useValue(toolbar.isRemovingFavorite);

  const controller = useMemo<QueryToolbarController>(
    () => ({
      toolbarRef,
      hideLabels,
      hideDropdownIcons,
      hideDateHelper: true,
      dateHelperApi: null,
      hideSelectors,
      isExecuting,
      isExplaining: false,
      isStopPending,
      stopLabel,
      isExecuteDisabled,
      isExplainDisabled: true,
      onExecute: () => void api.run(),
      onStop: () => api.stop(),
      onExplain: noop,
      runTitle,
      runLabel,
      explainTitle: '',
      connectionOptions,
      databaseOptions,
      replicaOptions: NOTHING,
      // A console does not move to another connection.
      onConnectionChange: noop,
      onDatabaseChange: (name: string) => api.setDatabase(name),
      onReadPreferenceChange: noop,
      isTargetChangePending: false,
      targetLockReason: undefined,
      isReadPreferencePending: false,
      hasReplicaSet: false,
      readPreference: '',
      schemaSelector: undefined,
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
      isExecuting,
      isStopPending,
      stopLabel,
      isExecuteDisabled,
      runTitle,
      runLabel,
      connectionOptions,
      databaseOptions,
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
    <QueryToolbarView
      controller={controller}
      connectionId={connectionId ?? ''}
      dbName={database}
      className={className}
    />
  );
}
