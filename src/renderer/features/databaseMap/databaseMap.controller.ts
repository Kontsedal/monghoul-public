/**
 * The Database Map tab's controller: the map of one database and the tab's parts around it.
 *
 * - `tab.get`, behind the once-shown latch: the connection, database and first selection.
 * - `databaseMap.get`, invalidated by the `databaseMap:updated` push for every change from
 *   anywhere, so no write here refetches it.
 * - The parts, each a factory on this controller's `ctx`: what the canvas draws
 *   (`databaseMap.canvas.ts`), the scan (`databaseMap.scanRun.ts`), the decisions about
 *   relationships (`databaseMap.decisions.ts`), the code the map opens (`databaseMap.lookups.ts`),
 *   the findings (`databaseMap.findings.ts`) and the exports (`databaseMap.exports.ts`).
 *
 * The scan belongs to the sidecar: the tab starts, stops and resumes it. It registers one footer
 * operation against this tab's id, so closing the tab stops it, and the checkpoint lets Resume
 * continue.
 */

import {
  type CtrlApi,
  computed,
  createQuery,
  defineController,
  signal
} from '@kontsedal/olas-core';
import { fetchListing } from '@renderer/data/queries/catalog/providerCatalog';
import { profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import { databaseMapQuery } from '@renderer/data/queries/databaseMap';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { tabGetQuery } from '@renderer/data/queries/tab';
import { createActionMenu } from '@renderer/workspace/providers/actionMenu';
import type { DatabaseMapTab } from '@shared/types';
import { createMapCanvas } from './canvas/databaseMap.canvas';
import { createMapExports } from './canvas/databaseMap.exports';
import {
  DATABASE_MAP_ACTION_REGISTRY,
  exportMenuSections,
  type MapActionTarget
} from './databaseMap.actions';
import { createMapDecisions } from './databaseMap.decisions';
import type {
  DatabaseMapPhase,
  DatabaseMapView,
  MapSelection,
  MapViewport
} from './databaseMap.types';
import { createMapFindings } from './findings/databaseMap.findings';
import { createMapLookups } from './findings/databaseMap.lookups';
import type { FieldsMode, ShowFilter } from './mapModel';
import { createMapScanRun } from './scan/databaseMap.scanRun';

export interface DatabaseMapControllerProps {
  tabId: string;
  /** `isActive` as of the first render, for the once-shown latch. Both roots pass it. */
  initialActive: boolean;
}

export const databaseMapController = defineController((ctx, props: DatabaseMapControllerProps) => {
  const { tabId } = props;

  const hasBeenActive = signal(props.initialActive);
  const tabSub = createQuery(ctx, tabGetQuery, {
    key: (): [string] => [tabId],
    enabled: () => !!tabId && hasBeenActive.value
  });
  const tab = computed<DatabaseMapTab | undefined>(() => {
    const d = tabSub.data.value;
    return d?.type === 'database-map' ? d : undefined;
  });
  const connectionId = computed(() => tab.value?.connectionId ?? '');
  const dbName = computed(() => tab.value?.dbName ?? '');

  const mapSub = createQuery(ctx, databaseMapQuery, {
    key: (): [string, string] => [connectionId.value, dbName.value],
    enabled: () => !!connectionId.value && !!dbName.value
  });
  const map = computed(() => mapSub.data.value);
  const scan = computed(() => map.value?.scan ?? null);
  const scanning = computed(() => scan.value?.status === 'running');
  const target = () => ({ connectionId: connectionId.value, dbName: dbName.value });

  const canvas = createMapCanvas(ctx, { map });

  // The collection "Show on Database Map" asked for, once, when the tab first has its data.
  let seeded = false;
  ctx.effect(() => {
    const t = tab.value;
    if (seeded || !t) return;
    seeded = true;
    if (t.selectedCollection) canvas.locateCollection(t.selectedCollection);
  });

  ctx.on(ctx.deps.events.databaseMapFocus, (request) => {
    if (request.tabId !== tabId) return;
    canvas.answerFocus(request);
  });

  const scanRun = createMapScanRun(ctx, {
    map,
    readFailed: computed(() => mapSub.error.value !== undefined),
    target,
    tabId
  });

  const connectionsSub = createQuery(ctx, profilesQuery, {
    key: () => [],
    enabled: () => hasBeenActive.value
  });
  const connectionName = computed(
    () =>
      connectionsSub.data.value?.find((c) => c.id === connectionId.value)?.name ??
      connectionId.value
  );

  const findings = createMapFindings(ctx, { map, connectionId, dbName, connectionName, target });
  const decisions = createMapDecisions(ctx, { map, moveSelection: canvas.moveSelection, target });
  const lookups = createMapLookups(ctx, {
    map,
    connectionId,
    relationshipById: decisions.relationshipById,
    target
  });
  const exports = createMapExports(ctx, {
    map,
    canvas,
    connectionId,
    dbName,
    connectionName,
    hiddenFindingCount: findings.hiddenFindingCount
  });

  const phase = computed<DatabaseMapPhase>(() => {
    const m = map.value;
    if (!m) return mapSub.error.value !== undefined ? 'error' : 'loading';
    const s = m.scan;
    if (s?.status === 'running') return 'ready';
    if (s?.status === 'failed' && m.relationships.length === 0) return 'failed';
    if (!s && m.relationships.length === 0) return 'first-run';
    if (m.collections.length === 0 && s?.status === 'finished') return 'empty';
    return 'ready';
  });

  // A database opened from the palette may have no collections in the tree's cache yet, and the
  // first-run screen counts them. The scan lists them itself; this is only for the count. A
  // collections refresh of a database the cache does not hold lists it too.
  let syncedOnce = false;
  ctx.effect(() => {
    const m = map.value;
    if (syncedOnce || !m || m.scan || m.collections.length > 0) return;
    syncedOnce = true;
    const listed = { connectionId: connectionId.value, dbName: dbName.value };
    void fetchListing(ctx.deps.trpc, listed.connectionId, listed.dbName, { refresh: true })
      .then(() =>
        bindFor(ctx.deps.trpc, databaseMapQuery).invalidate(listed.connectionId, listed.dbName)
      )
      .catch(() => {});
  });

  // The tab strip's spinner while a scan runs is not this controller's: the strip reads the scan's
  // own operation from the operations feed (`useTabPanelController.tsx`), because this controller
  // is suspended whenever the tab is not the active one.

  /** The scan state the map's action rules read, at the click. */
  function actionTarget(): MapActionTarget {
    const current = scan.peek();
    return {
      scanning: scanning.peek(),
      resumable: current?.status === 'stopped' && current.remaining > 0,
      optionsReady: scanRun.scanOptionsReady.peek()
    };
  }

  /**
   * Scan, Resume, Stop, Delete Map and the exports, as registered actions.
   * Each button and menu row dispatches its ID, and the dispatch checks the rule at the click.
   */
  const actionMenu = createActionMenu({
    registry: DATABASE_MAP_ACTION_REGISTRY,
    handlers: {
      'mongodb.databaseMap.scan': () => void scanRun.runScan({}),
      'mongodb.databaseMap.resume': () => void scanRun.runScan({ resume: true }),
      'mongodb.databaseMap.stop': scanRun.stopScan,
      'mongodb.databaseMap.delete': exports.openDeleteMap,
      'mongodb.databaseMap.exportImage': exports.openExportImage,
      'mongodb.databaseMap.exportMermaid': () => void exports.saveTextExport('mermaid'),
      'mongodb.databaseMap.copyMermaid': exports.copyMermaid,
      'mongodb.databaseMap.exportMarkdown': () => void exports.saveTextExport('markdown'),
      'mongodb.databaseMap.exportReferences': () => void exports.saveTextExport('json')
    },
    kindOf: () => 'map',
    toast: ctx.deps.toast
  });
  const runAction = (id: string): boolean => actionMenu.dispatch(id, actionTarget());
  /** The Export menu's rows, rebuilt when the scan state changes. */
  const exportMenu = computed(() => {
    void scanning.value;
    void scan.value;
    return exportMenuSections(actionMenu, actionTarget());
  });

  return {
    tab,
    /** Latches the once-shown gate; the bridge pushes it when `isActive` turns true. */
    setActive(active: boolean) {
      if (active) hasBeenActive.set(true);
    },
    connectionId,
    dbName,
    map,
    scan,
    scanning,
    phase,
    /** Before the first answer, and never over a map already on screen. */
    isLoading: computed(() => mapSub.isLoading.value && !map.value),
    errorMessage: computed(() => {
      const err = mapSub.error.value;
      return err instanceof Error ? err.message : undefined;
    }),

    view: canvas.view,
    fieldsMode: canvas.fieldsMode,
    show: canvas.show,
    shown: canvas.shown,
    dismissedCount: canvas.dismissedCount,
    possibleCount: canvas.possibleCount,
    boxes: canvas.boxes,
    layout: canvas.layout,
    viewport: canvas.viewport,
    locate: canvas.locate,
    focus: canvas.focus,
    hops: canvas.hops,
    rail: canvas.rail,
    railFilter: canvas.railFilter,
    selection: canvas.selection,
    selectedRelationship: canvas.selectedRelationship,
    selectedCollection: canvas.selectedCollection,
    undo: decisions.undo,
    scanOptions: scanRun.scanOptions,
    scanOptionsReady: scanRun.scanOptionsReady,
    /** The error box's Retry: reads the map again. */
    retryMap: () => void mapSub.refetch().catch(() => {}),

    setView: (next: DatabaseMapView) => canvas.view.set(next),
    setFieldsMode: (next: FieldsMode) => canvas.fieldsMode.set(next),
    setShow: (next: ShowFilter) => canvas.show.set(next),
    setViewport: (next: MapViewport | null) => canvas.viewport.set(next),
    setHops: (next: 1 | 2) => canvas.hops.set(next),
    setFocus: canvas.setFocus,
    locateCollection: canvas.locateCollection,
    setRailFilter: (next: string) => canvas.railFilter.set(next),
    setScanOptions: scanRun.setScanOptions,
    select: (next: MapSelection) => canvas.selection.set(next),
    toggleExpanded: canvas.toggleExpanded,

    startScan: () => void runAction('mongodb.databaseMap.scan'),
    resumeScan: () => void runAction('mongodb.databaseMap.resume'),
    scanCollection: (collection: string, sampleSize?: number) =>
      void scanRun.runScan({ only: [collection], ...(sampleSize ? { sampleSize } : {}) }),
    stopScan: () => void runAction('mongodb.databaseMap.stop'),

    confirm: decisions.confirm,
    clearVerdict: decisions.clearVerdict,
    dismiss: decisions.dismiss,
    undoDismiss: decisions.undoDismiss,
    removeRelationship: decisions.removeRelationship,
    openAddRelationship: decisions.openAddRelationship,

    copyLookup: lookups.copyLookup,
    openLookupInQueryTab: lookups.openLookupInQueryTab,
    queryCollection: lookups.queryCollection,
    /** The Logs window's AI activity, where the call that added an assistant's edge is listed. */
    openAiActivity() {
      ctx.deps.modals.openRegistry('ai-activity', {});
    },
    openSchema(collection: string) {
      ctx.deps.modals.openRegistry('analyze-schema', { ...target(), collectionName: collection });
    },
    // The Export menu and Delete Map dispatch their registered actions.
    exportMenu,
    runAction,
    saveMermaid: () => void runAction('mongodb.databaseMap.exportMermaid'),
    saveDataDictionary: () => void runAction('mongodb.databaseMap.exportMarkdown'),
    saveReferencesJson: () => void runAction('mongodb.databaseMap.exportReferences'),
    copyMermaid: () => void runAction('mongodb.databaseMap.copyMermaid'),
    openExportImage: () => void runAction('mongodb.databaseMap.exportImage'),
    openDeleteMap: () => void runAction('mongodb.databaseMap.delete'),

    ...findings,

    copyError() {
      const error = scan.peek()?.error;
      if (!error) return;
      void ctx.deps.clipboard
        .writeText(error.command ? `${error.command}: ${error.message}` : error.message)
        .catch(() => {});
    }
  };
});

export type DatabaseMapApi = CtrlApi<typeof databaseMapController>;
