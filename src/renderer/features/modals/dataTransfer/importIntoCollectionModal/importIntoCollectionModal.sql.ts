/**
 * The SQL part of the import window, MongoDB's window through an adapter. After a file pick the
 * sidecar returns the file's fields, first rows and the table's live columns (`sqlImport.preview`);
 * the window maps fields to columns (same name by default) and checks `mappingProblem`, as the
 * sidecar does again. Start asks the review (`sqlImport.prepare`; the confirm shows only for Clear
 * table, then insert, or a write-protected connection) and always sends its token with
 * `sqlImport.start`; the import runs as one `longTask` with Stop. What the window held at the click
 * is sent: the map, NULL box and file options are locked during the review and the run, and closing
 * the window during the review starts nothing.
 */
import { type Ctx, computed, type ReadSignal, signal } from '@kontsedal/olas-core';
import { errorMessage } from '@renderer/data/mutations';
import type {
  ImportFormSignals,
  ImportFormState
} from '@renderer/features/modals/dataTransfer/forms/importForm';
import type { LongTaskHandle } from '@renderer/workspace/longTask';
import { sqlWriteProtection } from '@renderer/workspace/providers/sql/sqlWriteConfirm';
import type { BrowseLocator } from '@shared/providers/providerTab';
import {
  mappingProblem,
  type SqlImportMapping,
  type SqlImportPreview
} from '@shared/providers/sql/sqlTableImport';
import type { SqlImportColumnOption, SqlImportFieldRow } from './importIntoCollectionModal.types';

/** What a covered window keeps of its SQL part: the file's read and the user's map. */
export interface SqlImportKept {
  preview: SqlImportPreview | null;
  mapping: SqlImportMapping[];
  nullEmpty: boolean;
}

export function sqlImportPart(
  ctx: Ctx,
  input: {
    connectionId: string;
    locator: BrowseLocator;
    form: ImportFormSignals;
    fileGrant: ReadSignal<string>;
    /** True while the review runs or the import runs: an edit changes nothing. */
    locked: () => boolean;
    /** The part an earlier controller of the window kept across a cover. */
    restored?: SqlImportKept | undefined;
  }
) {
  const { connectionId, locator, form, fileGrant, locked, restored } = input;
  const shownName =
    locator.providerId === 'postgresql'
      ? `${locator.schema}.${locator.name}`
      : locator.providerId === 'sqlite'
        ? locator.name
        : `${locator.database}.${locator.name}`;
  const preview = signal<SqlImportPreview | null>(restored?.preview ?? null);
  const previewError = signal<string | null>(null);
  const loading = signal(false);
  const mapping = signal<SqlImportMapping[]>(restored?.mapping ?? []);
  const nullEmpty = signal(restored?.nullEmpty ?? true);
  /** Start's review and confirm are open: a second click starts nothing. */
  const starting = signal(false);

  let disposed = false;
  /** The review in flight; the window's close aborts it. */
  let review: AbortController | null = null;
  ctx.onDispose(() => {
    disposed = true;
    review?.abort();
  });

  let request = 0;
  /** Reads the file and the table again; an older answer is dropped. */
  async function loadPreview(grant: string): Promise<void> {
    const mine = ++request;
    loading.set(true);
    previewError.set(null);
    const format = form.format.peek();
    try {
      const answer = await ctx.deps.trpc.sqlImport.preview.mutate({
        connectionId,
        locator,
        grant,
        format,
        ...(format === 'csv'
          ? {
              csvDelimiter: form.csvDelimiter.peek() as ',' | '\t' | ';' | '|',
              csvHasHeader: form.csvHasHeader.peek(),
              nullEmpty: nullEmpty.peek()
            }
          : {})
      });
      if (mine !== request) return;
      const before = preview.peek()?.fields ?? [];
      preview.set(answer);
      mapping.set(keptMapping(mapping.peek(), before, answer));
    } catch (error) {
      if (mine !== request) return;
      preview.set(null);
      mapping.set([]);
      previewError.set(errorMessage(error, 'Could not read the file.'));
    } finally {
      if (mine === request) loading.set(false);
    }
  }

  // A new file or a new file option reads the file again. The NULL box changes no field, so it
  // reads nothing; the start sends it.
  ctx.effect(() => {
    const grant = fileGrant.value;
    void form.format.value;
    void form.csvDelimiter.value;
    void form.csvHasHeader.value;
    if (grant !== '') void loadPreview(grant);
  });

  const problem = computed(() => {
    const answer = preview.value;
    return answer ? mappingProblem(answer.table, mapping.value, form.writeStrategy.value) : null;
  });

  const rows = computed<SqlImportFieldRow[]>(() => {
    const answer = preview.value;
    if (!answer) return [];
    const first = answer.sample[0];
    return answer.fields.map((field, at) => ({
      field,
      column: mapping.value.find((m) => m.field === field)?.column ?? '',
      // A file with no row after its header has no sample, not a NULL one.
      ...(first ? { sample: first[at] ?? null } : {})
    }));
  });

  const columnOptions = computed<SqlImportColumnOption[]>(() => {
    const table = preview.value?.table;
    if (!table) return [];
    return [
      { value: '', label: 'Skip' },
      ...table.columns.map((column) => ({
        value: column.name,
        label: `${column.name} (${column.type})`,
        ...(column.refusal !== null
          ? { disabled: true, description: column.refusal }
          : column.inKey
            ? { description: locator.providerId === 'clickhouse' ? 'Sorting key' : 'Primary key' }
            : !column.nullable && !column.hasDefault
              ? { description: 'Required' }
              : {})
      }))
    ];
  });

  /** Maps `field` to `column`; the empty column skips the field. Keeps the file's field order. */
  function setColumn(field: string, column: string): void {
    if (locked()) return;
    const fields = preview.peek()?.fields ?? [];
    const others = mapping.peek().filter((m) => m.field !== field);
    const next = column === '' ? others : [...others, { field, column }];
    mapping.set(next.sort((a, b) => fields.indexOf(a.field) - fields.indexOf(b.field)));
  }

  /** The NULL box. It changes nothing while the review or the import runs. */
  function setNullEmpty(value: boolean): void {
    if (!locked()) nullEmpty.set(value);
  }

  /** The review, the confirm when it has a reason, then the import. One at a time. */
  async function start(task: Pick<LongTaskHandle, 'start' | 'sent' | 'reset'>): Promise<void> {
    if (starting.peek() || disposed) return;
    starting.set(true);
    try {
      await startOnce(task);
    } finally {
      if (!disposed) starting.set(false);
    }
  }

  async function startOnce(task: Pick<LongTaskHandle, 'start' | 'sent' | 'reset'>): Promise<void> {
    const answer = preview.peek();
    const grant = fileGrant.peek();
    if (!answer || grant === '') return;
    // What the click saw: the review is made for it, and start sends it.
    const strategy = form.writeStrategy.peek();
    const map = mapping.peek();
    const file = fileOptionsOf(form.state.peek(), nullEmpty.peek());
    const abort = new AbortController();
    review = abort;
    let reviewed: Awaited<ReturnType<typeof ctx.deps.trpc.sqlImport.prepare.mutate>>;
    try {
      reviewed = await ctx.deps.trpc.sqlImport.prepare.mutate(
        { connectionId, locator, strategy, mapping: map },
        { signal: abort.signal }
      );
    } catch (error) {
      // A closed window says nothing: it aborted the review itself.
      if (disposed) return;
      ctx.deps.toast.error('Could not prepare the import', {
        detail: errorMessage(error, 'Unknown error')
      });
      return;
    } finally {
      if (review === abort) review = null;
    }
    // The window closed while the review ran: its answer starts nothing.
    if (disposed) return;
    if (reviewed.reasons.length > 0 || reviewed.writeProtected) {
      const clear = strategy === 'drop-insert';
      const confirmed = await ctx.deps.confirm.ask({
        title: clear ? 'Replace Table Contents' : 'Write-Protected Connection',
        message: clear
          ? `Every row in "${shownName}" will be deleted before the file is imported. Continue anyway?`
          : 'This import writes to protected scope. Continue anyway?',
        confirmLabel: clear ? 'Replace Anyway' : 'Import Anyway',
        cancelLabel: 'Cancel',
        variant: 'danger',
        protection: sqlWriteProtection(reviewed)
      });
      if (!confirmed || disposed) return;
    }
    const operationId = task.start('Starting import...');
    try {
      await task.sent(
        ctx.deps.trpc.sqlImport.start.mutate({
          connectionId,
          locator,
          grant,
          operationId,
          strategy,
          mapping: map,
          fingerprint: answer.table.fingerprint,
          writeReviewToken: reviewed.token,
          ...file
        })
      );
    } catch (error) {
      // A refusal after a cover is real, as in MongoDB's window: say it.
      ctx.deps.log.error('Import failed', error);
      ctx.deps.toast.error('Import failed', { detail: errorMessage(error, 'Unknown error') });
      if (disposed) return;
      // The window stays open, so the file or the map can be corrected.
      task.reset();
    }
  }

  return {
    engine: locator.providerId,
    shownName,
    preview,
    previewError,
    loading,
    problem,
    rows,
    columnOptions,
    nullEmpty,
    setNullEmpty,
    starting,
    setColumn,
    /** What a cover keeps of this part. */
    kept: (): SqlImportKept => ({
      preview: preview.peek(),
      mapping: mapping.peek(),
      nullEmpty: nullEmpty.peek()
    }),
    upsertReason: computed((): string | null => {
      const table = preview.value?.table;
      if (!table) return null;
      // ClickHouse has no upsert; the sidecar says why.
      if (table.upsertDisabled !== undefined) return table.upsertDisabled;
      return table.primaryKey.length === 0 ? 'The table has no primary key' : null;
    }),
    /** Why Clear table, then insert is off: other tables' foreign keys name it. */
    clearReason: computed((): string | null => preview.value?.table.clearDisabled ?? null),
    canImport: computed(
      () => preview.value !== null && !loading.value && !starting.value && problem.value === null
    ),
    start
  };
}

export type SqlImportPart = ReturnType<typeof sqlImportPart>;

/** The file's options as the routes take them: CSV's three options for a CSV file only. */
function fileOptionsOf(state: ImportFormState, nullEmpty: boolean) {
  return state.format === 'csv'
    ? {
        format: state.format,
        csvDelimiter: state.csvDelimiter as ',' | '\t' | ';' | '|',
        csvHasHeader: state.csvHasHeader,
        nullEmpty
      }
    : { format: state.format };
}

/**
 * The map after the file is read again: each mapping whose field and column are still there, then
 * the default for a new field whose column is free.
 */
export function keptMapping(
  current: readonly SqlImportMapping[],
  fieldsBefore: readonly string[],
  answer: Pick<SqlImportPreview, 'fields' | 'table' | 'suggested'>
): SqlImportMapping[] {
  const fields = new Set(answer.fields);
  const columns = new Set(
    answer.table.columns.filter((c) => c.refusal === null).map((c) => c.name)
  );
  // The user's choices for the fields the file still has, a Skip included.
  const kept = current.filter((m) => fields.has(m.field) && columns.has(m.column));
  const usedColumns = new Set(kept.map((m) => m.column));
  const seenBefore = new Set(fieldsBefore);
  // The default for a field the file did not have before, when its column is free.
  const added = answer.suggested.filter(
    (m) => !seenBefore.has(m.field) && !usedColumns.has(m.column)
  );
  return [...kept, ...added].sort(
    (a, b) => answer.fields.indexOf(a.field) - answer.fields.indexOf(b.field)
  );
}
