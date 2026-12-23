/** Exports the profiler's shown rows to a JSON or CSV file the user picks. */
import type { Ctx, ReadSignal, Signal } from '@kontsedal/olas-core';
import type { SerializedMongoValue } from '@shared/types';
import type { ProfilerEntry } from '../slowQueries.helpers';

export function createProfilerExport(
  ctx: Ctx,
  {
    connectionId,
    profilerFiltered,
    exporting
  }: {
    connectionId: string;
    profilerFiltered: ReadSignal<ProfilerEntry[]>;
    exporting: Signal<boolean>;
  }
) {
  /** The filter label and default filename come from the shared table. */
  return async function exportProfilerData(format: 'json' | 'csv'): Promise<void> {
    /** Read before the dialog, so a poll during it does not change the export. */
    const entries = profilerFiltered.peek();
    // The profiler's rows belong to no tab; they name their connection.
    const source = { kind: 'profiler' as const, connectionId };

    const picked = await ctx.deps.dialog.saveFileGrant(format, 'profiler-data');
    // Cancel path: nothing said, nothing exported.
    if (!picked) return;
    const { grant } = picked;

    exporting.set(true);
    try {
      if (format === 'json') {
        await ctx.deps.trpc.export.exportQueryResultToJSON.mutate({
          source,
          data: entries as unknown as SerializedMongoValue,
          grant,
          prettyPrint: true
        });
      } else {
        await ctx.deps.trpc.export.exportQueryResultToCSV.mutate({
          source,
          data: entries as unknown as SerializedMongoValue,
          grant
        });
      }
      ctx.deps.toast.success(
        `Exported ${entries.length} entries to ${format === 'json' ? 'JSON' : 'CSV'}`
      );
    } catch (err) {
      const message = (err as { message?: string } | null)?.message;
      ctx.deps.toast.error('Export failed', { detail: message ?? 'Unknown error' });
    } finally {
      exporting.set(false);
    }
  };
}
