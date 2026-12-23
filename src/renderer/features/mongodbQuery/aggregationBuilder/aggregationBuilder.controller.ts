/**
 * The aggregation builder's controller. It owns the collection name and the pipeline; the rest of
 * the code is `keptCode`, written back around every edit. Nothing writes before the seed settles.
 */

import {
  type CtrlApi,
  computed,
  createQuery,
  debounced,
  defineController,
  signal
} from '@kontsedal/olas-core';
import {
  type ProfileRecord,
  profileMissing,
  profilesQuery
} from '@renderer/data/queries/connections/providerProfiles';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { tabGetQuery } from '@renderer/data/queries/tab';
import type { DbSchema } from '@renderer/editor/mongodb/types';
import { checkWriteProtection } from '@renderer/utils/writeProtection';
import { createUnsavedToast } from '@renderer/workspace/providers/unsavedToast';
import type { BuilderStage } from '@shared/types';
import { createCodePanel } from './aggregationBuilder.codePanel';
import { createStagePreviewRunner } from './aggregationBuilder.previewRunner';
import { createSchemaFields } from './aggregationBuilder.schemaFields';
import { applySeed } from './aggregationBuilder.seed';
import { createAggregationBuilderStageActions } from './aggregationBuilder.stageActions';
import type { PreviewResult } from './aggregationBuilder.types';
import type { KeptCode, PipelineStage } from './codegen/pipelineCodegen';
import { generatePipelineCode, stageOffsetInCode } from './codegen/pipelineCodegen';
import { getStageDefinition } from './stageDefinitions';

const CODE_SYNC_DEBOUNCE_MS = 300;
const BUILDER_PERSIST_DEBOUNCE_MS = 1000;
export interface AggregationBuilderControllerProps {
  tabId: string;
}

export const aggregationBuilderController = defineController(
  (ctx, props: AggregationBuilderControllerProps) => {
    const { tabId } = props;

    // Pushed inputs: the bridge writes these.
    const code = signal('');
    const dbSchemas = signal<DbSchema[]>([]);
    const defaultCollection = signal<string | undefined>(undefined);
    const connectionId = signal('');
    const dbName = signal('');
    const initialBuilderStages = signal<BuilderStage[] | undefined>(undefined);
    const initialBuilderCollectionName = signal<string | undefined>(undefined);

    /** Tracks the pushed `connectionId`, so a target change re-derives it. */
    const connectionsSub = createQuery(ctx, profilesQuery, { key: () => [] });
    const currentConnection = computed<ProfileRecord | undefined>(() =>
      connectionsSub.data.value?.find((c) => c.id === connectionId.value)
    );
    /** Empty when the profile is gone, so previews send nothing. */
    const liveConnectionId = computed(() =>
      profileMissing(connectionsSub.data.value, connectionId.value) ? '' : connectionId.value
    );
    /** Command signals. `onChange` closes over QueryTab render state — its identity WILL change
     *  while mounted, so the bridge re-pushes it. */
    const onChangeCmd = signal<(code: string) => void>(() => {});

    const collectionName = signal('');
    const stages = signal<PipelineStage[]>([]);
    // Plain signals written by `runToStage`, not `createCache`: they keep many stages' results
    // and an error per stage.
    const previewResults = signal<Record<string, PreviewResult>>({});
    const previewLoadingId = signal<string | null>(null);
    const autoPreview = signal(false);
    const sampleLimit = signal(true);
    const stageSearch = signal('');
    /** The code around the pipeline, which the seed reads from the tab's code (`KeptCode`). */
    const keptCode = signal<KeptCode | undefined>(undefined);
    /** Code the seed could not read as a pipeline; the first edit replaces it. */
    const unreadableCode = signal<string | null>(null);

    /** What the collection's schema offers the stages (`aggregationBuilder.schemaFields.ts`). */
    const schemaFields = createSchemaFields(ctx, { collectionName, stages, dbSchemas });

    const generatedCode = computed(() =>
      generatePipelineCode(collectionName.value || 'collection', stages.value, keptCode.value)
    );
    const stageIds = computed(() => stages.value.map((s) => s.id));
    const enabledCount = computed(() => stages.value.filter((s) => s.enabled).length);

    const matchingStageIds = computed(() => {
      const q = stageSearch.value.trim().toLowerCase();
      if (!q) return null;
      return new Set(
        stages.value
          .filter((s) => {
            const def = getStageDefinition(s.operator);
            return (
              s.operator.toLowerCase().includes(q) ||
              def?.description.toLowerCase().includes(q) ||
              s.body.toLowerCase().includes(q)
            );
          })
          .map((s) => s.id)
      );
    });

    const hasDestructiveStages = computed(() =>
      stages.value.some((s) => s.enabled && (s.operator === '$out' || s.operator === '$merge'))
    );

    const isWriteProtected = computed(() => {
      const conn = currentConnection.value;
      if (!conn) return false;
      const genCode = generatePipelineCode(collectionName.value || 'collection', stages.value);
      return checkWriteProtection(conn.writeProtection, dbName.value, genCode).length > 0;
    });

    const serverVersion = computed(() => currentConnection.value?.serverVersion ?? undefined);

    /** The root's save lane, so the dispose flush still lands. */
    const lanes = ctx.deps.commands.saveLanes();
    const persist = (state: ReturnType<typeof builderState>) =>
      lanes.submitBuilder(tabId, {
        builderStages: state.builderStages,
        builderCollectionName: state.builderCollectionName
      });
    // A failed save of the pipeline or of its code says why, once per episode. The query
    // tab stays quiet while the builder is open, so one failed edit gives one toast.
    createUnsavedToast(ctx, {
      tabId,
      text: 'Could not save the pipeline',
      lanes: () => lanes
    }).arm();

    // Per-stage preview execution lives in `aggregationBuilder.previewRunner.ts`.
    const { runToStage, isPreviewRunning, stopPreview, openStageInNewTab } =
      createStagePreviewRunner(ctx, {
        tabId,
        collectionName,
        connectionId: liveConnectionId,
        dbName,
        stages,
        sampleLimit,
        previewResults,
        previewLoadingId,
        isWriteProtected,
        currentConnection,
        keptCode
      });

    /** Pipeline edits and undo (`aggregationBuilder.stageActions.ts`), a closed system. */
    const {
      historyCount,
      undo,
      redo,
      handleAddStage,
      handleAddStageAt,
      handleUpdateStage,
      handleRemoveStage,
      handleDuplicateStage,
      handleMoveStage,
      handleDragEnd,
      handleCollapseAll,
      handleExpandAll,
      handleEnableAll,
      handleDisableAll,
      handleClearAll,
      onApplyTemplate
    } = createAggregationBuilderStageActions(ctx, {
      stages,
      previewResults,
      autoPreview,
      runToStage
    });

    /** The two gates the toolbar reads; they sit below the stack that feeds them. */
    const canUndo = computed(() => historyCount.value.undo > 0);
    const canRedo = computed(() => historyCount.value.redo > 0);

    /** The panel with the generated code (`aggregationBuilder.codePanel.ts`). */
    const { disposeFormatDebounce, ...codePanel } = createCodePanel(ctx, generatedCode);

    // A one-shot latch, set before the async parse with every input `.peek()`ed, so a `dbSchemas`
    // that lands later never re-seeds.
    let seeded = false;
    /** Every write waits for the seed, or the empty start would become `aggregate([])`. */
    let seedSettled = false;
    /** The seeded code; the sync writes only once the pipeline moves away from it. */
    let lastSyncedCode: string | null = null;
    /** The saved revision, so neither persist nor dispose writes it again. */
    let lastPersistedRevision: unknown = null;
    async function seed(): Promise<void> {
      if (seeded) return;
      seeded = true;
      const before = stateRevision.peek();
      let restoredSaved = false;
      // Whatever arm it takes, and wherever it returns from, what the seed produced is not an
      // edit — so the sync has nothing to write until the user moves the pipeline off it.
      try {
        // Read up front: the seed uses the values present at its first run.
        restoredSaved = await applySeed(
          {
            savedStages: initialBuilderStages.peek(),
            savedCollectionName: initialBuilderCollectionName.peek(),
            defaultCollection: defaultCollection.peek(),
            code: code.peek(),
            dbSchemas: dbSchemas.peek()
          },
          { collectionName, stages, keptCode, unreadableCode }
        );
      } finally {
        lastSyncedCode = generatedCode.peek();
        // The saved stages, restored as they were, are saved already. Every other arm that moved
        // the stages owes one persist: the parse arm's write lets the next mount skip the parse.
        lastPersistedRevision = restoredSaved ? stateRevision.peek() : before;
        seedSettled = true;
      }
    }

    /** A new tuple on any change, so collapse or enable changes fire both timers. */
    const stateRevision = computed(() => [collectionName.value, stages.value] as const);
    const debouncedSync = debounced(stateRevision, CODE_SYNC_DEBOUNCE_MS);
    const debouncedPersist = debounced(stateRevision, BUILDER_PERSIST_DEBOUNCE_MS);
    /** Flush both debounces now, before a switch to code and on dispose. */
    function flush(): void {
      if (seedSettled) {
        const next = generatedCode.peek();
        if (next !== lastSyncedCode) {
          lastSyncedCode = next;
          unreadableCode.set(null);
          // The tab's own handler, still alive on a mode switch. On a tab close it may be
          // tearing down too, and a failed write there has nothing left to lose.
          try {
            onChangeCmd.peek()(next);
          } catch {}
        }
        if (stateRevision.peek() !== lastPersistedRevision) {
          const state = builderState();
          writeRecordBuilderState(state);
          lastPersistedRevision = stateRevision.peek();
          persist(state);
        }
      }
    }
    // Flush, not cancel: a switch to the code editor disposes this controller, and cancelling
    // would lose the last edit.
    ctx.onDispose(() => {
      flush();
      debouncedSync.dispose();
      debouncedPersist.dispose();
      // Display only, so nothing is owed.
      disposeFormatDebounce();
    });

    /** The persist payload: the stages as they are now, `collapsed` included. */
    function builderState() {
      return {
        id: tabId,
        builderStages: stages.peek().map((s) => ({
          id: s.id,
          operator: s.operator,
          body: s.body,
          enabled: s.enabled,
          collapsed: s.collapsed
        })),
        builderCollectionName: collectionName.peek() || ''
      };
    }

    /** Keep the cached record in step, since `tab.setBuilderState` broadcasts nothing. */
    function writeRecordBuilderState(state: ReturnType<typeof builderState>): void {
      // Only over a record that is there. `write` creates an absent entry, and a closed tab's
      // dispose flush would leave an empty one that stops the next reader fetching.
      if (bindFor(ctx.deps.trpc, tabGetQuery).peek(tabId) === undefined) return;
      bindFor(ctx.deps.trpc, tabGetQuery).write(tabId, (tab) =>
        tab?.type === 'query'
          ? {
              ...tab,
              builderStages: state.builderStages,
              builderCollectionName: state.builderCollectionName
            }
          : tab
      );
    }

    ctx.effect(() => {
      void debouncedSync.value; // track the debounced emit; read code untracked below
      if (!seedSettled) return;
      const next = generatedCode.peek();
      // Only a pipeline that has MOVED is written back — see `lastSyncedCode`. A revision that
      // regenerates the same code (a `collapsed` toggle, or the seed itself) is not an edit,
      // and the record's own persist below still runs for it.
      if (next === lastSyncedCode) return;
      lastSyncedCode = next;
      // The code the notice named is gone now, so the notice goes with it.
      unreadableCode.set(null);
      onChangeCmd.peek()(next);
    });

    ctx.effect(() => {
      void debouncedPersist.value;
      if (!seedSettled) return;
      // The saved stages the seed restored, or a revision the flush wrote already.
      if (stateRevision.peek() === lastPersistedRevision) return;
      lastPersistedRevision = stateRevision.peek();
      const state = builderState();
      writeRecordBuilderState(state);
      persist(state);
    });

    /** Leave for the code editor as the toolbar does, opening at the stage when given. */
    function onEditAsCode(stageId?: string): void {
      const enabled = stages.peek().filter((s) => s.enabled);
      const at = stageId === undefined ? -1 : enabled.findIndex((s) => s.id === stageId);
      if (at !== -1) {
        ctx.deps.editorBuffer.requestRevealOnMount(tabId, (text) => stageOffsetInCode(text, at));
      }
      ctx.deps.events.editorModeSwitch.emit({ tabId, mode: 'code' });
    }

    // StrictMode fires this twice; `TipProvider` shows one.
    ctx.deps.tips.show('aggregation-builder');

    return {
      // Pushed input (view reads it) + input setters used by the bridge.
      dbSchemas,
      setCode: (v: string) => code.set(v),
      setDbSchemas: (v: DbSchema[]) => dbSchemas.set(v),
      setDefaultCollection: (v: string | undefined) => defaultCollection.set(v),
      setConnectionId: (v: string) => connectionId.set(v),
      setDbName: (v: string) => dbName.set(v),
      setInitialBuilderStages: (v: BuilderStage[] | undefined) => initialBuilderStages.set(v),
      setInitialBuilderCollectionName: (v: string | undefined) =>
        initialBuilderCollectionName.set(v),
      setOnChange: (fn: (code: string) => void) => onChangeCmd.set(fn),
      seed,

      // Collection
      collectionName,
      onCollectionChange: (name: string) => collectionName.set(name),

      stages,
      stageIds,
      enabledCount,
      onAddStage: handleAddStage,
      onAddStageAt: handleAddStageAt,
      onUpdateStage: handleUpdateStage,
      onRemoveStage: handleRemoveStage,
      onDuplicateStage: handleDuplicateStage,
      onMoveStage: handleMoveStage,
      onDragEnd: handleDragEnd,

      // Bulk
      onCollapseAll: handleCollapseAll,
      onExpandAll: handleExpandAll,
      onEnableAll: handleEnableAll,
      onDisableAll: handleDisableAll,
      onClearAll: handleClearAll,

      // Undo/redo
      canUndo,
      canRedo,
      undo,
      redo,

      // Schema/fields
      ...schemaFields,

      // Preview
      previewResults,
      previewLoadingId,
      isPreviewRunning,
      runToStage,
      stopPreview,
      openStageInNewTab,
      autoPreview,
      onAutoPreviewToggle: () => autoPreview.update((v) => !v),
      sampleLimit,
      onSampleLimitToggle: () => sampleLimit.update((v) => !v),

      // Code panel
      ...codePanel,
      generatedCode,
      unreadableCode,

      // Stage search
      stageSearch,
      onStageSearchChange: (value: string) => stageSearch.set(value),
      matchingStageIds,

      // Write protection
      isWriteProtected,
      hasDestructiveStages,
      serverVersion,

      // Actions
      flush,
      onEditAsCode,
      onApplyTemplate
    };
  }
);

export type AggregationBuilderApi = CtrlApi<typeof aggregationBuilderController>;
