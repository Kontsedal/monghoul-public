/**
 * The exports of a SQL or Redis result: its loaded rows, which the sidecar writes from its own
 * copy, and all rows, which run the statement again.
 */
import type { Ctx, ReadSignal, Signal } from '@kontsedal/olas-core';
import {
  buildDefaultFileName,
  delimitedFileOf,
  toServerFormat
} from './exportResultDropdown.helpers';
import type {
  ExportFormat,
  ExportScope,
  ExportTarget,
  SqlExportSource
} from './exportResultDropdown.types';

/** The note of a CSV or Excel export with bytes that are not UTF-8 text. */
export const bytesExportNote = (count: number) =>
  `${count} ${count === 1 ? 'value is' : 'values are'} bytes that are not UTF-8 text: the file writes them as \\x and their hex. JSON keeps them apart from text.`;

interface SqlExportInputs {
  tabId: ReadSignal<string | undefined>;
  resultOperationId: ReadSignal<string | null>;
  documentCount: ReadSignal<number>;
  tabTitle: ReadSignal<string | undefined>;
  requestCloseCmd: ReadSignal<() => void>;
  /** The controller's running export, which the button and the menu show. */
  progress: {
    isExporting: Signal<boolean>;
    exportingFormat: Signal<ExportFormat | null>;
    exportingScope: Signal<ExportScope | null>;
  };
}

export function createSqlExports(ctx: Ctx, inputs: SqlExportInputs) {
  const { tabId, resultOperationId, documentCount, tabTitle, requestCloseCmd } = inputs;
  const { isExporting, exportingFormat, exportingScope } = inputs.progress;

  /** The sidecar writes its own copy of the shown SQL result; cut values ask first. */
  async function onExportSql(target: ExportTarget, source: SqlExportSource): Promise<void> {
    const id = tabId.peek();
    const operationId = resultOperationId.peek();
    if (!id || !operationId) return;
    const count = documentCount.peek();
    requestCloseCmd.peek()();
    if (source.hasCut) {
      const ok = await ctx.deps.confirm.ask({
        title: 'Export cut values?',
        message:
          'The result holds values cut at 1 MiB, and the file will hold only their start, with a cut label. Export it anyway?',
        confirmLabel: 'Export',
        cancelLabel: 'Cancel',
        variant: 'primary'
      });
      if (!ok) return;
    }
    const picked = await ctx.deps.dialog.saveFileGrant(
      target.format,
      buildDefaultFileName(tabTitle.peek(), 'loaded', new Date())
    );
    if (!picked) return;
    isExporting.set(true);
    exportingFormat.set(target.format);
    exportingScope.set('loaded');
    try {
      const vars = {
        tabId: id,
        operationId,
        format: toServerFormat(target.format),
        grant: picked.grant,
        acceptCut: source.hasCut
      };
      // The sidecar answers how many it wrote, fewer for a cut reply.
      const answer =
        source.engine === 'redis'
          ? await ctx.deps.trpc.export.exportRedisResult.mutate(vars)
          : await ctx.deps.trpc.export.exportSqlResult.mutate(vars);
      const written = source.engine === 'redis' ? (answer.documentCount ?? count) : count;
      const unit = source.unit ?? { one: 'row', many: 'rows' };
      // A flat file writes bytes that are not UTF-8 as \x hex, which a text may also be.
      const bytes = target.format === 'json' ? 0 : (source.bytes ?? 0);
      const done = `Exported ${written} ${written === 1 ? unit.one : unit.many} to ${target.label}`;
      if (bytes > 0) ctx.deps.toast.success(done, { detail: bytesExportNote(bytes) });
      else ctx.deps.toast.success(done);
    } catch (error) {
      ctx.deps.log.error('Export failed', error);
      ctx.deps.toast.error('Export failed', { detail: (error as Error).message });
    } finally {
      isExporting.set(false);
      exportingFormat.set(null);
      exportingScope.set(null);
    }
  }

  /** Rerun the SQL draft's statement with no row cap, as a stoppable operation. */
  async function onExportSqlAll(target: ExportTarget, source: SqlExportSource): Promise<void> {
    const id = tabId.peek();
    const resultId = resultOperationId.peek();
    if (!id || !resultId || !source.exportAll) return;
    requestCloseCmd.peek()();
    if (source.exportAll.capped) {
      const ok = await ctx.deps.confirm.ask({
        title: 'Export every row?',
        message:
          'This runs your query again with no row cap. It only reads, in a new snapshot, so the rows can differ from the ones loaded here. An Excel sheet holds at most 1,048,575 rows.',
        confirmLabel: 'Export all',
        cancelLabel: 'Cancel',
        variant: 'primary'
      });
      if (!ok) return;
    }
    const picked = await ctx.deps.dialog.saveFileGrant(
      target.format,
      buildDefaultFileName(tabTitle.peek(), 'all', new Date())
    );
    if (!picked) return;
    try {
      await ctx.deps.trpc.sqlExport.exportQuery.mutate({
        tabId: id,
        resultOperationId: resultId,
        grant: picked.grant,
        operationId: crypto.randomUUID(),
        ...delimitedFileOf(target.format)
      });
      ctx.deps.toast.success(`Exporting all rows to ${target.label}`, {
        detail: 'It runs in Operations, where you can stop it.'
      });
    } catch (error) {
      ctx.deps.log.error('Export failed', error);
      ctx.deps.toast.error('Export failed', { detail: (error as Error).message });
    }
  }

  return { onExportSql, onExportSqlAll };
}
