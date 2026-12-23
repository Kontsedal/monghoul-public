/**
 * The Footer's "Current operations" panel, a composable on the Footer controller's `ctx`. Rows come
 * from the feed already gated by `displayed` (`data/operationsFeed.ts`: shown after 500ms of
 * running); this orders and dresses them.
 *
 * - `operationsQuery`, ungated, piped into the feed: the repair path if the push stream never
 *   connects.
 * - `profilesQuery`, for the connection name, through `createQuery` because the ids arrive with the
 *   rows; it dedupes onto the warm entry.
 */
import {
  type Ctx,
  computed,
  createMutation,
  createQuery,
  type ReadSignal,
  signal
} from '@kontsedal/olas-core';
import { errorMessage } from '@renderer/data/mutations';
import { operationsMap, reconcileOperations } from '@renderer/data/operationsFeed';
import { profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import { operationsQuery } from '@renderer/data/queries/operations';
import { getShellQuery } from '@renderer/data/queries/workspace';
import { activateTabOptimistically } from '@renderer/data/writes/tabs';
import type { OperationKind, OperationStatus } from '@shared/operations';

/** What the view renders per row: the wire shape, plus the resolved connection label. */
export interface OperationRow {
  id: string;
  kind: OperationKind;
  title: string;
  /** 0-100, or `null` for indeterminate work — which renders as a spinner, not as 0%. */
  progress: number | null;
  progressDescription: string;
  status: OperationStatus;
  /** Absent for the operations that belong to no connection (`testConnection`). */
  connectionName?: string;
  cancellable: boolean;
  /**
   * The open tab the operation belongs to: the row opens it on a click. Absent when the
   * operation has no tab, or its tab is closed.
   */
  tabId?: string;
}

export interface CurrentOperationsApi {
  /** The displayed rows, oldest first. */
  operations: ReadSignal<OperationRow[]>;
  runningCount: ReadSignal<number>;
  /** Mean progress of the determinate running rows; `null` when none of them are. */
  overallProgress: ReadSignal<number | null>;
  isExpanded: ReadSignal<boolean>;
  onToggleExpanded(): void;
  /**
   * Close the popover. Separate from `onToggleExpanded` because the bridge's
   * click-outside listener means *close*, not *toggle* — it happens to be equivalent
   * while the listener is only attached when open, and a method that says what it does
   * cannot be broken by that stopping being true.
   */
  collapse(): void;
  onCancel(operationId: string): Promise<void>;
  /** Open the row's tab and close the popover. */
  openTab(tabId: string): void;
}

export function currentOperations(ctx: Ctx): CurrentOperationsApi {
  /**
   * No `enabled` gate: discovering that something *started* is half of what this panel is for, and
   * with the stream down the poll is the only way to. (The debloater hiding the indicator does not
   * stop it either — it is the *view* that checks `footerVisible.currentOperations`, and the
   * controller is called unconditionally.)
   */
  const list = createQuery(ctx, operationsQuery, { key: () => [] as [] });
  const connections = createQuery(ctx, profilesQuery, { key: () => [] });
  // The open tabs, so a row offers only a tab that is still there.
  const shell = createQuery(ctx, getShellQuery, { key: () => [] as [] });

  ctx.effect(() => {
    const snapshot = list.data.value;
    if (!snapshot) return;
    reconcileOperations(snapshot, ctx.deps.now());
  });

  const operations = computed<OperationRow[]>(() => {
    const known = connections.data.value;
    const tabs = shell.data.value?.tabMeta;
    return [...operationsMap.value.values()]
      .filter((row) => row.displayed)
      .sort((a, b) => Date.parse(a.info.createdAt) - Date.parse(b.info.createdAt))
      .map(({ info }) => ({
        id: info.id,
        kind: info.kind,
        title: info.title,
        progress: info.progress,
        progressDescription: info.progressDescription,
        status: info.status,
        // Same fallback as `connectionRead().connectionName`: the raw id covers both the pre-load
        // frame and a connection deleted from under a running operation.
        connectionName:
          info.connectionId === undefined
            ? undefined
            : known?.find((c) => c.id === info.connectionId)?.name || info.connectionId,
        cancellable: info.cancellable,
        ...(info.tabId && tabs?.[info.tabId] ? { tabId: info.tabId } : {})
      }));
  });

  /**
   * RUNNING rows only. A settled operation lingers five seconds so the UI can show its verdict,
   * and the row list still carries it — it is the *count* that has to say what it means.
   */
  const runningCount = computed(
    () => operations.value.filter((row) => row.status === 'running').length
  );

  /**
   * `null` means "nothing measurable is running" — an empty panel, or one showing only
   * indeterminate work — and the view turns that into the indeterminate bar. A `0 → indeterminate`
   * convention instead would be ambiguous with a genuine 0%, and would average `null` into `NaN`
   * now that progress can be absent.
   */
  const overallProgress = computed<number | null>(() => {
    const measurable = operations.value.filter(
      (row) => row.status === 'running' && row.progress !== null
    );
    if (measurable.length === 0) return null;
    return measurable.reduce((sum, row) => sum + (row.progress ?? 0), 0) / measurable.length;
  });

  const isExpanded = signal(false);

  const cancelTask = createMutation(ctx, {
    id: 'operations.cancelTask',
    mutate: (vars: { operationId: string }, { signal }) =>
      ctx.deps.trpc.operations.cancelTask.mutate(vars, { signal })
  });

  /**
   * Auto-close the popover when the last row goes.
   *
   * A plain `let` rather than a signal — nothing renders it, and keeping it out of the reactive
   * graph is what stops the effect re-triggering itself. `isExpanded` *is* read: the write it may
   * perform flips the value the guard tests, so the synchronous re-run declines immediately.
   */
  let prevRows = 0;
  ctx.effect(() => {
    // The ROW count, not the running count: closing the moment the last operation stopped
    // running would take the verdict window with it, which is what the row list is for.
    const count = operations.value.length;
    const expanded = isExpanded.value;
    if (prevRows > 0 && count === 0 && expanded) isExpanded.set(false);
    prevRows = count;
  });

  return {
    operations,
    runningCount,
    overallProgress,
    isExpanded,
    onToggleExpanded() {
      isExpanded.set(!isExpanded.value);
    },
    collapse() {
      isExpanded.set(false);
    },
    openTab(tabId) {
      isExpanded.set(false);
      void activateTabOptimistically(ctx.deps.trpc, { id: tabId });
    },
    /**
     * Cancel, then refetch, so the row's verdict lands without waiting for a poll or the
     * `operation:settled` push. The refetch's failure is caught, so a successful cancel does not
     * reject. A failed cancel is toasted here, because the view calls this from `onClick` without
     * catching.
     */
    async onCancel(operationId: string): Promise<void> {
      try {
        await cancelTask.run({ operationId });
      } catch (error) {
        ctx.deps.toast.error('Failed to cancel operation', {
          detail: errorMessage(error, 'Unknown error')
        });
        return;
      }
      await list.refetch().catch(() => {});
    }
  };
}
