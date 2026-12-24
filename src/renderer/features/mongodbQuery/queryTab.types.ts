import type { DbSchema } from '@renderer/editor/mongodb/types';
import type { ElementRefCallback } from '@renderer/platform/viewTypes';
import type { ResultViewerApi } from '@renderer/results/resultViewer.controller';
import type { RelationshipHint } from '@shared/databaseMap/databaseMap';
import type { QueryTab, ResultFullscreenMode } from '@shared/types';
import type { AggregationBuilderApi } from './aggregationBuilder/aggregationBuilder.controller';

/**
 * The editor's schema strip. Four states, one per list, and a background run shows none of
 * them: it only reaches `failures` when it fails.
 */
export type SchemaBannerState = {
  show: boolean;
  /** Collections a run the user asked for is analyzing now. */
  running: string[];
  elapsedSeconds: number;
  /** Referenced collections with no stored schema. */
  missing: string[];
  /** Why the last background run on a missing collection failed, by collection. */
  failures: Record<string, string>;
  /** Stored schemas that may be out of date. Listed only while auto analysis is off. */
  stale: { name: string; reason: 'written' | 'grown' | 'old' }[];
  /** Referenced collections with no documents to analyze. */
  empty: string[];
  onAnalyze: (names: readonly string[]) => void;
  onOpenSchema: (name: string) => void;
  onDismiss: (names: readonly string[]) => void;
  onCancel: () => void;
};

export type QueryTabController = {
  isLoading: boolean;
  isError: boolean;
  queryTab: QueryTab | null;
  code: string;
  editorMode: 'code' | 'builder';
  /**
   * The aggregation builder's controller, owned by `queryTabController`. `null` exactly when the
   * code editor is showing instead.
   */
  aggregationBuilderApi: AggregationBuilderApi | null;
  onEditorModeChange: (mode: 'code' | 'builder') => void;
  onCodeChange: (code: string) => void;
  /** Copy the tab's query (the unavailable view of a newer build's tab). */
  onCopyQuery: () => void;
  onCollectionsDetected: (names: string[]) => void;
  dbSchemas: DbSchema[];
  /** The Database Map's relationships of this database, for the editor's `$lookup` order. */
  relationshipHints: readonly RelationshipHint[];
  schemaBanner: SchemaBannerState;
  resultFullscreen: ResultFullscreenMode | null;
  isResultSmall: boolean;
  /**
   * Narrower than any arrangement can serve, so the view shows a summary instead of its contents.
   * Distinct from `isResultSmall`, which is the compact tier above it.
   */
  isTooNarrowForContent: boolean;
  executorRef: ElementRefCallback<HTMLDivElement>;
  overlayEl: HTMLDivElement | null;
  overlayRef: ElementRefCallback<HTMLDivElement>;
  savedSplitSize: number | undefined;
  onLayoutChange: (layout: Record<string, number>) => void;
  /**
   * The ResultViewer child controller. `QueryTab.view` ATTACHES the ResultViewer VIEW to this by
   * identity — the child's controller state (result view, focused cell, scroll, pageSize,
   * preview-drawer) survives a cross-panel move. The record and `onResultFullscreenChange` reach
   * the child as handed-down signals, so they are not in this contract.
   */
  resultViewer: ResultViewerApi;
};
