/**
 * The log settings' writes (the settings pane): the retention limit and the response storage
 * mode and size.
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { createMutation } from '@kontsedal/olas-core';
import {
  activityCountQuery,
  activityPageQuery,
  operationLogsResponseConfigQuery,
  operationLogsRetentionLimitQuery,
  operationLogsStorageSizeQuery
} from '@renderer/data/queries/operationLogs';
import { bindFor } from '@renderer/data/queries/rootQueries';

type ResponseConfig = { mode: 'none' | 'stripped' | 'full'; maxSizeKb: number } | undefined;

export function createLogsSettings(ctx: Ctx, responseConfig: ReadSignal<ResponseConfig>) {
  const operationLogs = ctx.deps.trpc.operationLogs;

  /**
   * `invalidateAll()` where the query is keyed (list, count) — every key.
   *
   * No `onError` on this one or the next: both fail silently.
   */
  const setRetentionLimit = createMutation(ctx, {
    id: 'operationLogs.setRetentionLimit',
    mutate: (vars: number, { signal }) => operationLogs.setRetentionLimit.mutate(vars, { signal }),
    onSuccess: () => {
      bindFor(ctx.deps.trpc, operationLogsRetentionLimitQuery).invalidate();
      bindFor(ctx.deps.trpc, activityPageQuery).invalidateAll();
      bindFor(ctx.deps.trpc, activityCountQuery).invalidateAll();
      bindFor(ctx.deps.trpc, operationLogsStorageSizeQuery).invalidate();
    }
  });

  const setResponseStorageConfig = createMutation(ctx, {
    id: 'operationLogs.setResponseStorageConfig',
    mutate: (vars: { mode: 'none' | 'stripped' | 'full'; maxSizeKb: number }, { signal }) =>
      operationLogs.setResponseStorageConfig.mutate(vars, { signal }),
    onSuccess: () => {
      bindFor(ctx.deps.trpc, operationLogsResponseConfigQuery).invalidate();
    }
  });

  /**
   * Fire-and-forget, but not silent.
   *
   * A swallowed rejection would leave the `<Select>` showing a value the sidecar never stored —
   * and the sidecar DOES refuse some of them (a fractional limit, or 0). The setting silently
   * disagreeing with the server is the worst outcome for a control whose whole job is to show the
   * current setting.
   */
  function reportSettingFailure(what: string, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    ctx.deps.toast.error(`${what}`, { detail: message });
  }

  function handleRetentionChange(value: string): void {
    void setRetentionLimit
      .run(Number(value))
      .catch((error) => reportSettingFailure('Failed to set the log retention limit', error));
  }

  function handleResponseModeChange(value: string): void {
    void setResponseStorageConfig
      .run({
        mode: value as 'none' | 'stripped' | 'full',
        maxSizeKb: responseConfig.value?.maxSizeKb || 10
      })
      .catch((error) => reportSettingFailure('Failed to set the response storage mode', error));
  }

  function handleResponseMaxSizeChange(value: string): void {
    void setResponseStorageConfig
      .run({
        mode: responseConfig.value?.mode || 'stripped',
        maxSizeKb: Number(value)
      })
      .catch((error) => reportSettingFailure('Failed to set the response size limit', error));
  }
  return { handleRetentionChange, handleResponseModeChange, handleResponseMaxSizeChange };
}
