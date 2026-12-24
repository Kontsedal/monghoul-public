/**
 * The Logs modal's writes: clear, delete, copy, open as a tab, and the sidecar's log file. The
 * controller is the read surface.
 */

import type { Ctx, Signal } from '@kontsedal/olas-core';
import { createMutation, signal } from '@kontsedal/olas-core';
import {
  type ActivityDetail,
  activityCountQuery,
  activityPageQuery,
  operationLogsStorageSizeQuery
} from '@renderer/data/queries/operationLogs';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { addQueryTab } from '@renderer/data/writes/tabs';
import { formatRelativeTime } from '@renderer/utils/formatters';
import { handBackSelection } from '@renderer/workspace/modals/coveredModalMemory';
import { openRedisConsole } from '@renderer/workspace/providers/redis/openRedisConsole';
import type { ActivityRequest } from '@shared/activity';
import {
  hasHiddenRedisParts,
  REDACTED_COMMAND_TEXT
} from '@shared/providers/redis/redisRedactionMarks';
import { isRedisDatabaseIndex } from '@shared/providers/redis/redisTab';
import {
  activityTarget,
  canOpenAsDraft,
  isCommandProvider,
  isRedactedText,
  isSqlProvider,
  REDACTED_DRAFT_TEXT,
  SERVER_LOG_MAX_BYTES
} from './logsModal.helpers';

export interface LogsModalActionsCollaborators {
  /** From the modal system's context — `handleOpenInTab` closes this modal on success. */
  modalId: string;
  /** AI Activity is directly under this window, so the link to it goes back. */
  openedFrom?: 'ai-activity';
  /** The page's refetch, which `handleClearLogs` awaits (see the ordering note in its body). */
  logs: { refetch: () => Promise<unknown> };
  selectedLogId: Signal<string | null>;
  selectedIds: Signal<Set<string>>;
  multiSelectMode: Signal<boolean>;
}

export function createLogsModalActions(ctx: Ctx, collaborators: LogsModalActionsCollaborators) {
  const { modalId, openedFrom, logs, selectedLogId, selectedIds, multiSelectMode } = collaborators;
  const operationLogs = ctx.deps.trpc.operationLogs;

  /** The "Open in tab" spinner. */
  const isAddTabPending = signal(false);

  /** Closed or covered disposes the controller, so a late answer has no window. */
  let disposed = false;
  ctx.onDispose(() => {
    disposed = true;
  });

  // `undefined`, not `void`: Biome's `noConfusingVoidType`.
  const clearLogs = createMutation(ctx, {
    id: 'operationLogs.clear',
    mutate: (_vars: undefined, { signal }) => operationLogs.clear.mutate(undefined, { signal })
  });

  const deleteLog = createMutation(ctx, {
    id: 'operationLogs.delete',
    mutate: (id: string, { signal }) => operationLogs.delete.mutate(id, { signal })
  });

  const bulkDeleteLogs = createMutation(ctx, {
    id: 'operationLogs.bulkDelete',
    mutate: (ids: string[], { signal }) => operationLogs.bulkDelete.mutate(ids, { signal }),
    onSuccess: () => invalidateLogViews()
  });

  /** The list, the count and the size: a delete changes all three. */
  function invalidateLogViews(): void {
    bindFor(ctx.deps.trpc, activityPageQuery).invalidateAll();
    bindFor(ctx.deps.trpc, activityCountQuery).invalidateAll();
    bindFor(ctx.deps.trpc, operationLogsStorageSizeQuery).invalidate();
  }

  function failureMessage(err: unknown): string {
    return err instanceof Error ? err.message : 'Unknown error';
  }

  async function handleClearLogs(): Promise<void> {
    const confirmed = await ctx.deps.confirm.ask({
      title: 'Clear Logs',
      message: 'Are you sure you want to clear all operation logs?'
    });
    if (!confirmed) return;
    try {
      await clearLogs.run();

      // Refetch before dropping the selection, or auto-select would re-pick a deleted row. Not with
      // `invalidateAll()`, which would abort it. A failed refresh is not a failed clear.
      await logs.refetch().catch(() => {});
      bindFor(ctx.deps.trpc, activityCountQuery).invalidateAll();
      bindFor(ctx.deps.trpc, operationLogsStorageSizeQuery).invalidate();

      selectedLogId.set(null);
      selectedIds.set(new Set());
    } catch (err) {
      ctx.deps.toast.error('Failed to clear logs', { detail: failureMessage(err) });
    }
  }

  /** Asks first: a log cannot be put back. */
  async function handleDeleteLog(logId: string): Promise<void> {
    const confirmed = await ctx.deps.confirm.ask({
      title: 'Delete Log',
      message: 'Delete this operation log? It cannot be restored.',
      confirmLabel: 'Delete',
      variant: 'danger'
    });
    if (!confirmed) return;
    try {
      await deleteLog.run(logId);
      if (selectedLogId.value === logId) selectedLogId.set(null);
      const next = new Set(selectedIds.value);
      next.delete(logId);
      selectedIds.set(next);
      invalidateLogViews();
    } catch (err) {
      ctx.deps.toast.error('Failed to delete log', { detail: failureMessage(err) });
    }
  }

  async function handleBulkDelete(): Promise<void> {
    const ids = selectedIds.value;
    if (ids.size === 0) return;
    const confirmed = await ctx.deps.confirm.ask({
      title: 'Delete Selected',
      message: `Delete ${ids.size} selected log${ids.size > 1 ? 's' : ''}?`
    });
    if (!confirmed) return;
    try {
      await bulkDeleteLogs.run(Array.from(ids));
      selectedIds.set(new Set());
      selectedLogId.set(null);
      multiSelectMode.set(false);
    } catch (err) {
      ctx.deps.toast.error('Failed to delete logs', { detail: failureMessage(err) });
    }
  }

  /** `writeText` falls back to `execCommand` itself. */
  async function handleCopyCode(code: string): Promise<void> {
    try {
      await ctx.deps.clipboard.writeText(code);
      ctx.deps.toast.success('Copied to clipboard');
    } catch {
      ctx.deps.toast.error('Failed to copy to clipboard');
    }
  }

  /** A Redis command opens a console holding the stored text, and runs nothing. */
  async function openRedisDraft(detail: ActivityDetail, request: ActivityRequest): Promise<void> {
    const database = Number(request.database);
    const connectionId = detail.activity.connectionId;
    if (!connectionId || !isRedisDatabaseIndex(request.database ?? '')) {
      ctx.deps.toast.error('This command names no database to open it on.');
      return;
    }
    isAddTabPending.set(true);
    try {
      const tabId = await openRedisConsole(ctx.deps, {
        connectionId,
        database,
        text: request.text,
        title: `Command (${formatRelativeTime(detail.activity.startedAt)})`
      });
      if (tabId === null || disposed) return;
      if (hasHiddenRedisParts(request.text)) ctx.deps.toast.warning(REDACTED_COMMAND_TEXT);
      ctx.deps.modals.close(modalId);
    } finally {
      isAddTabPending.set(false);
    }
  }

  async function handleOpenInTab(detail: ActivityDetail): Promise<void> {
    if (!canOpenAsDraft(detail) || !detail.request) return;
    if (isCommandProvider(detail.request.providerId)) return openRedisDraft(detail, detail.request);
    if (isSqlProvider(detail.request.providerId)) return openSqlDraft(detail, detail.request);
    const { activity, request } = detail;
    const target = activityTarget(activity);
    isAddTabPending.set(true);
    try {
      await addQueryTab(ctx.deps.trpc, {
        connectionId: activity.connectionId ?? '',
        dbName: request.database ?? target.database ?? '',
        code: request.text,
        title: target.collection
          ? `${target.collection} query`
          : `Query (${formatRelativeTime(activity.startedAt)})`,
        allowAutorun: false
      });
      ctx.deps.modals.close(modalId);
    } catch {
      // The write handles its own error toast; the modal simply stays open.
    } finally {
      isAddTabPending.set(false);
    }
  }

  /** Open a SQL read as a draft of its engine, with no run; a redacted text opens with a note. */
  async function openSqlDraft(detail: ActivityDetail, request: ActivityRequest): Promise<void> {
    const { activity } = detail;
    const target = activityTarget(activity);
    const providerId =
      request.providerId === 'clickhouse' || request.providerId === 'sqlite'
        ? request.providerId
        : 'postgresql';
    // A SQLite file has one database, main.
    const database = providerId === 'sqlite' ? 'main' : (request.database ?? target.database);
    if (!activity.connectionId || !database) return;
    isAddTabPending.set(true);
    try {
      await ctx.deps.trpc.providerTabs.create.mutate({
        connectionId: activity.connectionId,
        title: `Query (${formatRelativeTime(activity.startedAt)})`,
        // A new draft formats its text first, as a MongoDB tab opened from here.
        format: true,
        request: {
          version: 1,
          providerId,
          kind: 'sql',
          database,
          schema: providerId === 'postgresql' ? (request.schema ?? target.schema ?? null) : null,
          text: request.text,
          parameters: []
        }
      });
      if (isRedactedText(request.text)) ctx.deps.toast.info(REDACTED_DRAFT_TEXT);
      ctx.deps.modals.close(modalId);
    } catch (error) {
      ctx.deps.toast.error('Failed to open the query as a draft', {
        detail: error instanceof Error ? error.message : String(error)
      });
    } finally {
      isAddTabPending.set(false);
    }
  }

  /** `YYYY-MM-DD`, off the injected clock so a test can pin the filename. */
  function dateStamp(): string {
    return new Date(ctx.deps.now()).toISOString().slice(0, 10);
  }

  async function handleExportServerLogs(): Promise<void> {
    try {
      const picked = await ctx.deps.dialog.saveFileGrant('log', `monghoul-server-${dateStamp()}`);
      if (!picked) return;

      const result = await ctx.deps.trpc.system.getLogs.query({ maxBytes: SERVER_LOG_MAX_BYTES });
      if (!result.content) {
        ctx.deps.toast.info('Server log file is empty');
        return;
      }
      await ctx.deps.trpc.system.writeFile.mutate({ grant: picked.grant, content: result.content });
      ctx.deps.toast.success('Server logs exported');
    } catch {
      ctx.deps.toast.error('Failed to export server logs');
    }
  }

  /**
   * The AI call behind this log, from the trail, which may have dropped it. Goes back to an AI
   * Activity window directly underneath, else opens on top.
   */
  async function handleOpenAiActivity(logId: string): Promise<void> {
    let activityId: string | undefined;
    try {
      const rows = await ctx.deps.trpc.mcp.getActivity.query({ operationLogId: logId, limit: 1 });
      activityId = rows[0]?.id;
    } catch (err) {
      if (!disposed) {
        ctx.deps.toast.error('Failed to open AI Activity', { detail: failureMessage(err) });
      }
      return;
    }
    // Closed or covered while the trail answered.
    if (disposed) return;
    if (!activityId) {
      ctx.deps.toast.error('That call is no longer in AI Activity', {
        detail: 'The trail keeps the newest 1,000 entries, and it can be cleared.'
      });
      return;
    }
    if (openedFrom === 'ai-activity') {
      handBackSelection('ai-activity', activityId);
      ctx.deps.modals.close(modalId);
      return;
    }
    ctx.deps.modals.openRegistry('ai-activity', {
      initialActivityId: activityId,
      openedFrom: 'logs'
    });
  }

  return {
    handleClearLogs,
    handleDeleteLog,
    handleBulkDelete,
    handleCopyCode,
    handleOpenInTab,
    handleExportServerLogs,
    handleOpenAiActivity,
    isAddTabPending,
    /** The two spinners the footer reads — the mutations themselves stay private here. */
    isClearPending: clearLogs.isPending,
    isBulkDeleting: bulkDeleteLogs.isPending
  };
}
