/**
 * The Logs modal's export: the whole filtered result, not the page, written by the sidecar to the
 * picked file (the route takes the dialog's grant, never the path; a cancel writes nothing). The
 * filter is the list's, flat (`mode: 'all'`), so attempts are included; the CSV's operation and
 * parent IDs tie each to its run. "Include captured requests" is off at every open and not kept;
 * with it, requests go in with their stored redaction. The export items are off while the sidecar
 * writes (no progress is reported). A sibling module
 * (`.wiki/guides/client-architecture.md`).
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { signal } from '@kontsedal/olas-core';
import type { ActivityFilter } from '@renderer/data/queries/operationLogs';

export type LogsExportFormat = 'json' | 'csv';

/** The filter of the export: the list's, flat, with no page. */
export function exportFilterOf(filter: ActivityFilter): ActivityFilter {
  const { mode: _mode, ...rest } = filter;
  // One run's attempts are flat already, and the route takes no mode with a parent.
  return rest.parentOperationId === undefined ? { ...rest, mode: 'all' } : rest;
}

const codeOf = (error: unknown) => (error as { data?: { code?: string } } | null)?.data?.code;

export function createLogsExport(ctx: Ctx, activityFilter: ReadSignal<ActivityFilter>) {
  const includeRequests = signal(false);
  const isExporting = signal(false);

  function toggleIncludeRequests(): void {
    includeRequests.update((on) => !on);
  }

  async function handleExport(format: LogsExportFormat): Promise<void> {
    if (isExporting.peek()) return;
    const date = new Date(ctx.deps.now()).toISOString().slice(0, 10);
    try {
      const picked = await ctx.deps.dialog.saveFileGrant(format, `operation-logs-${date}`);
      if (!picked) return;
      isExporting.set(true);
      const { rows } = await ctx.deps.trpc.operationLogs.exportActivities.mutate({
        filter: exportFilterOf(activityFilter.peek()),
        format,
        includeRequests: includeRequests.peek(),
        grant: picked.grant
      });
      if (rows === 0) ctx.deps.toast.info('No logs match the filter, so the file has no rows');
      else
        ctx.deps.toast.success(`Exported ${rows.toLocaleString()} ${rows === 1 ? 'log' : 'logs'}`);
    } catch (error) {
      if (codeOf(error) === 'PRECONDITION_FAILED') {
        ctx.deps.toast.error('Export is not available');
      } else {
        ctx.deps.toast.error('Could not export logs', {
          detail: error instanceof Error ? error.message : String(error)
        });
      }
    } finally {
      isExporting.set(false);
    }
  }

  return { includeRequests, isExporting, toggleIncludeRequests, handleExport };
}
