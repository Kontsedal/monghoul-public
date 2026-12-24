/**
 * The import-database modal. It runs on `longTask()`, `deps.dialog` (native pickers) and
 * `importForm()` (the shared option set).
 *
 * The import is started by a **button**, not on mount, so unlike `ExportQueryProgressModal` there
 * is no StrictMode double-fire to guard against. A cover keeps the form and the run
 * (`coveredLongTask`): the modal built again follows the import it started.
 */
import {
  computed,
  createField,
  createMutation,
  createQuery,
  defineController,
  signal
} from '@kontsedal/olas-core';
import { connectionRead } from '@renderer/data/connectionReads';
import { errorMessage } from '@renderer/data/mutations';
import { catalogListQuery } from '@renderer/data/queries/catalog/providerCatalog';
import { scanDirectoryQuery } from '@renderer/data/queries/import';
import {
  type ImportFormState,
  importForm
} from '@renderer/features/modals/dataTransfer/forms/importForm';
import { adminProtection } from '@renderer/utils/writeProtection';
import { coveredLongTask } from '@renderer/workspace/modals/coveredLongTask';
import type { ImportFormat, WriteStrategy } from '@shared/dataTransfer';
import { connectionLabel, databaseNames } from './importDatabaseModal.helpers';
import type { ImportDatabaseModalProps } from './importDatabaseModal.types';

export type ImportDatabaseControllerProps = ImportDatabaseModalProps & {
  /** From the modal system's context; a controller can't read it itself. */
  modalId: string;
};

/** What a cover keeps of the modal. */
interface ImportDatabaseKept {
  dbName: string;
  dirPath: string;
  grant: string;
  options: ImportFormState;
}

export const importDatabaseController = defineController(
  (ctx, props: ImportDatabaseControllerProps) => {
    const { connectionId, modalId } = props;

    const covered = coveredLongTask<ImportDatabaseKept>(ctx, {
      modalId,
      description: 'Importing...',
      onClose: () => ctx.deps.modals.close(modalId)
    });
    const { restored, task } = covered;

    const dbName = createField<string>(ctx, restored?.dbName ?? props.dbName);
    const dirPath = createField<string>(ctx, restored?.dirPath ?? '');
    /** The grant the host's directory dialog got for `dirPath`; the scan and the import both
     *  redeem it. */
    const dirGrant = signal(restored?.grant ?? '');
    const form = importForm();
    if (restored) form.apply(restored.options);
    covered.keepForm(() => ({
      dbName: dbName.peek(),
      dirPath: dirPath.peek(),
      grant: dirGrant.peek(),
      options: form.state.peek()
    }));

    /** Empty at open means the caller came from the connection menu. */
    const showDbSelector = props.dbName === '';

    /**
     * The connection this modal imports into. `connectionLabel` and `databaseNames` are pure
     * helpers with their own tests; only the call site is here.
     */
    const { connection } = connectionRead(ctx, connectionId);
    const connectionName = computed(() => connectionLabel(connection.value, connectionId));
    /** The connection's cached database list. */
    const databasesSub = createQuery(ctx, catalogListQuery, {
      key: (): [string, string | null] => [connectionId, null]
    });
    const availableDatabases = computed(() => databaseNames(databasesSub.data.value));

    const dirScan = createQuery(ctx, scanDirectoryQuery, {
      key: () => [dirGrant.value, form.format.value] as [string, typeof form.format.value],
      enabled: () => dirGrant.value !== ''
    });

    const canImport = computed(
      () => dirPath.value !== '' && dbName.value !== '' && (dirScan.data.value?.count ?? 0) > 0
    );

    const importDatabase = createMutation(ctx, {
      id: 'import.importDatabase',
      // Detached: a cover disposes the controller, and the start request must still get its
      // answer, which the window built again waits for.
      detached: true,
      mutate: (
        vars: {
          connectionId: string;
          dbName: string;
          grant: string;
          operationId: string;
          format: ImportFormat;
          writeStrategy: WriteStrategy;
          stopOnError: boolean;
          typeInference: boolean;
          csvDelimiter: string | undefined;
          csvHasHeader: boolean | undefined;
          bypassWriteProtection?: true;
        },
        { signal }
      ) => ctx.deps.trpc.import.importDatabase.mutate(vars, { signal })
    });

    async function browseDirectory(): Promise<void> {
      const selected = await ctx.deps.dialog.openDirectoryGrant();
      if (selected === null) return;
      dirPath.set(selected.path);
      dirGrant.set(selected.grant);
    }

    /**
     * A cover disposes this controller while the job it started runs on in the operations footer.
     * After that the catch leaves the task alone: the window built again follows the run.
     */
    let disposed = false;
    ctx.onDispose(() => {
      disposed = true;
    });

    async function handleImport(): Promise<void> {
      // A run goes: its footer has no Start, and a call starts nothing.
      if (task.isRunning.peek()) return;
      if (dirPath.value === '' || dirGrant.value === '') {
        ctx.deps.toast.error('Please select a directory containing files to import');
        return;
      }
      if (dbName.value === '') {
        ctx.deps.toast.error('Please enter or select a database name');
        return;
      }

      const options = form.state.value;
      const isCsv = options.format === 'csv';

      // A directory import targets every collection the directory names, so the protection
      // question is the database-wide one. Only `drop-insert` deletes what is already there.
      const protection =
        options.writeStrategy === 'drop-insert'
          ? adminProtection(connection.peek(), dbName.value)
          : undefined;
      if (protection?.bypass) {
        const confirmed = await ctx.deps.confirm.ask({
          title: 'Replace Collection Contents',
          message: `Every document in the collections this import names will be deleted before the files are imported. Continue anyway?`,
          confirmLabel: 'Replace Anyway',
          ...protection.confirmProps
        });
        if (!confirmed) return;
      }

      const operationId = task.start('Starting import...');

      try {
        await task.sent(
          importDatabase.run({
            connectionId,
            dbName: dbName.value,
            grant: dirGrant.value,
            operationId,
            format: options.format,
            writeStrategy: options.writeStrategy,
            stopOnError: options.stopOnError,
            typeInference: options.typeInference,
            csvDelimiter: isCsv ? options.csvDelimiter : undefined,
            csvHasHeader: isCsv ? options.csvHasHeader : undefined,
            bypassWriteProtection: protection?.bypass
          })
        );
      } catch (err) {
        // The request is detached, so a refusal after a cover is real: say it.
        ctx.deps.log.error('Database import failed', err);
        ctx.deps.toast.error('Import failed', { detail: errorMessage(err, 'Unknown error') });
        if (disposed) return;
        // The modal stays open so the user can fix the input and retry; only the task tracking is
        // abandoned.
        task.reset();
      }
    }

    return {
      connectionId,
      connectionName,
      availableDatabases,
      modalId,
      showDbSelector,
      dbName,
      dirPath,
      dirScan,
      form,
      canImport,
      isImporting: task.isRunning,
      importProgress: task.progress,
      cancel: task.cancel,
      browseDirectory,
      handleImport,
      closeModal: (id: string) => ctx.deps.modals.close(id)
    };
  }
);
