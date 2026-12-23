/**
 * Unwraps `redisBrowserController`'s signals into the plain object the key browser's view draws.
 * The dependency list is a completeness requirement: the view takes
 * one object, so a value read with `useValue` and missing from it freezes what it drives.
 */
import { useValue } from '@kontsedal/olas-react';
import type { RedisBrowserApi } from '@renderer/features/redis/browser/redisBrowser.controller';
import { useMemo } from 'react';

export function useRedisBrowserBridge(api: RedisBrowserApi) {
  const pattern = useValue(api.pattern);
  const typeFilter = useValue(api.typeFilter);
  const patternError = useValue(api.patternError);
  const typeError = useValue(api.typeError);
  const scan = useValue(api.scan);
  const items = useValue(api.items);
  const listMode = useValue(api.listMode);
  const separator = useValue(api.separator);
  const openGroups = useValue(api.openGroups);
  const facts = useValue(api.facts);
  const inspector = useValue(api.inspector);
  const inspectorCanLoadMore = useValue(api.inspectorCanLoadMore);
  const readCount = useValue(api.readCount);
  const moreCount = useValue(api.moreCount);
  const inspectorString = useValue(api.inspectorString);
  const inspectorTab = useValue(api.inspectorTab);
  const inspectorJson = useValue(api.inspectorJson);
  const editRefusal = useValue(api.editRefusal);
  const write = useValue(api.write);
  const readOnly = useValue(api.readOnly);
  const filterText = useValue(api.filterText);
  const goToError = useValue(api.goToError);
  const pinIds = useValue(api.keyActions.pinIds);
  const keyForm = useValue(api.keyRequests.form);
  const line = useValue(api.line);
  const cursorId = useValue(api.cursorId);
  // The selection of the bulk actions: the selected keys the list shows.
  const selectedKeys = useValue(api.selection.shown);
  const selectedIds = useValue(api.selection.shownIds);
  const color = useValue(api.color);
  const profileName = useValue(api.profileName);
  const missing = useValue(api.missing);
  return useMemo(
    () => ({
      database: api.database,
      connectionId: api.connectionId,
      inspector,
      inspectorCanLoadMore,
      // The band hides a success line once a later read starts.
      readCount,
      // A Load more keeps an Apply's added-part note.
      moreCount,
      inspectorString,
      inspectorTab,
      readOnly,
      filterText,
      goToError,
      pinIds,
      line,
      keyActions: api.keyActions,
      loadedCount: scan.keys.length,
      pattern,
      typeFilter,
      patternError,
      typeError,
      scanning: scan.phase !== 'idle',
      stopping: scan.phase === 'stopping',
      items,
      listMode,
      separator,
      openGroups,
      factOf: (base64: string) => facts.get(base64),
      cursorId,
      selectedKeys,
      selectedIds,
      selection: api.selection,
      selectKey: api.selectKey,
      color,
      profileName,
      missing,
      setPattern: api.setPattern,
      setTypeFilter: api.setTypeFilter,
      exportKeys: api.exportKeys,
      startScan: api.startScan,
      stop: api.stop,
      runLine: api.runLine,
      textOf: api.textOf,
      moveCursor: api.moveCursor,
      setCursor: api.setCursor,
      setListMode: api.setListMode,
      setSeparator: api.setSeparator,
      toggleGroup: api.toggleGroup,
      showKeys: api.showKeys,
      refreshFacts: api.refreshFacts,
      select: api.select,
      goToKey: api.goToKey,
      setFilter: api.setFilter,
      refreshInspector: api.refreshInspector,
      closeInspector: api.closeInspector,
      loadMoreInspector: api.loadMoreInspector,
      stopInspector: api.stopInspector,
      setInspectorTab: api.setInspectorTab,
      inspectorTable: api.inspectorTable,
      inspectorGroups: api.inspectorGroups,
      inspectorConsumers: api.inspectorConsumers,
      inspectorJson,
      readInspectorPath: api.readInspectorPath,
      // The inspector's draft: its views read its signals themselves.
      edit: api.edit,
      // The direct writes of Stage edits off: the band's Undo and the form's word.
      direct: api.direct,
      editRefusal,
      // The open edit form and the row menu's edits: the views read its signals.
      rowEdit: api.rowEdit,
      // The key actions: their views read the signals themselves.
      keyWrites: api.keyWrites,
      // Set TTL, Rename and Delete from the key list, and the head's form they ask for.
      keyRequests: api.keyRequests,
      // The bulk actions: their bar reads the signals itself.
      bulk: api.bulk,
      keyForm,
      write,
      // The inspector is a side panel: its trees draw the small layout. A table measures
      // its own width, so its pager offers the page size when it is wide.
      inspectorSmall: true
    }),
    [
      api,
      pattern,
      typeFilter,
      patternError,
      typeError,
      scan,
      items,
      listMode,
      separator,
      openGroups,
      facts,
      inspector,
      inspectorCanLoadMore,
      readCount,
      moreCount,
      inspectorString,
      inspectorTab,
      inspectorJson,
      editRefusal,
      keyForm,
      write,
      readOnly,
      filterText,
      goToError,
      pinIds,
      line,
      cursorId,
      selectedKeys,
      selectedIds,
      color,
      profileName,
      missing
    ]
  );
}

export type RedisBrowserBridge = ReturnType<typeof useRedisBrowserBridge>;
