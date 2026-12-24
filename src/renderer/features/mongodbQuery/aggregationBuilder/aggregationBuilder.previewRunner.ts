/**
 * The aggregation builder's STAGE PREVIEWS — the run of the pipeline down to one stage, and the
 * bookkeeping that keeps each stored answer true to the pipeline on screen.
 *
 * A sibling module of the controller (`.wiki/guides/client-architecture.md`): the
 * factory runs inside `defineController`, so its mutation and effect register against the same
 * `ctx`. The freshness rules themselves are pure and live in `aggregationBuilder.preview.ts`.
 */
import type { Ctx, ReadSignal, Signal } from '@kontsedal/olas-core';
import { computed, createMutation } from '@kontsedal/olas-core';
import { operationsMap } from '@renderer/data/operationsFeed';
import type { ProfileRecord } from '@renderer/data/queries/connections/providerProfiles';
import { addQueryTab } from '@renderer/data/writes/tabs';
import { blockRunUnderReview } from '@renderer/features/aiActivity/reviewedTabs';
import { writeConfirmationDigest } from '@shared/writeConfirmation';
import { previewArrival } from './aggregationBuilder.preview';
import type { PreviewResult } from './aggregationBuilder.types';
import type { KeptCode, PipelineStage } from './codegen/pipelineCodegen';
import { generatePipelineCode } from './codegen/pipelineCodegen';
import { findNamedEarlierStage } from './stageError';

/** The injected `$limit: 20` preview safety cap. */
const PREVIEW_SAMPLE_LIMIT = 20;

export interface StagePreviewRunnerCollaborators {
  /** Constant for the controller's life, and what lets closing the tab cancel a preview. */
  tabId: string;
  collectionName: ReadSignal<string>;
  connectionId: ReadSignal<string>;
  dbName: ReadSignal<string>;
  stages: ReadSignal<PipelineStage[]>;
  /** The output cap toggle. */
  sampleLimit: ReadSignal<boolean>;
  previewResults: Signal<Record<string, PreviewResult>>;
  previewLoadingId: Signal<string | null>;
  isWriteProtected: ReadSignal<boolean>;
  currentConnection: ReadSignal<ProfileRecord | undefined>;
  /** The code around the pipeline; Open in new tab keeps its options after the array. */
  keptCode: ReadSignal<KeptCode | undefined>;
}

export function createStagePreviewRunner(ctx: Ctx, collaborators: StagePreviewRunnerCollaborators) {
  const {
    tabId,
    collectionName,
    connectionId,
    dbName,
    stages,
    sampleLimit,
    previewResults,
    previewLoadingId,
    isWriteProtected,
    currentConnection,
    keptCode
  } = collaborators;

  // Both mutations are raw, with no toast: a preview's rejection is stored on its stage.
  const executePreviewMutation = createMutation(ctx, {
    id: 'tab.executePreview',
    // `tabId` is added here rather than at the call site: it is constant for the controller's
    // life, and it is what lets closing the tab cancel a stage preview that is still running
    // (`OperationsModel.stopByTabId`).
    mutate: (
      vars: {
        connectionId: string;
        dbName: string;
        code: string;
        noLimit: boolean;
        /** The digest of the pipeline the user confirmed. */
        confirmedWrite?: { digest: string };
      },
      { signal }
    ) => ctx.deps.trpc.tab.executePreview.mutate({ ...vars, tabId }, { signal })
  });

  const isPreviewRunning = computed(() => executePreviewMutation.isPending.value);

  /** The footer's Cancel, as a mutation. Raw: a failed stop leaves the preview running, as it was. */
  const cancelTaskMutation = createMutation(ctx, {
    id: 'operations.cancelTask',
    mutate: (vars: { operationId: string }, { signal }) =>
      ctx.deps.trpc.operations.cancelTask.mutate(vars, { signal })
  });

  /**
   * Stops the running preview from its row, the same way the footer's Cancel does. The sidecar
   * registers a preview as an operation of kind `preview` on this tab, and the operations feed
   * names it; the procedure takes no operation id, so the feed is how the row finds it. The answer
   * then comes back as a cancelled preview, which the row says in the warning tone.
   */
  function stopPreview(): void {
    if (previewLoadingId.peek() === null) return;
    for (const { info } of operationsMap.peek().values()) {
      if (info.tabId === tabId && info.kind === 'preview' && info.status === 'running') {
        void cancelTaskMutation.run({ operationId: info.id }).catch(() => {});
      }
    }
  }

  /**
   * The latest request per target stage. A response whose number is not the latest was
   * overtaken by a newer run of the same stage, so it is not stored.
   */
  let previewRequestSeq = 0;
  const latestPreviewRequest = new Map<string, number>();

  /**
   * A preview belongs to one collection, database and connection. A change to any of them
   * leaves every stored result describing documents the pipeline no longer reads.
   */
  ctx.effect(() => {
    void collectionName.value;
    void connectionId.value;
    void dbName.value;
    if (Object.keys(previewResults.peek()).length > 0) previewResults.set({});
  });

  async function runToStage(stageIndex: number): Promise<void> {
    const rawName = collectionName.peek();
    const name = rawName || 'collection';
    const currentStages = stages.peek();
    const targetStage = currentStages[stageIndex];
    const connId = connectionId.peek();
    const db = dbName.peek();
    if (!targetStage || !connId || !db) return;
    // A preview evaluates the pipeline, and a `$out` in it writes. While an assistant's query
    // waits for review, the tab runs nothing but Approve & Run.
    if (blockRunUnderReview(ctx.deps, tabId)) return;
    /** The prefix this request is for, checked again when the answer comes back. */
    const requested = currentStages.slice(0, stageIndex + 1);
    const requestSeq = ++previewRequestSeq;
    latestPreviewRequest.set(targetStage.id, requestSeq);

    const enabledUpTo: PipelineStage[] = [];
    for (let i = 0; i <= stageIndex; i++) {
      if (currentStages[i]!.enabled) enabledUpTo.push(currentStages[i]!);
    }

    // Carried to the sidecar as the digest of what the confirm showed, which the sidecar checks
    // against the code it runs. The confirm lives in the renderer, so it cannot be the
    // only gate on a destructive preview: the server cannot see the click.
    let confirmedDestructive = false;
    if (isWriteProtected.peek() && currentConnection.peek()) {
      const hasDestructive = enabledUpTo.some(
        (s) => s.operator === '$out' || s.operator === '$merge'
      );
      if (hasDestructive) {
        const destructiveOps = enabledUpTo
          .filter((s) => s.operator === '$out' || s.operator === '$merge')
          .map((s) => s.operator);
        const confirmed = await ctx.deps.confirm.ask({
          title: 'Write-Protected Connection',
          message: 'This pipeline writes to protected scope. Run the preview anyway?',
          confirmLabel: 'Run Anyway',
          cancelLabel: 'Cancel',
          variant: 'danger',
          // Drawn by `ConfirmProvider` as a labelled strip, not written into the sentence.
          protection: {
            connectionName: currentConnection.peek()!.name,
            dbName: dbName.peek(),
            collectionName: collectionName.peek() || undefined,
            operations: destructiveOps
          }
        });
        if (!confirmed) return;
        confirmedDestructive = true;
      }
    }

    let previewStages = enabledUpTo;
    if (sampleLimit.peek()) {
      const lastOp = enabledUpTo[enabledUpTo.length - 1]?.operator;
      if (lastOp !== '$limit' && lastOp !== '$count' && lastOp !== '$out' && lastOp !== '$merge') {
        previewStages = [
          ...enabledUpTo,
          {
            id: '__preview_limit__',
            operator: '$limit',
            body: String(PREVIEW_SAMPLE_LIMIT),
            enabled: true,
            collapsed: false
          }
        ];
      }
    }

    const capApplied = previewStages !== enabledUpTo;
    const partialCode = generatePipelineCode(name, previewStages);
    previewLoadingId.set(targetStage.id);

    /** The earlier stage a failure message names, for the error box to point at. */
    const namedStage = (error: string | undefined) => {
      const index = findNamedEarlierStage(error, requested);
      return index === null ? undefined : { index, operator: requested[index]!.operator };
    };

    /**
     * Whether the answer still describes the pipeline on screen. A slow preview that lands after
     * an edit above its stage, or after a collection change, must not show the old pipeline's
     * documents as current.
     */
    const stillCurrent = (): boolean =>
      latestPreviewRequest.get(targetStage.id) === requestSeq &&
      collectionName.peek() === rawName &&
      connectionId.peek() === connId &&
      dbName.peek() === db &&
      previewArrival(requested, stages.peek()) === 'keep';

    const confirmedWrite = confirmedDestructive
      ? {
          digest: await writeConfirmationDigest({
            connectionId: connId,
            configRevision: currentConnection.peek()?.configRevision ?? 1,
            database: db,
            code: partialCode
          })
        }
      : undefined;
    const startTime = ctx.deps.now();
    try {
      const result = await executePreviewMutation.run({
        connectionId: connId,
        dbName: db,
        code: partialCode,
        noLimit: !sampleLimit.peek(),
        ...(confirmedWrite ? { confirmedWrite } : {})
      });
      const executionTimeMs = ctx.deps.now() - startTime;
      if (!stillCurrent()) return;
      const data = Array.isArray(result.result)
        ? result.result
        : result.result != null
          ? [result.result]
          : [];
      previewResults.update((prev) => ({
        ...prev,
        [targetStage.id]: {
          success: result.success,
          data,
          error: result.error,
          executionTimeMs,
          forBody: targetStage.body,
          // Either cut can shorten the output: the `$limit` added here, or the sidecar's own cap
          // on how many documents a preview reads, which `hasMore` reports.
          capped:
            result.success &&
            (result.hasMore === true || (capApplied && data.length >= PREVIEW_SAMPLE_LIMIT)),
          namedStage: result.success ? undefined : namedStage(result.error)
        }
      }));
    } catch (error) {
      if (!stillCurrent()) return;
      previewResults.update((prev) => ({
        ...prev,
        [targetStage.id]: {
          success: false,
          error: (error as Error)?.message || 'Failed to execute preview',
          forBody: targetStage.body,
          namedStage: namedStage((error as Error)?.message)
        }
      }));
    } finally {
      // Only the latest request for this stage owns the spinner. An overtaken one finishing
      // late must not clear the spinner of the run that replaced it.
      if (latestPreviewRequest.get(targetStage.id) === requestSeq) {
        latestPreviewRequest.delete(targetStage.id);
        if (previewLoadingId.peek() === targetStage.id) previewLoadingId.set(null);
      }
    }
  }

  /**
   * Open the pipeline down to a stage in a new query tab: the enabled stages up to and
   * including it, on the builder's connection, database and collection, beside this tab, with the
   * options after the array (`allowDiskUse`, `collation`) that the tab's own run takes. The new
   * tab does not run. The user reads it and presses Run, and write protection applies there as to
   * any query. A stage's output therefore needs no result slot of its own in this tab.
   *
   * A prefix with an enabled `$out` or `$merge` opens nothing: such a stage writes, and a stage
   * output is a read. The title names the last enabled stage, which is where the code
   * ends.
   */
  async function openStageInNewTab(stageIndex: number): Promise<void> {
    const current = stages.peek();
    const connId = connectionId.peek();
    const db = dbName.peek();
    if (!current[stageIndex] || !connId || !db) return;
    const prefix = current.slice(0, stageIndex + 1);
    const enabled = prefix.filter((s) => s.enabled);
    const last = enabled.at(-1);
    if (!last) return;
    if (enabled.some((s) => s.operator === '$out' || s.operator === '$merge')) return;
    const name = collectionName.peek() || 'collection';
    const options = keptCode.peek()?.afterArray ?? '';
    // `addQueryTab` toasts a failure, and nothing waits on the tab here.
    await addQueryTab(ctx.deps.trpc, {
      connectionId: connId,
      dbName: db,
      code: generatePipelineCode(
        name,
        prefix,
        options === '' ? undefined : { before: '', afterArray: options, after: '' }
      ),
      title: `${name} to stage ${prefix.indexOf(last) + 1} (${last.operator})`,
      insertAfterTabId: tabId
    }).catch(() => {});
  }

  return { runToStage, isPreviewRunning, stopPreview, openStageInNewTab };
}
