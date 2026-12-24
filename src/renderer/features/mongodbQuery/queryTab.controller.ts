/**
 * The query tab's controller, mounted for the tab's whole life with `tabId` and a pushed
 * `isActive`. `tab.get` is gated on the never-unset `hasBeenActive` latch: a disabled olas
 * subscription detaches and would blank an inactive tab. A builder-to-code switch always goes
 * through `switchToCode`, so the code is formatted.
 */
import {
  type CtrlApi,
  computed,
  createMutation,
  createQuery,
  defineController,
  signal
} from '@kontsedal/olas-core';
import { dbSchemasQuery } from '@renderer/data/queries/connections/connectionTree';
import {
  type ProfileRecord,
  profileMissing,
  profilesQuery
} from '@renderer/data/queries/connections/providerProfiles';
import { databaseMapHintsQuery } from '@renderer/data/queries/databaseMap';
import { tabGetQuery } from '@renderer/data/queries/tab';
import {
  getAutoSchemaAnalysisQuery,
  getSchemaSampleSizeQuery
} from '@renderer/data/queries/uiState';
// Not the `parse/` barrel, which would pull acorn (146 KB) onto the boot path.
import { extractReferencedCollections } from '@renderer/editor/mongodb/parse/extractReferencedCollections';
import type { DbSchema } from '@renderer/editor/mongodb/types';
import { attachWhen } from '@renderer/platform/attachWhen';
import {
  type ResultViewerApi,
  resultViewerController
} from '@renderer/results/resultViewer.controller';
import { createUnsavedToast } from '@renderer/workspace/providers/unsavedToast';
import type { RelationshipHint } from '@shared/databaseMap/databaseMap';
import type { QueryTab, ResultFullscreenMode } from '@shared/types';
import { aggregationBuilderController } from './aggregationBuilder/aggregationBuilder.controller';
import { createModeSwitch } from './queryTab.modeSwitch';
import { schemaStrip } from './queryTab.schema';
import { createSplitSizeSave } from './queryTab.splitSize';
import {
  type QueryToolbarApi,
  queryToolbarController
} from './queryToolbar/queryToolbar.controller';

/** Stable empty default so an unloaded schemas query never churns the derived signal. */
const NO_SCHEMAS: DbSchema[] = [];
const NO_HINTS: readonly RelationshipHint[] = [];

/** The same, for the connection tree. */
const NO_CONNECTIONS: ProfileRecord[] = [];

/** The tab the result viewer reads: the record without the fields the viewer has no use for. */
function resultTabOf(tabId: string, t: QueryTab | null): QueryTab {
  if (!t) {
    return {
      id: tabId,
      type: 'query',
      title: '',
      connectionId: '',
      dbName: '',
      order: 0,
      active: false,
      code: '',
      result: undefined
    } as QueryTab;
  }
  return {
    id: t.id,
    type: t.type,
    title: t.title,
    connectionId: t.connectionId,
    dbName: t.dbName,
    order: t.order,
    active: t.active,
    code: t.code,
    result: t.result,
    viewType: t.viewType,
    pinnedColumns: t.pinnedColumns,
    tableConfig: t.tableConfig,
    treeConfig: t.treeConfig,
    pageSize: t.pageSize
  } as QueryTab;
}

export interface QueryTabControllerProps {
  tabId: string;
  /** Seeds the `hasBeenActive` latch. Required. */
  initialActive: boolean;
}

export const queryTabController = defineController((ctx, props: QueryTabControllerProps) => {
  const { tabId } = props;

  /**
   * Never un-set: a detached subscription blanks the editor. Suspend keeps the latch, so resume
   * re-acquires.
   */
  const hasBeenActive = signal(props.initialActive);
  const tabSub = createQuery(ctx, tabGetQuery, {
    key: (): [string] => [tabId],
    enabled: () => !!tabId && hasBeenActive.value
  });
  /** `tab.get`, narrowed to the query tab or null. */
  const record = computed<QueryTab | null>(() => {
    const d = tabSub.data.value;
    return d?.type === 'query' ? d : null;
  });
  const isLoadingSig = computed(() => tabSub.isLoading.value);
  /** `tabSub.error` — the raw flag; the exposed `isError` ORs in `record === null`. */
  const isErrorRaw = computed(() => tabSub.error.value !== undefined);

  /** Toggles over the mount's life as the user switches tabs (never a construction prop). */
  const isActive = signal(props.initialActive);
  /** Supplies the per-connection overrides of `currentConnection`. */
  const connectionsSub = createQuery(ctx, profilesQuery, { key: () => [] });
  const connections = computed<ProfileRecord[]>(() => connectionsSub.data.value ?? NO_CONNECTIONS);
  // The two auto-schema globals, subscribed directly; the per-tab connection override still wins
  // in `effectiveAutoSchema` / `effectiveSampleSize` below.
  const globalAutoSchemaSub = createQuery(ctx, getAutoSchemaAnalysisQuery, { key: () => [] });
  const globalSampleSizeSub = createQuery(ctx, getSchemaSampleSizeQuery, { key: () => [] });

  /** Seeded from the editor buffer. */
  const editorMode = signal<'code' | 'builder'>(ctx.deps.editorBuffer.getMode(tabId));

  const aggregationBuilder = attachWhen(ctx, aggregationBuilderController, {
    when: () => editorMode.value === 'builder',
    props: () => ({ tabId })
  });
  const resultFullscreen = signal<ResultFullscreenMode | null>(null);
  /** Detected by the editor (db.x() + $lookup.from etc.) and by the builder's onChange. */
  const collectionNames = signal<string[]>([]);

  /** Plain `let`s — nothing renders them, so they stay out of the reactive graph. */
  let editorModeSeeded = false;
  let fullscreenSyncedKey: string | null = null;
  /** Set by `ctx.onDispose`. Read by the schema strip's `analyzeOne` catch (`queryTab.schema.ts`). */
  let disposed = false;

  /**
   * The editor buffer as a trackable signal; the record lags until a run. `null` before a
   * keystroke.
   */
  const liveCode = signal<string | null>(null);

  const code = computed(() => record.value?.code || '');
  const recordId = computed(() => record.value?.id);
  const connectionId = computed(() => record.value?.connectionId);
  const dbName = computed(() => record.value?.dbName);
  /** A draft whose connection was deleted. */
  const noConnection = computed(() => !!record.value && record.value.connectionId === '');
  /**
   * The profile is gone or unregistered: Run is off and the bar offers a connection. False while
   * loading.
   */
  const connectionUnavailable = computed<boolean>(
    () => noConnection.value || profileMissing(connectionsSub.data.value, connectionId.value)
  );
  /** The tab's connection while it exists: the strip reads and analyzes nothing for one gone. */
  const liveConnectionId = computed(() =>
    connectionUnavailable.value ? undefined : connectionId.value
  );
  /**
   * Gated on connection and database; `structuralShare` keeps the array stable for the guard below.
   */
  const dbSchemasSub = createQuery(ctx, dbSchemasQuery, {
    key: () => [connectionId.value ?? '', dbName.value ?? ''] as [string, string],
    enabled: () => !!connectionId.value && !!dbName.value && !connectionUnavailable.value
  });
  const dbSchemas = computed<DbSchema[]>(() => dbSchemasSub.data.value ?? NO_SCHEMAS);
  /** Map relationships that rank `$lookup` suggestions; `NO_HINTS` until they land. */
  const hintsSub = createQuery(ctx, databaseMapHintsQuery, {
    key: () => [connectionId.value ?? '', dbName.value ?? ''] as [string, string],
    enabled: () => !!connectionId.value && !!dbName.value && !connectionUnavailable.value
  });
  const relationshipHints = computed<readonly RelationshipHint[]>(() => {
    const hints = hintsSub.data.value?.relationships;
    return hints && hints.length > 0 ? hints : NO_HINTS;
  });
  const serverFullscreen = computed(() => record.value?.resultFullscreen ?? null);
  const savedSplitSize = computed(() => record.value?.editorSplitSize);
  const isError = computed(() => isErrorRaw.value || record.value === null);

  const currentConnection = computed(() =>
    connections.value.find((conn) => conn.id === connectionId.value)
  );
  // Auto-run on open, for the React-side one-shot. On by default; off until the profile is read,
  // so a tab never runs before its setting is known.
  const autoRunOnOpen = computed(() => {
    const connection = currentConnection.value;
    return connection !== undefined && connection.autoRunOnOpen !== false;
  });
  const effectiveAutoSchema = computed(() => {
    if (globalAutoSchemaSub.data.value === undefined) return undefined; // still loading
    const override = currentConnection.value?.autoSchemaAnalysis;
    if (override === 'on') return true;
    if (override === 'off') return false;
    return globalAutoSchemaSub.data.value;
  });
  const effectiveSampleSize = computed(() => {
    const override = currentConnection.value?.schemaSampleSize;
    if (override !== undefined) return override;
    return globalSampleSizeSub.data.value ?? 50;
  });

  /**
   * The root's save lanes: the code goes out one snapshot at a time, and a closed view does not
   * drop a save. Run awaits the flush, since `tab.execute` reads the stored code.
   */
  const lanes = ctx.deps.commands.saveLanes();
  const settleCodeWrites = (): Promise<void> => lanes.flush(tabId);
  const codeConflict = lanes.codeConflict(tabId);

  // Raw — no toast, no cache effect.
  const setEditorModeMutation = createMutation(ctx, {
    id: 'tab.setEditorMode',
    mutate: (vars: { id: string; editorMode: 'code' | 'builder' }, { signal }) =>
      ctx.deps.trpc.tab.setEditorMode.mutate(vars, { signal })
  });
  const setResultFullscreenMutation = createMutation(ctx, {
    id: 'tab.setResultFullscreen',
    mutate: (vars: { id: string; resultFullscreen: ResultFullscreenMode | null }, { signal }) =>
      ctx.deps.trpc.tab.setResultFullscreen.mutate(vars, { signal })
  });
  const splitSize = createSplitSizeSave(ctx, tabId);
  function onEditorModeChange(mode: 'code' | 'builder'): void {
    editorMode.set(mode);
    ctx.deps.editorBuffer.setMode(tabId, mode);
    setEditorModeMutation.run({ id: tabId, editorMode: mode }).catch(() => {});
  }

  function onCollectionsDetected(names: string[]): void {
    const prev = collectionNames.peek();
    // Dedupe on content.
    if (prev.length === names.length && prev.every((n, i) => n === names[i]!)) return;
    collectionNames.set(names);
  }

  function onCodeChange(newCode: string): void {
    // The editor answers `editorCodeSync` with the text the buffer already holds: the stored text
    // or "Use theirs". That is not an edit, so it is not saved again.
    const edited = ctx.deps.editorBuffer.getCode(tabId) !== newCode;
    ctx.deps.editorBuffer.setCode(tabId, newCode);
    // The buffer is a plain store, so a computed cannot track it. This is the reactive echo the
    // toolbar reads for its "is there code" gate — see `liveCode` on its props.
    liveCode.set(newCode);
    if (edited) lanes.submitCode(tabId, newCode);
    // Detect collections for auto schema analysis (covers both code editor and builder).
    onCollectionsDetected(extractReferencedCollections(newCode));
  }

  function onResultFullscreenChange(mode: ResultFullscreenMode | null): void {
    resultFullscreen.set(mode);
    setResultFullscreenMutation.run({ id: tabId, resultFullscreen: mode ?? null }).catch(() => {});
  }

  const { flushedCode, requestMode } = createModeSwitch(ctx, {
    tabId,
    code,
    editorMode,
    aggregationBuilder,
    onCodeChange,
    onEditorModeChange
  });

  /** The auto-run command; the ref-guarded one-shot kick lives React-side in the bridge. */
  function autoRun(): void {
    // `origin: 'autoRun'`: nobody pressed Run, so the sidecar protects every target, withdraws
    // the network globals and stops at the first command that can change data.
    void ctx.deps.commands.runs().execute(tabId, { origin: 'autoRun' });
  }

  const { schemaBanner } = schemaStrip(ctx, {
    tabId,
    connectionId: liveConnectionId,
    dbName,
    isActive,
    dbSchemas,
    collectionNames,
    effectiveAutoSchema,
    effectiveSampleSize,
    isDisposed: () => disposed
  });

  const resultTabData = computed<QueryTab>(() => resultTabOf(tabId, record.value));

  /** A child, so its view state survives a cross-panel move. */
  const resultViewer: ResultViewerApi = ctx.child(resultViewerController, {
    tab: resultTabData,
    record,
    resultFullscreen,
    onResultFullscreenChange
  });

  /**
   * A child here though it renders in the tab strip; it reads the same `record`, so it never
   * fetches.
   */
  const queryToolbar: QueryToolbarApi = ctx.child(queryToolbarController, {
    tabId,
    record,
    liveCode,
    connectionUnavailable
  });

  /** Copy the tab's query, the text in the editor, to the clipboard. */
  async function copyQuery(): Promise<void> {
    try {
      await ctx.deps.clipboard.writeText(flushedCode());
      ctx.deps.toast.success('Query copied to clipboard');
    } catch {
      ctx.deps.toast.error('Failed to copy to clipboard');
    }
  }

  // Bus listener FIRST so it is registered before any push can fire the seed's emit.
  ctx.on(ctx.deps.events.editorModeSwitch, ({ tabId: id, mode }) => {
    if (id !== tabId) return;
    requestMode(mode as 'code' | 'builder');
  });

  // Seed the buffer from the fetched code. The record replaces the editor text only when the code
  // lane accepts it, so older text never overwrites typing.
  ctx.effect(() => {
    const c = code.value;
    const revision = record.value?.codeRevision ?? 0;
    if (!c) return;
    if (!lanes.acceptsRecord(tabId, revision)) return;
    lanes.observeCode(tabId, revision);
    const current = ctx.deps.editorBuffer.getCode(tabId); // non-reactive snapshot
    ctx.deps.editorBuffer.setCode(tabId, c);
    if (current !== undefined && current !== c) {
      ctx.deps.events.editorCodeSync.emit({ tabId, code: c });
    }
  });

  // A failed code save says why, once per episode; the text stays in the editor, the tab strip
  // marks the tab, and the lane tries it again. The open builder says it instead.
  createUnsavedToast(ctx, {
    tabId,
    text: 'Could not save the query',
    lanes: () => lanes,
    quiet: () => editorMode.value === 'builder'
  }).arm();

  /** "Use mine": save the editor's text over the one another window stored. */
  function keepMyCode(): void {
    lanes.resolveConflict(tabId, 'mine');
  }

  /** "Use theirs": load the stored text into the editor and drop the local one. */
  function keepTheirCode(): void {
    const theirs = lanes.resolveConflict(tabId, 'theirs');
    if (theirs === null) return;
    ctx.deps.editorBuffer.setCode(tabId, theirs);
    liveCode.set(theirs);
    ctx.deps.events.editorCodeSync.emit({ tabId, code: theirs });
    void tabSub.refetch().catch(() => {});
  }

  // Persisted editor mode, seeded once per instance.
  ctx.effect(() => {
    const mode = record.value?.editorMode;
    if (mode && !editorModeSeeded) {
      editorModeSeeded = true;
      editorMode.set(mode);
      ctx.deps.editorBuffer.setMode(tabId, mode);
      ctx.deps.events.editorModeSwitch.emit({ tabId, mode });
    }
  });

  // Result fullscreen, synced once per `${tabId}:${serverFullscreen}` key.
  ctx.effect(() => {
    const sf = serverFullscreen.value;
    const hasRecord = record.value !== null;
    const key = `${tabId}:${sf}`;
    if (fullscreenSyncedKey !== key && hasRecord) {
      resultFullscreen.set(sf);
      fullscreenSyncedKey = key;
    }
  });

  // Tip: first editor open. Reads the narrow `recordId` computed rather than the whole record, so
  // a result arriving must not re-dispatch. The provider dedupes StrictMode repeats.
  ctx.effect(() => {
    if (recordId.value && isActive.value) ctx.deps.tips.show('editor-first-open');
  });

  ctx.onDispose(() => {
    disposed = true;
    splitSize.flush();
  });

  return {
    // Pushed-input setters (the bridge writes these).
    // Latches the once-shown gate on activation and NEVER un-sets it (no-detach).
    setIsActive: (v: boolean) => {
      isActive.set(v);
      if (v) hasBeenActive.set(true);
    },
    // State / computeds the view reads (via the bridge's `use()`).
    /** For the bridge's React-side auto-run kick only — not a view value. */
    autoRunOnOpen,
    isLoading: isLoadingSig,
    isError,
    queryTab: record,
    /** The stored text another window saved, while the code lane waits for a choice. */
    codeConflict,
    /** The tab's profile is gone: the view shows the unavailable bar. */
    connectionUnavailable,
    connectionOptions: queryToolbar.connectionOptions,
    /** The tab has no connection at all, where `connectionUnavailable` also covers a gone one. */
    noConnection,
    /** Point the tab at another connection; the toolbar's change keeps a database of that name. */
    selectConnection: (id: string) => queryToolbar.onConnectionChange(id),
    copyQuery,
    keepMyCode,
    keepTheirCode,
    /** Resolves when the tab's latest text is saved; rejects when it could not be. */
    flushCode: settleCodeWrites,
    code,
    editorMode,
    /** A 0-or-1 child, disposed with its stage drafts when the code editor shows. */
    aggregationBuilder,
    dbSchemas,
    relationshipHints,
    schemaBanner,
    resultFullscreen,
    savedSplitSize,

    resultViewer,
    queryToolbar,

    // Handlers.
    onEditorModeChange,
    onCodeChange,
    onCollectionsDetected,
    onResultFullscreenChange,
    onLayoutChange: splitSize.onLayoutChange,

    // The auto-run command (fired once, ref-guarded, from the bridge).
    autoRun
  };
});

export type QueryTabApi = CtrlApi<typeof queryTabController>;
