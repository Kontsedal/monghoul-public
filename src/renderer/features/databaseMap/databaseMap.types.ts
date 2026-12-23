import type { ActionMenuSection } from '@renderer/workspace/providers/actionMenu';
import type {
  DatabaseMap,
  DatabaseMapCollection,
  DatabaseMapFinding,
  DatabaseMapHistory,
  DatabaseMapRelationship,
  DatabaseMapScan,
  FindingKind,
  ScanOptions
} from '@shared/databaseMap/databaseMap';
import type { MapLayout } from './canvas/mapLayout';
import type { FieldsMode, MapBox, RailEntry, ShowFilter } from './mapModel';

export type DatabaseMapView = 'map' | 'collections' | 'findings';

export type MapSelection =
  { kind: 'collection'; name: string } | { kind: 'relationship'; id: string } | null;

/**
 * What the tab body is showing, decided once so the view has one switch:
 * - `loading`: the first read is in flight.
 * - `error`: the read failed, and there is nothing to show.
 * - `first-run`: never scanned and nothing added, so the scan settings.
 * - `failed`: the last scan could not start, and nothing is known.
 * - `empty`: a scan found no collections.
 * - `ready`: a map, a scan in progress, or both.
 */
export type DatabaseMapPhase = 'loading' | 'error' | 'first-run' | 'failed' | 'empty' | 'ready';

/** The map's camera: the pan in screen pixels and the zoom, as React Flow reports them. */
export type MapViewport = { x: number; y: number; zoom: number };

/** A request to bring one collection into view. `seq` makes a repeat of the same name move. */
export type LocateRequest = { name: string; seq: number };

/** The one relationship Undo can bring back: the last one dismissed from this tab. */
export type UndoDismiss = { id: string; label: string; source: string };

/** The plain values the view renders, as `databaseMap.bridge.ts` unwraps them. */
export interface DatabaseMapController {
  connectionId: string;
  dbName: string;
  phase: DatabaseMapPhase;
  errorMessage: string | undefined;
  map: DatabaseMap | undefined;
  scan: DatabaseMapScan | null;
  scanning: boolean;

  view: DatabaseMapView;
  setView: (view: DatabaseMapView) => void;
  fieldsMode: FieldsMode;
  setFieldsMode: (mode: FieldsMode) => void;
  show: ShowFilter;
  setShow: (show: ShowFilter) => void;
  /** Relationships for the Show choice, and how many are dismissed (the Show menu says it). */
  shown: DatabaseMapRelationship[];
  dismissedCount: number;
  possibleCount: number;

  boxes: MapBox[];
  layout: MapLayout | null;
  toggleExpanded: (collection: string) => void;
  /** Where the user left the camera; `null` while the canvas still fits the map by itself. */
  viewport: MapViewport | null;
  setViewport: (viewport: MapViewport | null) => void;
  locate: LocateRequest | null;
  /** Select a collection and bring it into view: the rail, "Show on Database Map". */
  locateCollection: (collection: string) => void;

  /** The collection the map is narrowed to, with its neighbours `hops` out, or null. */
  focus: string | null;
  setFocus: (collection: string | null) => void;
  hops: 1 | 2;
  setHops: (hops: 1 | 2) => void;

  rail: { connected: RailEntry[]; notConnected: RailEntry[] };
  railFilter: string;
  setRailFilter: (filter: string) => void;

  selection: MapSelection;
  select: (selection: MapSelection) => void;
  selectedRelationship: DatabaseMapRelationship | null;
  selectedCollection: DatabaseMapCollection | null;

  scanOptions: ScanOptions;
  /**
   * The tab holds the last scan's options, or the map read failed. Scan and Resume
   * are off until then, so a first click does not send the defaults.
   */
  scanReady: boolean;
  /** The error box's Retry: reads the map again. */
  retryMap: () => void;
  setScanOptions: (options: ScanOptions) => void;
  startScan: () => void;
  resumeScan: () => void;
  stopScan: () => void;
  scanCollection: (collection: string, sampleSize?: number) => void;

  confirm: (id: string) => void;
  dismiss: (id: string) => void;
  clearVerdict: (id: string) => void;
  removeRelationship: (id: string) => void;
  undo: UndoDismiss | null;
  undoDismiss: () => void;
  openAddRelationship: (source?: { collection: string; path: string }) => void;

  copyLookup: (id: string) => void;
  openLookupInQueryTab: (id: string) => void;
  queryCollection: (collection: string) => void;
  openSchema: (collection: string) => void;
  openAiActivity: () => void;
  copyError: () => void;

  /** The findings the Kind filter and "Show hidden" leave. */
  findings: DatabaseMapFinding[];
  /** Findings not hidden, for the view switch's count. */
  findingCount: number;
  hiddenFindingCount: number;
  findingKinds: FindingKind[];
  findingKind: FindingKind | 'all';
  setFindingKind: (kind: FindingKind | 'all') => void;
  showHidden: boolean;
  setShowHidden: (show: boolean) => void;
  /** The scan snapshots and the scan the "Newly seen" group compares with. */
  history: DatabaseMapHistory | undefined;
  setBaseline: (scanId: string | null) => void;
  hideFinding: (id: string) => void;
  unhideFinding: (id: string) => void;
  runFindingAction: (finding: DatabaseMapFinding) => void;

  /** The Export menu's rows, built from the map's registered actions. */
  exportMenu: readonly ActionMenuSection[];
  /** The Export menu. */
  saveMermaid: () => void;
  copyMermaid: () => void;
  saveDataDictionary: () => void;
  saveReferencesJson: () => void;
  openExportImage: () => void;

  /** Delete Map: the scans, their history and the references, from "Last scan". */
  openDeleteMap: () => void;
}
