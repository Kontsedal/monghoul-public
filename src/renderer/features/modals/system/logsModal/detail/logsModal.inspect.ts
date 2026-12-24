/**
 * What the Logs detail pane reads and does for the selected row beyond its record: its steps
 * (`logsModal.steps.ts`), a query's first connection attempts for the Connection block (a pooled
 * reuse opens nothing, so has none), Open connection settings (the profile editor over this window,
 * `openProfileEditor.ts`, returning to the kept place), and Copy summary (`summaryText`, the stored
 * redacted message only). A sibling module (`.wiki/guides/client-architecture.md`).
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { computed, createQuery } from '@kontsedal/olas-core';
import {
  type ActivityDetail,
  type ActivityRow,
  activityChildrenQuery
} from '@renderer/data/queries/operationLogs';
import { modalsWhileLive } from '@renderer/workspace/modals/whileLive';
import { openProfileEditor } from '@renderer/workspace/providers/openProfileEditor';
import { type DetailActions, detailActions } from '../logsModal.helpers';
import { summaryText } from '../logsModal.words';
import { createLogsSteps } from './logsModal.steps';

export interface LogsInspectCollaborators {
  selectedLog: ReadSignal<ActivityRow | null>;
  /** The selected row's record, whatever its key: checked against the row here. */
  detail: ReadSignal<ActivityDetail | undefined>;
  /** Off in the select and compare modes. */
  enabled: () => boolean;
  now: ReadSignal<number>;
  /** The saved profiles' IDs, from the profiles read. */
  profileIds: ReadSignal<ReadonlySet<string>>;
  handleCopyCode: (code: string) => Promise<void>;
}

const NO_ACTIONS: DetailActions = {
  openDraft: false,
  openSettings: false,
  copySummary: false,
  showAttempts: false
};

export function createLogsInspect(ctx: Ctx, collaborators: LogsInspectCollaborators) {
  const { selectedLog, detail, enabled, now, profileIds, handleCopyCode } = collaborators;

  const { timeline, stepsFailed, retrySteps } = createLogsSteps(ctx, { selectedLog, enabled, now });

  /** A query's connection attempts, for the detail's "Connection" block. */
  const attemptsRead = createQuery(ctx, activityChildrenQuery, {
    key: (): [string] => [selectedLog.value?.operationId ?? ''],
    enabled: () => {
      const row = selectedLog.value;
      return !!row && row.category !== 'connection' && (row.children?.total ?? 0) > 0 && enabled();
    }
  });
  const selectedAttempts = computed<ActivityRow[] | undefined>(() => {
    const row = selectedLog.value;
    const rows = attemptsRead.data.value?.rows;
    // A keyed read serves the previous key's rows for a turn: check they are this row's.
    return row && rows?.every((child) => child.parentOperationId === row.operationId)
      ? rows
      : undefined;
  });
  const attemptsFailed = computed(
    () => attemptsRead.error.value !== undefined && !attemptsRead.data.value
  );

  /** The actions of the selected row. */
  const actions = computed<DetailActions>(() => {
    const row = selectedLog.value;
    if (!row) return NO_ACTIONS;
    const record = detail.value;
    const own = record && record.activity.logId === row.logId ? record : null;
    return detailActions(row, own, (id) => profileIds.value.has(id));
  });

  /** The editor opens after a read, so a window closed meanwhile opens nothing. */
  const modals = modalsWhileLive(ctx);
  async function handleOpenConnectionSettings(): Promise<void> {
    const row = selectedLog.peek();
    const target = row?.targetSnapshot;
    if (target?.kind !== 'saved' || !target.profileId) return;
    const { trpc, toast } = ctx.deps;
    await openProfileEditor({ trpc, toast, modals }, target.profileId);
  }

  async function handleCopySummary(): Promise<void> {
    const row = selectedLog.peek();
    if (row) await handleCopyCode(summaryText(row));
  }

  return {
    timeline,
    stepsFailed,
    retrySteps,
    selectedAttempts,
    attemptsFailed,
    retryAttempts: (): void => {
      attemptsRead.refetch().catch(() => {});
    },
    detailActions: actions,
    handleOpenConnectionSettings,
    handleCopySummary
  };
}
