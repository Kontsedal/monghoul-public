/**
 * The result viewer's export dropdown: export state, scope and gates; the bridge owns the menu.
 * Writes call `trpc.export.*.mutate` directly, since a mutation's `run()` rejects on dispose and a
 * tab switch would toast "Export failed: Superseded".
 */
import { type CtrlApi, computed, defineController, signal } from '@kontsedal/olas-core';
import { modalsWhileLive } from '@renderer/workspace/modals/whileLive';
import type { SerializedMongoValue } from '@shared/types';
import { looksLikeMutation } from '../../values/detectMutations';
import { exportMayRound, exportRowsOf } from '../../values/exactTypeIndex';
import { buildDefaultFileName, delimitedFileOf } from './exportResultDropdown.helpers';
import { createScopeHints } from './exportResultDropdown.hints';
import { createSqlExports } from './exportResultDropdown.sql';
import type {
  ExportFormat,
  ExportScope,
  ExportTarget,
  SqlExportSource
} from './exportResultDropdown.types';

export { bytesExportNote } from './exportResultDropdown.sql';

const NO_OP = () => {};

/** Why the export menu cannot open: the result header does not show its button. */
export const EXPORT_BUTTON_HIDDEN_TEXT = 'The result header shows no Export button here.';
/** Why the export menu cannot open: the result has no rows. The button's title says the same. */
export const NO_RESULTS_TO_EXPORT_TEXT = 'No results to export';
/** Why the export menu cannot open: an export of the result runs. */
export const EXPORT_RUNNING_TEXT = 'An export of this result is running.';

export const exportResultDropdownController = defineController((ctx) => {
  // The export opens after a confirm and a save dialog; a tab closed meanwhile opens nothing.
  const modals = modalsWhileLive(ctx);
  // Pushed inputs: the bridge writes these.
  const data = signal<SerializedMongoValue | undefined>(undefined);
  const documentCount = signal(0);
  const disabled = signal(false);
  const tabTitle = signal<string | undefined>(undefined);
  const tabId = signal<string | undefined>(undefined);
  const tabCode = signal<string | undefined>(undefined);
  const hasMore = signal(false);
  const resultIsIterable = signal(true);
  const resultOperationId = signal<string | null>(null);
  /** A SQL result: exported by the sidecar from its own copy. */
  const sqlSource = signal<SqlExportSource | undefined>(undefined);

  // The one write the controller makes to the bridge's menu state.
  const requestCloseCmd = signal<() => void>(NO_OP);
  /** The bridge shows the Export button: the menu has a place to open. */
  const shown = signal(false);
  /** Each step opens the menu at its button. */
  const openRequests = signal(0);

  const isExporting = signal(false);
  const exportingFormat = signal<ExportFormat | null>(null);
  const exportingScope = signal<ExportScope | null>(null);

  /** Which documents the next export writes; controller state, since it picks the command. */
  const chosenScope = signal<ExportScope>('loaded');

  const isDisabled = computed(() => disabled.value || documentCount.value === 0);
  // A SQL result's All rows runs its statement again when the result can.
  const canExportAll = computed(() => {
    const sql = sqlSource.value;
    if (sql) return Boolean(sql.exportAll && tabId.value && resultOperationId.value);
    return Boolean(tabId.value && tabCode.value && resultIsIterable.value);
  });
  /** Derived, so a result that stops being iterable leaves no stale `'all'`. */
  const scope = computed<ExportScope>(() =>
    chosenScope.value === 'all' && !canExportAll.value ? 'loaded' : chosenScope.value
  );

  const { allTooltip, scopeHint } = createScopeHints({
    sqlSource,
    resultIsIterable,
    scope,
    documentCount,
    hasMore
  });

  /** Why the menu cannot open now, or `null`: the result menus' Export row shows it. */
  const openRefusal = computed<string | null>(() => {
    if (!shown.value) return EXPORT_BUTTON_HIDDEN_TEXT;
    if (isDisabled.value) return NO_RESULTS_TO_EXPORT_TEXT;
    if (isExporting.value) return EXPORT_RUNNING_TEXT;
    return null;
  });

  /** Open the menu, on `scope` if given; answers why it cannot, or `null`. */
  function openMenu(scope?: ExportScope): string | null {
    const refusal = openRefusal.peek();
    if (refusal !== null) return refusal;
    if (scope) onScopeChange(scope);
    openRequests.set(openRequests.peek() + 1);
    return null;
  }

  const { onExportSql, onExportSqlAll } = createSqlExports(ctx, {
    tabId,
    resultOperationId,
    documentCount,
    tabTitle,
    requestCloseCmd,
    progress: { isExporting, exportingFormat, exportingScope }
  });

  async function onExportLoaded(target: ExportTarget): Promise<void> {
    const sql = sqlSource.peek();
    if (sql) return onExportSql(target, sql);
    // Read together, so the sidecar can refuse a replaced result.
    const id = tabId.peek();
    if (!id) return;
    const source = { kind: 'tab' as const, tabId: id, operationId: resultOperationId.peek() };
    const rows = data.peek();
    const count = documentCount.peek();
    // The rounded text may lose a Long's digits; the server's read keeps them.
    if (exportMayRound(rows)) {
      ctx.deps.toast.error('Export failed', {
        detail:
          'This result holds 64-bit integers its text rounds, more than Monghoul tracks exactly. Choose All matching to export them from the server with every digit.'
      });
      return;
    }
    const defaultName = buildDefaultFileName(tabTitle.peek(), 'loaded', new Date());
    const picked = await ctx.deps.dialog.saveFileGrant(target.format, defaultName);
    // The cancel path: nothing picked.
    if (!picked) return;
    const { grant } = picked;

    isExporting.set(true);
    exportingFormat.set(target.format);
    exportingScope.set('loaded');
    requestCloseCmd.peek()();

    // Each 64-bit integer the text rounded goes with its digits.
    const currentData = exportRowsOf(rows) as SerializedMongoValue;
    try {
      switch (target.format) {
        case 'json':
          await ctx.deps.trpc.export.exportQueryResultToJSON.mutate({
            source,
            data: currentData,
            grant,
            prettyPrint: true
          });
          break;
        case 'csv':
        case 'tsv':
          // TSV is the CSV writer with a tab between the fields.
          await ctx.deps.trpc.export.exportQueryResultToCSV.mutate({
            source,
            data: currentData,
            grant,
            csvDelimiter: target.format === 'tsv' ? '\t' : ',',
            csvFlattenArrays: true
          });
          break;
        case 'excel':
          await ctx.deps.trpc.export.exportQueryResultToExcel.mutate({
            source,
            data: currentData,
            grant,
            csvFlattenArrays: true
          });
          break;
      }

      ctx.deps.toast.success(
        `Exported ${count} ${count === 1 ? 'document' : 'documents'} to ${target.label}`
      );
    } catch (error) {
      ctx.deps.log.error('Export failed', error);
      ctx.deps.toast.error('Export failed', { detail: (error as Error).message });
    } finally {
      isExporting.set(false);
      exportingFormat.set(null);
      exportingScope.set(null);
    }
  }

  async function onExportAll(target: ExportTarget): Promise<void> {
    const sql = sqlSource.peek();
    if (sql) return onExportSqlAll(target, sql);
    const id = tabId.peek();
    const code = tabCode.peek();
    if (!id || !code) return;

    /**
     * One merged confirmation before the save dialog: the export reruns the query uncapped, and it
     * may mutate. The menu closes first, since it sits above the dialog's layer.
     */
    requestCloseCmd.peek()();
    const mayMutate = looksLikeMutation(code);
    const ok = await ctx.deps.confirm.ask({
      title: mayMutate ? 'Re-run this query?' : 'Export every matching document?',
      message: mayMutate
        ? 'Your query may modify data (update, delete, $merge, …), and exporting all matching documents runs it again. It also re-runs without your .limit(), .skip() or the loaded-result cap, so it can read an unbounded number of documents. Continue?'
        : 'This re-runs your query without your .limit(), .skip() or the loaded-result cap, so it can read an unbounded number of documents and write a very large file. Continue?',
      confirmLabel: mayMutate ? 'Run and export' : 'Export all',
      cancelLabel: 'Cancel',
      variant: mayMutate ? 'danger' : 'primary'
    });
    if (!ok) return;

    const defaultName = buildDefaultFileName(tabTitle.peek(), 'all', new Date());
    const picked = await ctx.deps.dialog.saveFileGrant(target.format, defaultName);
    if (!picked) return;

    // NDJSON streams better for very large files.
    const defaultOptions = {
      ejsonMode: 'relaxed' as const,
      jsonFormat: 'ndjson' as const,
      prettyPrint: false,
      csvDelimiter: ',',
      csvFlattenArrays: true,
      compress: false
    };

    const file = delimitedFileOf(target.format);
    modals.openRegistry('export-query-progress', {
      tabId: id,
      format: file.format,
      filePath: picked.path,
      grant: picked.grant,
      options: file.csvDelimiter
        ? { ...defaultOptions, csvDelimiter: file.csvDelimiter }
        : defaultOptions
    });
  }

  /** The row click. One list of formats, so the scope toggle is what picks the command. */
  async function onExport(target: ExportTarget): Promise<void> {
    if (scope.peek() === 'all') return onExportAll(target);
    return onExportLoaded(target);
  }

  function onScopeChange(next: ExportScope): void {
    // The row is disabled and `allTooltip` says why.
    if (next === 'all' && !canExportAll.peek()) return;
    chosenScope.set(next);
  }

  return {
    // Pushed-input setters (bridge writes these).
    setData: (v: SerializedMongoValue | undefined) => data.set(v),
    setDocumentCount: (v: number) => documentCount.set(v),
    setDisabled: (v: boolean) => disabled.set(v),
    setTabTitle: (v: string | undefined) => tabTitle.set(v),
    setTabId: (v: string | undefined) => tabId.set(v),
    setTabCode: (v: string | undefined) => tabCode.set(v),
    setHasMore: (v: boolean) => hasMore.set(v),
    setResultIsIterable: (v: boolean) => resultIsIterable.set(v),
    setResultOperationId: (v: string | null) => resultOperationId.set(v),
    setSqlSource: (v: SqlExportSource | undefined) => sqlSource.set(v),
    setRequestClose: (fn: () => void) => requestCloseCmd.set(fn),
    setShown: (v: boolean) => shown.set(v),

    // State / computeds the view reads (via the bridge's `use()`).
    isExporting,
    exportingFormat,
    exportingScope,
    documentCount,
    hasMore,
    isDisabled,
    canExportAll,
    allTooltip,
    scope,
    scopeHint,
    openRefusal,
    openRequests,

    // The scope-specific commands stay for the export tests and the streaming path.
    onExport,
    onScopeChange,
    openMenu,
    onExportLoaded,
    onExportAll
  };
});

export type ExportResultDropdownApi = CtrlApi<typeof exportResultDropdownController>;
