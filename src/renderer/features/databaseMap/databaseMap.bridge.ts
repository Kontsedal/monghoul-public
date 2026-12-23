/**
 * Unwraps `databaseMapController`'s signals into the plain `DatabaseMapController` the view
 * renders, and owns the two things that are React's: the activation push and the width.
 *
 * `isActive` is pushed in a `useLayoutEffect`, the rule every tab bridge follows: a passive
 * effect could paint one frame with the `tab.get` subscription still detached.
 *
 * **The dependency list is a completeness requirement.** The view is `memo()`-wrapped and gets
 * one object, so a value read with `use()` and missing from the list freezes whatever it drives.
 */
import { useValue } from '@kontsedal/olas-react';
import type { DatabaseMapApi } from '@renderer/features/databaseMap/databaseMap.controller';
import type { DatabaseMapController } from '@renderer/features/databaseMap/databaseMap.types';
import {
  fitToolbar,
  MAP_FLOOR,
  type ToolbarFit
} from '@renderer/features/databaseMap/databaseMap.widths';
import { useContainerWidth } from '@renderer/hooks/useContainerWidth';
import { useLayoutEffect, useMemo } from 'react';

export type DatabaseMapBridge = DatabaseMapController & {
  containerRef: React.RefCallback<HTMLDivElement>;
  /** Below `MAP_FLOOR` the tab shows the list and not the map. */
  isNarrow: boolean;
  toolbarFit: ToolbarFit;
};

export function useDatabaseMapBridge(
  api: DatabaseMapApi,
  { isActive }: { isActive?: boolean }
): DatabaseMapBridge {
  useLayoutEffect(() => {
    api.setActive(isActive ?? false);
  }, [api, isActive]);

  const connectionId = useValue(api.connectionId);
  const dbName = useValue(api.dbName);
  const phase = useValue(api.phase);
  const errorMessage = useValue(api.errorMessage);
  const map = useValue(api.map);
  const scan = useValue(api.scan);
  const scanning = useValue(api.scanning);
  const view = useValue(api.view);
  const fieldsMode = useValue(api.fieldsMode);
  const show = useValue(api.show);
  const shown = useValue(api.shown);
  const dismissedCount = useValue(api.dismissedCount);
  const possibleCount = useValue(api.possibleCount);
  const boxes = useValue(api.boxes);
  const layout = useValue(api.layout);
  const viewport = useValue(api.viewport);
  const locate = useValue(api.locate);
  const focus = useValue(api.focus);
  const hops = useValue(api.hops);
  const rail = useValue(api.rail);
  const railFilter = useValue(api.railFilter);
  const selection = useValue(api.selection);
  const selectedRelationship = useValue(api.selectedRelationship);
  const selectedCollection = useValue(api.selectedCollection);
  const undo = useValue(api.undo);
  const scanOptions = useValue(api.scanOptions);
  const scanReady = useValue(api.scanOptionsReady);
  const findings = useValue(api.findings);
  const findingCount = useValue(api.findingCount);
  const hiddenFindingCount = useValue(api.hiddenFindingCount);
  const findingKinds = useValue(api.findingKinds);
  const findingKind = useValue(api.findingKind);
  const showHidden = useValue(api.showHidden);
  const history = useValue(api.history);
  const exportMenu = useValue(api.exportMenu);

  const { isSmall: isNarrow, width, containerRef } = useContainerWidth(MAP_FLOOR);
  const { showStatus, showLabels, showSettingsText } = fitToolbar(width);

  return useMemo(
    () => ({
      connectionId,
      dbName,
      phase,
      errorMessage,
      map,
      scan,
      scanning,
      view,
      setView: api.setView,
      fieldsMode,
      setFieldsMode: api.setFieldsMode,
      show,
      setShow: api.setShow,
      shown,
      dismissedCount,
      possibleCount,
      boxes,
      layout,
      toggleExpanded: api.toggleExpanded,
      viewport,
      setViewport: api.setViewport,
      locate,
      locateCollection: api.locateCollection,
      focus,
      setFocus: api.setFocus,
      hops,
      setHops: api.setHops,
      rail,
      railFilter,
      setRailFilter: api.setRailFilter,
      selection,
      select: api.select,
      selectedRelationship,
      selectedCollection,
      scanOptions,
      scanReady,
      retryMap: api.retryMap,
      setScanOptions: api.setScanOptions,
      startScan: api.startScan,
      resumeScan: api.resumeScan,
      stopScan: api.stopScan,
      scanCollection: api.scanCollection,
      confirm: api.confirm,
      dismiss: api.dismiss,
      clearVerdict: api.clearVerdict,
      removeRelationship: api.removeRelationship,
      undo,
      undoDismiss: api.undoDismiss,
      openAddRelationship: api.openAddRelationship,
      copyLookup: api.copyLookup,
      openLookupInQueryTab: api.openLookupInQueryTab,
      queryCollection: api.queryCollection,
      openSchema: api.openSchema,
      openAiActivity: api.openAiActivity,
      copyError: api.copyError,
      findings,
      findingCount,
      hiddenFindingCount,
      findingKinds,
      findingKind,
      setFindingKind: api.setFindingKind,
      showHidden,
      setShowHidden: api.setShowHidden,
      history,
      setBaseline: api.setBaseline,
      hideFinding: api.hideFinding,
      unhideFinding: api.unhideFinding,
      runFindingAction: api.runFindingAction,
      exportMenu,
      saveMermaid: api.saveMermaid,
      copyMermaid: api.copyMermaid,
      saveDataDictionary: api.saveDataDictionary,
      saveReferencesJson: api.saveReferencesJson,
      openExportImage: api.openExportImage,
      openDeleteMap: api.openDeleteMap,
      containerRef,
      isNarrow,
      toolbarFit: { showStatus, showLabels, showSettingsText }
    }),
    [
      api,
      connectionId,
      dbName,
      phase,
      errorMessage,
      map,
      scan,
      scanning,
      view,
      fieldsMode,
      show,
      shown,
      dismissedCount,
      possibleCount,
      boxes,
      layout,
      viewport,
      locate,
      focus,
      hops,
      rail,
      railFilter,
      selection,
      selectedRelationship,
      selectedCollection,
      undo,
      scanOptions,
      scanReady,
      findings,
      findingCount,
      hiddenFindingCount,
      findingKinds,
      findingKind,
      showHidden,
      history,
      exportMenu,
      containerRef,
      isNarrow,
      showStatus,
      showLabels,
      showSettingsText
    ]
  );
}
