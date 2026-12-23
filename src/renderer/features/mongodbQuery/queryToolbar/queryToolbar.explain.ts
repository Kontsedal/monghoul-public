/** The Explain of a MongoDB query tab: the run of the plan, and the tab record it is written to. */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { createMutation, signal } from '@kontsedal/olas-core';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { tabGetQuery } from '@renderer/data/queries/tab';
import { trackEvent } from '@renderer/utils/telemetry';
import type { QueryResult, QueryTab } from '@shared/types';
import type { MongodbVerbosity } from './queryToolbar.explainMenu';

/** The two shapes `onExplain` writes into the tab's `result` (success / failure). */
type ExplainWrite =
  | {
      success: true;
      value: QueryResult['value'];
      executionTimeMs: number;
      /** The explained collection, so the viewer does not keep the last run's name. */
      collectionName: string | undefined;
    }
  | { success: false; error: string };

export interface ExplainRunCollaborators {
  tabId: string;
  tab: ReadSignal<QueryTab | undefined>;
  /** The verbosity Explain asks for, from its menu. */
  verbosity: ReadSignal<MongodbVerbosity>;
  /** True, with its own toast, while an assistant's query waits for review. */
  blockedByReview: () => boolean;
}

export function createExplainRun(ctx: Ctx, collaborators: ExplainRunCollaborators) {
  const { tabId, tab, verbosity, blockedByReview } = collaborators;
  const isExplaining = signal(false);

  /** Raw: `onExplain`'s catch toasts, so wrapping would double-toast. */
  const executePreviewMutation = createMutation(ctx, {
    id: 'tab.executePreview',
    // `tabId` so closing the tab cancels an explain still running against it.
    mutate: (
      vars: {
        connectionId: string;
        dbName: string;
        code: string;
        explain: boolean;
        explainVerbosity: MongodbVerbosity;
      },
      { signal }
    ) => ctx.deps.trpc.tab.executePreview.mutate({ ...vars, tabId }, { signal })
  });

  /** A canonical `write`: an explain result has nothing to roll back. */
  function applyExplainResult(write: ExplainWrite): void {
    bindFor(ctx.deps.trpc, tabGetQuery).write(tabId, (oldTab) => {
      if (oldTab?.type !== 'query') return oldTab;
      if (write.success) {
        return {
          ...oldTab,
          result: {
            ...oldTab.result,
            value: write.value,
            // The explain plan is another value: the run's exact types do not describe it.
            exactTypes: undefined,
            exactTypesTruncated: undefined,
            // Nor the run's numbers, which would sit beside the new plan.
            explainStats: undefined,
            connectionTimeMs: undefined,
            hasMore: undefined,
            executionTimeMs: write.executionTimeMs,
            collectionName: write.collectionName ?? oldTab.result?.collectionName,
            executing: false,
            error: undefined
          }
        };
      }
      return {
        ...oldTab,
        result: { ...oldTab.result, value: undefined, error: write.error, executing: false }
      };
    });
  }

  async function onExplain(): Promise<void> {
    const t = tab.peek();
    // The LIVE buffer, which is what the enable gate above reads (`hasCode` off `currentCode`).
    // Reading `t.code` here would explain the stored text, which is stale or empty when the
    // button lit up on the first keystroke of a fresh tab.
    const code = ctx.deps.editorBuffer.getCode(tabId) ?? t?.code ?? '';
    if (!code.trim() || !t?.connectionId || !t.dbName) return;
    // A stale render or a menu: the assistant's code runs only through Approve & Run.
    if (blockedByReview()) return;
    isExplaining.set(true);
    const startTime = ctx.deps.now();
    try {
      const result = await executePreviewMutation.run({
        connectionId: t.connectionId,
        dbName: t.dbName,
        code,
        explain: true,
        explainVerbosity: verbosity.peek()
      });
      const executionTimeMs = ctx.deps.now() - startTime;
      trackEvent('explain:opened', { success: Boolean(result.success) });
      if (result.success) {
        applyExplainResult({
          success: true,
          value: result.result as QueryResult['value'],
          executionTimeMs,
          collectionName: result.collectionName
        });
      } else if (result.error) {
        applyExplainResult({ success: false, error: result.error });
      }
    } catch (error) {
      ctx.deps.toast.error('Explain failed', { detail: (error as Error).message });
    } finally {
      isExplaining.set(false);
    }
  }

  return { isExplaining, onExplain };
}
